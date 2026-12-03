import { describe, it, expect, vi, beforeEach } from "vitest";

// ssrf.ts does:  import { promises as dns } from "dns";  then  await dns.lookup(host, { all: true })
// We mock the "dns" module so the `promises.lookup` used by assertSafeUrl is controllable.
// All the literal-IP / scheme / userinfo cases reject BEFORE reaching dns.lookup, so the
// mock is irrelevant to them — only the real-hostname cases hit it.
// vi.hoisted runs before the hoisted vi.mock factory, so lookupMock is safe to reference there.
const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }));
vi.mock("dns", () => ({
  promises: {
    lookup: (...args: unknown[]) => lookupMock(...args),
  },
}));

import { assertSafeUrl, SsrfError } from "../ssrf.js";

beforeEach(() => {
  lookupMock.mockReset();
  // Default: anything that reaches DNS resolves to a public IP unless a test overrides it.
  // This guards against an accidental real network call and keeps "should not throw" tests honest.
  lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
});

describe("assertSafeUrl — rejections that happen BEFORE any DNS lookup", () => {
  it("rejects a non-http(s) scheme: file:", async () => {
    await expect(assertSafeUrl("file:///etc/passwd")).rejects.toBeInstanceOf(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("rejects a non-http(s) scheme: gopher:", async () => {
    await expect(assertSafeUrl("gopher://example.com/_")).rejects.toBeInstanceOf(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("rejects a non-http(s) scheme: data:", async () => {
    await expect(assertSafeUrl("data:text/plain,hello")).rejects.toBeInstanceOf(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("rejects a completely unparseable URL", async () => {
    await expect(assertSafeUrl("http://")).rejects.toBeInstanceOf(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("rejects userinfo (user:pass@host)", async () => {
    await expect(assertSafeUrl("https://user:pass@example.com/")).rejects.toBeInstanceOf(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("rejects userinfo (user@host, no password)", async () => {
    await expect(assertSafeUrl("https://user@example.com/")).rejects.toBeInstanceOf(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("rejects the literal blocked host 'localhost'", async () => {
    await expect(assertSafeUrl("http://localhost/")).rejects.toBeInstanceOf(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("rejects 'localhost.' with a trailing dot (normalizeHost strips the dot before exact-match)", async () => {
    await expect(assertSafeUrl("http://localhost./")).rejects.toBeInstanceOf(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("rejects GCP metadata hostname metadata.google.internal", async () => {
    await expect(assertSafeUrl("http://metadata.google.internal/")).rejects.toBeInstanceOf(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("rejects a blocked suffix host (foo.internal)", async () => {
    await expect(assertSafeUrl("http://foo.internal/")).rejects.toBeInstanceOf(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("rejects a blocked suffix host (printer.local)", async () => {
    await expect(assertSafeUrl("http://printer.local/")).rejects.toBeInstanceOf(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });
});

describe("assertSafeUrl — literal private/loopback/link-local/metadata IPv4", () => {
  const cases: Array<[string, string]> = [
    ["loopback 127.0.0.1", "http://127.0.0.1/"],
    ["all-zeros 0.0.0.0", "http://0.0.0.0/"],
    ["RFC1918 10.x", "http://10.0.0.1/"],
    ["RFC1918 172.16.x", "http://172.16.5.4/"],
    ["RFC1918 192.168.x", "http://192.168.1.1/"],
    ["GCP metadata 169.254.169.254", "http://169.254.169.254/"],
    ["CGNAT 100.64.0.1", "http://100.64.0.1/"],
    ["multicast 224.0.0.1", "http://224.0.0.1/"],
  ];

  for (const [label, url] of cases) {
    it(`rejects ${label}`, async () => {
      await expect(assertSafeUrl(url)).rejects.toBeInstanceOf(SsrfError);
      expect(lookupMock).not.toHaveBeenCalled();
    });
  }
});

describe("assertSafeUrl — literal private/loopback IPv6", () => {
  it("rejects IPv6 loopback [::1]", async () => {
    await expect(assertSafeUrl("http://[::1]/")).rejects.toBeInstanceOf(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("rejects the unspecified IPv6 address [::]", async () => {
    await expect(assertSafeUrl("http://[::]/")).rejects.toBeInstanceOf(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("rejects ULA fc00::/7 ([fc00::1])", async () => {
    await expect(assertSafeUrl("http://[fc00::1]/")).rejects.toBeInstanceOf(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("rejects link-local fe80::/10 ([fe80::1])", async () => {
    await expect(assertSafeUrl("http://[fe80::1]/")).rejects.toBeInstanceOf(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });
});

describe("assertSafeUrl — non-canonical / encoded IPv4 pointing at a private address", () => {
  // The WHATWG URL parser normalizes single-number, hex, octal, and dotted-octal/hex hosts
  // to dotted-decimal BEFORE assertSafeUrl inspects them, so these resolve to 127.0.0.1 and
  // are caught by the isPrivateIPv4 dotted-quad branch. Either way: SsrfError, and no DNS.
  // These three are single-token hosts: WHATWG normalizes them to dotted-decimal AND the
  // looksLikeEncodedIPv4 backstop also catches them — so they never reach DNS either way.
  const preDnsCases: Array<[string, string]> = [
    ["decimal 2130706433 (=127.0.0.1)", "http://2130706433/"],
    ["hex 0x7f000001 (=127.0.0.1)", "http://0x7f000001/"],
    ["octal 017700000001 (=127.0.0.1)", "http://017700000001/"],
  ];

  for (const [label, url] of preDnsCases) {
    it(`rejects ${label}`, async () => {
      await expect(assertSafeUrl(url)).rejects.toBeInstanceOf(SsrfError);
      expect(lookupMock).not.toHaveBeenCalled();
    });
  }

  it("rejects dotted-octal 0177.0.0.01 (WHATWG normalizes to 127.0.0.1)", async () => {
    // Belt-and-suspenders: even if a runtime ever forwarded this host to DNS instead of
    // normalizing it, point the resolver at a private IP so the assertion stays a rejection.
    lookupMock.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    await expect(assertSafeUrl("http://0177.0.0.01/")).rejects.toBeInstanceOf(SsrfError);
  });
});

describe("assertSafeUrl — real hostnames that require DNS resolution", () => {
  it("RESOLVES (no throw) for a normal https public URL whose host resolves to a public IPv4", async () => {
    lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    await expect(assertSafeUrl("https://example.com/path?q=1")).resolves.toBe("https://example.com/path?q=1");
    expect(lookupMock).toHaveBeenCalledTimes(1);
    // Confirms the seam: assertSafeUrl calls dns.promises.lookup(host, { all: true }).
    expect(lookupMock).toHaveBeenCalledWith("example.com", { all: true });
  });

  it("RESOLVES (no throw) for a public IPv6 record", async () => {
    lookupMock.mockResolvedValue([{ address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 }]);
    await expect(assertSafeUrl("https://ipv6.example.com/")).resolves.toBe("https://ipv6.example.com/");
    expect(lookupMock).toHaveBeenCalledTimes(1);
  });

  it("THROWS on DNS-rebinding: public hostname that resolves to a private IPv4", async () => {
    lookupMock.mockResolvedValue([{ address: "10.0.0.5", family: 4 }]);
    await expect(assertSafeUrl("https://rebind.attacker.example/")).rejects.toBeInstanceOf(SsrfError);
    expect(lookupMock).toHaveBeenCalledTimes(1);
  });

  it("THROWS on DNS-rebinding: hostname that resolves to GCP metadata 169.254.169.254", async () => {
    lookupMock.mockResolvedValue([{ address: "169.254.169.254", family: 4 }]);
    await expect(assertSafeUrl("https://metadata-rebind.example/")).rejects.toBeInstanceOf(SsrfError);
  });

  it("THROWS on DNS-rebinding: hostname that resolves to a private IPv6", async () => {
    lookupMock.mockResolvedValue([{ address: "fd00::1", family: 6 }]);
    await expect(assertSafeUrl("https://ipv6-rebind.example/")).rejects.toBeInstanceOf(SsrfError);
  });

  it("THROWS when ANY of several records is private (mixed public+private)", async () => {
    lookupMock.mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ]);
    await expect(assertSafeUrl("https://mixed.example/")).rejects.toBeInstanceOf(SsrfError);
  });

  it("THROWS when the hostname does not resolve (empty record set)", async () => {
    lookupMock.mockResolvedValue([]);
    await expect(assertSafeUrl("https://nxdomain.example/")).rejects.toBeInstanceOf(SsrfError);
  });

  it("THROWS (wrapped as SsrfError) when dns.lookup itself rejects", async () => {
    lookupMock.mockRejectedValue(Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }));
    await expect(assertSafeUrl("https://broken-dns.example/")).rejects.toBeInstanceOf(SsrfError);
  });
});

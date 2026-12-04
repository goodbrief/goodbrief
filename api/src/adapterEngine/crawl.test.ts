import { describe, expect, it, vi } from "vitest";
import { fetchInput } from "./crawl.js";
import { runRecorded } from "./testing/replay.js";
import type { Definition, Network } from "./types.js";

const start = "https://example.org/feed";
const network = { allowedOrigins: ["https://example.org", "https://www.example.com"], pathPrefixes: ["/feed"] };
const definition: Definition = {
  schemaVersion: 1, name: "Fixture", kind: "crawler",
  match: { origin: "https://example.org", pathPrefix: "/feed" }, network
};

async function redirect(location: string, limits: Partial<Network> = {}) {
  return runRecorded({ http: [{ method: "GET", url: start, reply: { status: 302, headers: { location }, body: "" } }] },
    async replay => {
      const debit = vi.fn(async () => { });
      await expect(fetchInput({ ...definition, network: { ...network, ...limits } }, start, debit, async url => {
        const reply = await replay.http("GET", url);
        return new Response(reply.body, reply);
      })).rejects.toThrow("policy");
      expect(debit.mock.calls).toEqual([["https://example.org"]]);
    });
}

describe("crawler hop budgets", () => {
  it.each(["https://example.com/feed", "/feeds", "http://example.org/feed", "https://example.org:444/feed",
    "https://user@www.example.com/feed", "https://example.org/feed/../private"])("rejects a redirect outside the pinned policy (%s)", async location => {
      expect((await redirect(location)).transcript).toHaveLength(1);
    });
  it.each([{ maxRedirects: 0 }, { maxRequestsPerRun: 1 }])("stops at the first exhausted budget", async limit => {
    expect((await redirect("/feed/next", limit)).transcript).toHaveLength(1);
  });
  it("requires a committed debit before calling the transport", async () => {
    await runRecorded({}, async replay => {
      await expect(fetchInput(definition, start, async () => { throw new Error("budget unavailable"); }, async url => {
        await replay.http("GET", url);
        return new Response();
      })).rejects.toThrow("budget unavailable");
    });
  });
  it("rejects a nonmatching source before charging for a hop", async () => {
    const debit = vi.fn(), transport = vi.fn();
    await expect(fetchInput(definition, "https://example.org/other", debit, transport)).rejects.toThrow("policy");
    expect(debit).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });
});

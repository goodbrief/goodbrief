import { afterEach, describe, expect, it, vi } from "vitest";
import { cacheImageViaDirectFetch, isKnownSourceImageDecoy } from "../imageCache.js";

function jfif(units: number, xDensity: number, yDensity: number, quantPrefix?: string): Buffer {
  const bytes = Buffer.alloc(64);
  bytes.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10], 0);
  bytes.write("JFIF\0", 6, "ascii");
  bytes.set([1, 1, units], 11);
  bytes.writeUInt16BE(xDensity, 14);
  bytes.writeUInt16BE(yDensity, 16);
  if (quantPrefix) {
    const prefix = Buffer.from(quantPrefix, "hex");
    bytes.set([0xff, 0xdb, 0x00, 0x43, 0x00], 20);
    bytes.set(prefix, 25);
  }
  return bytes;
}

describe("NetCarShow decoy detection", () => {
  it("rejects the source's valid-looking 1x1-density JPEG decoy", () => {
    expect(isKnownSourceImageDecoy("https://www.netcarshow.com/Car-2027-wallpaper.jpg", jfif(0, 1, 1))).toBe(true);
  });

  it("rejects the newer normal-density colorful gallery decoy", () => {
    expect(isKnownSourceImageDecoy(
      "https://www.netcarshow.com/Car-2027-1280-abcd1234.jpg?token=signed",
      jfif(1, 96, 96, "0b08080a08070b0a"),
    )).toBe(true);
  });

  it("accepts both inventoried real NetCarShow gallery encoders", () => {
    expect(isKnownSourceImageDecoy(
      "https://www.netcarshow.com/Car-2027-1280-abcd1234.jpg?token=signed",
      jfif(0, 96, 96, "0e0a0b0d0b090e0d"),
    )).toBe(false);
    expect(isKnownSourceImageDecoy(
      "https://www.netcarshow.com/Car-2027-1280-abcd1234.jpg?token=signed",
      jfif(1, 96, 96, "0503040404030504"),
    )).toBe(false);
  });

  it("fails closed on an unknown signed-gallery JPEG encoder", () => {
    expect(isKnownSourceImageDecoy(
      "https://www.netcarshow.com/Car-2027-1280-abcd1234.jpg?token=signed",
      jfif(0, 96, 96, "0102030405060708"),
    )).toBe(true);
    expect(isKnownSourceImageDecoy(
      "https://www.netcarshow.com/Car-2027-1280-abcd1234.jpg?token=signed",
      jfif(0, 96, 96),
    )).toBe(true);
  });

  it("does not apply the gallery allowlist to legitimate thumbnails", () => {
    expect(isKnownSourceImageDecoy(
      "https://www.netcarshow.com/Car-2027-thumb-00.jpg",
      jfif(1, 96, 96, "0102030405060708"),
    )).toBe(false);
  });

  it("does not apply the source-specific signature to other hosts", () => {
    expect(isKnownSourceImageDecoy("https://publisher.example/photo.jpg", jfif(0, 1, 1))).toBe(false);
  });
});

const storedFile = vi.hoisted(() => vi.fn(() => ({ exists: async () => [true] })));
vi.mock("@google-cloud/storage", () => ({
  Storage: class { bucket() { return { file: storedFile }; } },
}));

afterEach(() => vi.unstubAllEnvs());

it("reuses the existing image object and preserves its public URL with the old settings", async () => {
  const source = "https://publisher.example/photo.jpg";
  const filename = "1f7992c0772ce268660864a0ce3a3c0da6b326fd.jpg";
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("PUBLIC_API_BASE", undefined);
  const path = "/api/storage/cached-image/" + filename;
  expect(await cacheImageViaDirectFetch(source)).toBe("https://api-app.goodbrief.co" + path);
  vi.stubEnv("API_BASE_URL", "https://api.example.net");
  vi.stubEnv("PUBLIC_API_BASE", "");
  expect(await cacheImageViaDirectFetch(source)).toBe("https://api.example.net" + path);
  vi.stubEnv("PUBLIC_API_BASE", "https://images.example.org");
  expect(await cacheImageViaDirectFetch(source)).toBe("https://images.example.org" + path);
  expect(storedFile.mock.calls).toEqual(Array(3).fill([`cached-images/${filename.slice(0, 2)}/${filename}`]));
});

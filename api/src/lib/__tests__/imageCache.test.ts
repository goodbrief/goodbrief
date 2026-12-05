import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { storageRoutes } from "../../routes/storage.js";
import { safeFetch } from "../ssrf.js";
import { fetchBinaryViaBrightData } from "../brightdata.js";
import { cacheImageViaBrightData, cacheImageViaDirectFetch, isKnownSourceImageDecoy } from "../imageCache.js";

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

const object = vi.hoisted(() => ({
  file: vi.fn(), exists: vi.fn(), getMetadata: vi.fn(), download: vi.fn(), createReadStream: vi.fn(), save: vi.fn(),
}));
vi.mock("@google-cloud/storage", () => ({
  Storage: class { bucket() { return object; } },
}));
vi.mock("../brightdata.js", () => ({ fetchBinaryViaBrightData: vi.fn() }));
vi.mock("../ssrf.js", async importOriginal => ({
  ...await importOriginal<typeof import("../ssrf.js")>(), safeFetch: vi.fn(),
}));

function tile(ext: string) {
  return readFileSync(new URL("./fixtures/raster/tile." + ext, import.meta.url));
}

beforeEach(() => {
  vi.resetAllMocks();
  object.file.mockImplementation((name: string) => ({ ...object, name, bucket: object }));
  object.exists.mockResolvedValue([true]);
  object.getMetadata.mockResolvedValue([{ contentType: "image/jpeg", generation: "7", size: tile("jpg").length }]);
  object.download.mockResolvedValue([tile("jpg")]);
});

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
  expect(object.file).toHaveBeenCalledWith(`cached-images/${filename.slice(0, 2)}/${filename}`, { generation: "7" });
  expect(safeFetch).not.toHaveBeenCalled();
});

const formats = [
  ["png", "image/png"], ["jpg", "image/jpeg"], ["webp", "image/webp"],
  ["gif", "image/gif"], ["avif", "image/avif"], ["bmp", "image/bmp"], ["ico", "image/x-icon"],
] as const;

function stored(bytes: Buffer, type: string) {
  object.getMetadata.mockResolvedValue([{ contentType: type, generation: "7", size: bytes.length }]);
  object.download.mockImplementation(({ start, end }) => Promise.resolve([bytes.subarray(start, end + 1)]));
  object.createReadStream.mockImplementation(() => Readable.from([bytes]));
}

const cachePath = "/cached-image/" + "a".repeat(40);

it.each(formats)("caches and streams a verified %s with canonical headers", async (ext, type) => {
  const bytes = tile(ext);
  object.exists.mockResolvedValue([false]);
  vi.mocked(safeFetch).mockResolvedValue(new Response(bytes, { headers: { "content-type": type + "; charset=binary" } }));
  const url = await cacheImageViaDirectFetch("https://example.com/photo");
  expect(new URL(url).pathname).toMatch(new RegExp("\\." + ext + "$"));
  expect(object.save).toHaveBeenCalledWith(bytes, expect.objectContaining({ contentType: type }));
  stored(bytes, type);
  const response = await storageRoutes.request(new URL(url).pathname.replace("/api/storage", ""));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe(type);
  expect(response.headers.get("content-disposition")).toBe("inline");
  expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
});

it.each([
  ["image/svg+xml", "<svg/>"], ["image/png", "<svg/>"], ["image/jpeg", "GIF89a"],
  ["image/webp", "RIFF"], ["image/avif", "wrong box"],
])("skips caching incompatible %s content", async (type, body) => {
  object.exists.mockResolvedValue([false]);
  vi.mocked(safeFetch).mockResolvedValue(new Response(body, { headers: { "content-type": type } }));
  await expect(cacheImageViaDirectFetch("https://example.com/photo.png")).rejects.toThrow("Unsupported image format");
  expect(object.save).not.toHaveBeenCalled();
});

it.each([
  [".svg", "image/svg+xml", "<svg/>"], [".bin", "image/bmp", "unknown file"],
  [".bin", "text/html", "<p>test</p>"], [".bin", "image/svg+xml", "<svg/>"],
  [".gif", "image/svg+xml", "GIF89a"], [".gif", "image/gif", "<svg/>"],
])("returns 404 for a stored %s with incompatible metadata or bytes", async (ext, type, body) => {
  stored(Buffer.from(body), type);
  const response = await storageRoutes.request("/cached-image/" + "a".repeat(40) + ext);
  expect(response.status).toBe(404);
  expect(response.headers.get("content-disposition")).toBeNull();
  expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(object.createReadStream).not.toHaveBeenCalled();
});

it("checks the fetched format on a proxy refresh of an incompatible cache entry", async () => {
  object.download.mockResolvedValue([Buffer.from("fixture document")]);
  vi.mocked(fetchBinaryViaBrightData).mockResolvedValue({ bytes: Buffer.from("<svg/>"), contentType: "image/jpeg" });
  await expect(cacheImageViaBrightData("https://example.com/photo.jpg", { apiKey: "", zone: "" }))
    .rejects.toThrow("Unsupported image format");
  expect(fetchBinaryViaBrightData).toHaveBeenCalledOnce();
  expect(object.save).not.toHaveBeenCalled();
});

it.each([
  ["bmp", "image/x-ms-bmp", "image/bmp"],
  ["ico", "image/vnd.microsoft.icon", "image/x-icon"],
  ["png", "image/x-png", "image/png"],
])("serves a legacy %s at its original .bin URL", async (ext, alias, canonical) => {
  const bytes = tile(ext);
  stored(bytes, alias);
  const response = await storageRoutes.request(cachePath + ".bin");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe(canonical);
  expect(response.headers.get("cache-control")).toBe("public, max-age=2592000, immutable");
  expect(response.headers.get("content-disposition")).toBe("inline");
  expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
});

it("reads and streams the same verified generation", async () => {
  const bytes = tile("png");
  stored(bytes, "image/png");
  const pinned = { download: object.download, createReadStream: object.createReadStream };
  object.file.mockImplementation((_name: string, options?: { generation: string }) =>
    options?.generation === "7" ? pinned : { name: _name, bucket: object, getMetadata: object.getMetadata });
  const response = await storageRoutes.request(cachePath + ".png");
  expect(response.status).toBe(200);
  expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
});

it.each(formats)("rejects a truncated %s header on write and read", async (ext, type) => {
  const bytes = tile(ext).subarray(0, ext === "avif" ? 32 : 12);
  stored(bytes, type);
  const response = await storageRoutes.request(cachePath + "." + ext);
  expect(response.status).toBe(404);
  object.exists.mockResolvedValue([false]);
  vi.mocked(fetchBinaryViaBrightData).mockResolvedValue({ bytes, contentType: type });
  await expect(cacheImageViaBrightData("https://example.com/photo", { apiKey: "", zone: "" }))
    .rejects.toThrow("Unsupported image format");
  expect(object.save).not.toHaveBeenCalled();
});

it.each(["bmp", "ico"])("checks %s container offsets on legacy reads", async ext => {
  const bytes = tile(ext);
  bytes.writeUInt32LE(bytes.length + 1, ext === "bmp" ? 10 : 18);
  stored(bytes, ext === "bmp" ? "image/bmp" : "image/x-icon");
  expect((await storageRoutes.request(cachePath + ".bin")).status).toBe(404);
  expect(object.createReadStream).not.toHaveBeenCalled();
});

it.each([
  ["getMetadata", 404, 404], ["download", 404, 404],
  ["getMetadata", 503, 503], ["download", 503, 503],
] as const)("maps %s failure %i to an uncached %i", async (operation, code, status) => {
  stored(tile("png"), "image/png");
  object[operation].mockRejectedValueOnce(Object.assign(new Error("storage"), { code }));
  const response = await storageRoutes.request(cachePath + ".png");
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(object.createReadStream).not.toHaveBeenCalled();
});

it.each(["bitmap", "sizes"])("serves a legacy %s icon from its directory and frame headers", async name => {
  const bytes = readFileSync(new URL("./fixtures/raster/" + name + ".ico", import.meta.url));
  stored(bytes, "image/x-icon");
  const response = await storageRoutes.request(cachePath + ".bin");
  expect(response.status).toBe(200);
  expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
});

it("returns a retryable response when a nonempty object yields an empty stream", async () => {
  stored(tile("png"), "image/png");
  object.createReadStream.mockReturnValue(Readable.from([]));
  const response = await storageRoutes.request(cachePath + ".png");
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("no-store");
});

it("returns a retryable response when the pinned stream cannot open", async () => {
  stored(tile("png"), "image/png");
  object.createReadStream.mockReturnValue(new Readable({
    read() { this.destroy(new Error("storage unavailable")); },
  }));
  const response = await storageRoutes.request(cachePath + ".png");
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("no-store");
});

// CI provides Chrome. Feed the public route's exact response bytes to its image decoder.
it.skipIf(process.env.GITHUB_ACTIONS !== "true")("decodes the seven cached formats in Chromium", async () => {
  const images = [];
  for (const [ext, type] of formats) {
    stored(tile(ext), type);
    const suffix = ["bmp", "ico"].includes(ext) ? "bin" : ext;
    const response = await storageRoutes.request(cachePath + "." + suffix);
    expect(response.status).toBe(200);
    const encoded = Buffer.from(await response.arrayBuffer()).toString("base64");
    images.push(`<img src="data:${response.headers.get("content-type")};base64,${encoded}">`);
  }
  const page = `<body>${images.join("")}<script>
    window.onload = () => {
      const canvas = document.createElement("canvas").getContext("2d");
      document.body.dataset.measurement = Array.from(document.images, image => {
        canvas.drawImage(image, 0, 0);
        return image.naturalWidth;
      }).join(",");
    };
  </script></body>`;
  const directory = mkdtempSync(join(tmpdir(), "goodbrief-image-cache-"));
  try {
    const file = join(directory, "images.html");
    writeFileSync(file, page);
    const measure = fileURLToPath(new URL("../../../../src/components/MarketWidget.layout.measure.mjs", import.meta.url));
    const result = execFileSync(process.execPath, [measure, "/usr/bin/google-chrome", file, "1280", "850"],
      { encoding: "utf8", timeout: 30000 });
    expect(result).toBe("16,16,16,16,16,16,16");
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}, 35000);

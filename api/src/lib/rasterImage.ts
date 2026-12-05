import type { File } from "@google-cloud/storage";

const extensions = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/avif": ".avif",
  "image/bmp": ".bmp",
  "image/x-icon": ".ico",
} as const;

type RasterType = keyof typeof extensions;

export function rasterTypeForPath(path: string): RasterType | undefined {
  const suffix = path.slice(path.lastIndexOf(".")).toLowerCase();
  return (Object.keys(extensions) as RasterType[]).find(type =>
    extensions[type] === suffix || (type === "image/jpeg" && suffix === ".jpeg"));
}

export function rasterExtension(type: RasterType): string {
  return extensions[type];
}

const aliases: Readonly<Record<string, RasterType | undefined>> = {
  "image/x-ms-bmp": "image/bmp", "image/x-bmp": "image/bmp",
  "image/vnd.microsoft.icon": "image/x-icon", "image/ico": "image/x-icon",
  "image/pjpeg": "image/jpeg", "image/jpg": "image/jpeg",
  "image/apng": "image/png", "image/x-png": "image/png",
};

export function rasterMediaType(declared?: string): RasterType | undefined {
  const type = declared?.split(";")[0].trim().toLowerCase() ?? "";
  if (Object.hasOwn(extensions, type)) return type as RasterType;
  if (Object.hasOwn(aliases, type)) return aliases[type];
}

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const headerBytes = 256;

function pngHeader(bytes: Buffer, size: number) {
  return bytes.length >= 33 && size > 45 && bytes.subarray(0, 8).equals(pngSignature)
    && bytes.readUInt32BE(8) === 13 && bytes.toString("latin1", 12, 16) === "IHDR"
    && bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0;
}

function bitmapHeader(bytes: Buffer, size: number) {
  if (bytes.length < 26 || bytes.readUInt32LE(2) !== size) return false;
  const offset = bytes.readUInt32LE(10);
  const dib = bytes.readUInt32LE(14);
  if (offset < 14 + dib || offset >= size) return false;
  const core = dib === 12;
  if (!core && (![40, 52, 56, 64, 108, 124].includes(dib) || bytes.length < 14 + dib)) return false;
  const width = core ? bytes.readUInt16LE(18) : bytes.readInt32LE(18);
  const height = core ? bytes.readUInt16LE(20) : Math.abs(bytes.readInt32LE(22));
  const planes = bytes.readUInt16LE(core ? 22 : 26);
  const depth = bytes.readUInt16LE(core ? 24 : 28);
  if (width <= 0 || !height || planes !== 1 || ![1, 4, 8, 16, 24, 32].includes(depth)) return false;
  const compression = core ? 0 : bytes.readUInt32LE(30);
  if (compression === 1 || compression === 2) {
    const dataSize = bytes.readUInt32LE(34);
    return depth === (compression === 1 ? 8 : 4) && dataSize > 0 && offset + dataSize <= size;
  }
  if (compression !== 0 && !([3, 6].includes(compression) && [16, 32].includes(depth))) return false;
  return offset + Math.ceil(width * depth / 32) * 4 * height <= size;
}

function iconDirectoryEnd(bytes: Buffer) {
  if (bytes.length < 6 || bytes.readUInt32LE(0) !== 0x00010000) return 0;
  const count = bytes.readUInt16LE(4);
  return count && 6 + 16 * count;
}

function iconHeader(bytes: Buffer, size: number, firstFrame?: Buffer) {
  const end = iconDirectoryEnd(bytes);
  if (!end || end > bytes.length) return false;
  for (let i = 6; i < end; i += 16) {
    const length = bytes.readUInt32LE(i + 8);
    const offset = bytes.readUInt32LE(i + 12);
    if (bytes[i + 3] !== 0 || length < 40 || offset < end || offset + length > size) return false;
  }
  const offset = bytes.readUInt32LE(18);
  const length = bytes.readUInt32LE(14);
  const frame = firstFrame ?? bytes.subarray(offset, offset + length);
  const width = bytes[6] || 256;
  const height = bytes[7] || 256;
  if (pngHeader(frame, length)) return frame.readUInt32BE(16) === width && frame.readUInt32BE(20) === height;
  if (frame.length < 40 || ![40, 52, 56, 108, 124].includes(frame.readUInt32LE(0))) return false;
  const depth = frame.readUInt16LE(14);
  return frame.readInt32LE(4) === width && frame.readInt32LE(8) === 2 * height
    && frame.readUInt16LE(12) === 1 && [1, 4, 8, 16, 24, 32].includes(depth)
    && frame.readUInt32LE(0) + Math.ceil(width * depth / 32) * 4 * height <= length;
}

export function detectRasterType(bytes: Buffer, objectSize = bytes.length, iconFrame?: Buffer): RasterType | undefined {
  if (pngHeader(bytes, objectSize)) return "image/png";
  if (bytes.length >= 6 && objectSize > 12 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    && bytes.readUInt16BE(4) + 4 < objectSize) return "image/jpeg";
  const tag = (start: number, end: number) => bytes.toString("latin1", start, end);
  if (bytes.length >= 20 && tag(0, 4) === "RIFF" && tag(8, 12) === "WEBP"
    && ["VP8 ", "VP8L", "VP8X"].includes(tag(12, 16)) && bytes.readUInt32LE(4) + 8 === objectSize
    && bytes.readUInt32LE(16) > 0 && 20 + bytes.readUInt32LE(16) <= objectSize) return "image/webp";
  if (bytes.length >= 13 && objectSize > 23 && ["GIF87a", "GIF89a"].includes(tag(0, 6))
    && bytes.readUInt16LE(6) > 0 && bytes.readUInt16LE(8) > 0) return "image/gif";
  if (tag(0, 2) === "BM" && bitmapHeader(bytes, objectSize)) return "image/bmp";
  if (iconHeader(bytes, objectSize, iconFrame)) return "image/x-icon";
  if (bytes.length < 16 || tag(4, 8) !== "ftyp") return;
  const size = bytes.readUInt32BE(0);
  if (size < 16 || size + 8 > objectSize || size % 4 !== 0) return;
  for (let i = 8; i + 4 <= Math.min(size, bytes.length, headerBytes); i += 4) {
    if (i !== 12 && ["avif", "avis"].includes(tag(i, i + 4))) return "image/avif";
  }
}

/** All range reads and the returned stream refer to one immutable generation. */
export async function openStoredRaster(file: File) {
  const pathType = rasterTypeForPath(file.name);
  if (!pathType && !file.name.endsWith(".bin")) return;
  const [metadata] = await file.getMetadata();
  const contentType = rasterMediaType(metadata.contentType);
  const size = Number(metadata.size);
  if (!contentType || (pathType && pathType !== contentType) || !metadata.generation
    || !Number.isSafeInteger(size) || size <= 0 || (metadata.contentEncoding && metadata.contentEncoding !== "identity")) return;
  const version = file.bucket.file(file.name, { generation: metadata.generation });
  let [prefix] = await version.download({ start: 0, end: Math.min(size, headerBytes) - 1 });
  let frame: Buffer | undefined;
  if (contentType === "image/x-icon") {
    const end = iconDirectoryEnd(prefix);
    if (!end || end > size) return;
    // At most 65535 directory entries and one frame header, even for large icons.
    if (end > prefix.length) [prefix] = await version.download({ start: 0, end: end - 1 });
    if (prefix.length < end) return;
    const start = prefix.readUInt32LE(18);
    const length = prefix.readUInt32LE(14);
    if (length < 40 || start < end || start + length > size) return;
    if (start + 40 > prefix.length) [frame] = await version.download({ start, end: start + 39 });
  }
  if (detectRasterType(prefix, size, frame) === contentType) return { file: version, contentType };
}

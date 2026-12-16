import type { TtsProvider } from "./ttsConfig.js";
import { nonTextControls } from "./controlCharacters.js";

export const MAX_TTS_CHARS = 120_000;
export const MAX_TTS_CHUNKS = 40;

export class TtsInputBudgetError extends Error {
  constructor(detail: string) {
    super(`Audio narration could not be prepared safely: ${detail}`);
    this.name = "TtsInputBudgetError";
  }
}

const invalidSpeechChars = new RegExp(String.raw`[${nonTextControls}]`, "g");
/** Keep every character, including an unpunctuated tail and long sentences. */
export function chunkText(text: string, maxChars: number): string[] {
  if (!Number.isInteger(maxChars) || maxChars < 2) throw new Error("Invalid chunk limit");
  const chunks: string[] = [];
  while (text.length > maxChars) {
    const head = text.slice(0, maxChars);
    const boundaries = [...head.matchAll(/[.!?]\s+|\n+/g)];
    let cut = boundaries.length ? boundaries[boundaries.length - 1].index! + boundaries[boundaries.length - 1][0].length : head.lastIndexOf(" ") + 1;
    if (cut < maxChars / 2) cut = maxChars;
    // Never split a UTF-16 surrogate pair.
    if (/[\uD800-\uDBFF]/.test(text[cut - 1])) cut--;
    chunks.push(text.slice(0, cut)); text = text.slice(cut);
  }
  if (text) chunks.push(text);
  return chunks;
}

const GEMINI_READ_ALOUD_CHARS = 1500;

// Pack complete sentences. Only split a sentence that cannot fit on its own.
function geminiChunks(text: string): string[] {
  const limit = GEMINI_READ_ALOUD_CHARS;
  const chunks: string[] = [];
  function append(part: string) {
    const last = chunks.length - 1;
    if (last >= 0 && chunks[last].length + part.length <= limit) chunks[last] += part;
    else chunks.push(part);
  }
  for (let { segment } of new Intl.Segmenter("en", { granularity: "sentence" }).segment(text)) {
    while (segment.length > limit) {
      const head = segment.slice(0, limit);
      const clause = [...head.matchAll(/[,;:—–]\s+/g)].at(-1);
      // A full-length sentence may include trailing separator whitespace.
      let cut = segment.trimEnd().length <= limit ? limit
        : clause ? clause.index + clause[0].length : head.lastIndexOf(" ") + 1;
      if (!cut) cut = /[\uD800-\uDBFF]$/.test(head) ? limit - 1 : limit;
      append(segment.slice(0, cut));
      segment = segment.slice(cut);
    }
    append(segment);
  }
  // A separator between two exact-limit sentences cannot fit in either request.
  return chunks.filter(chunk => chunk.trim());
}

/** Bound the entire read-aloud before the first paid call. */
export function boundedSpeechChunks(text: string, provider: TtsProvider): string[] {
  // Adjacent packed chunks exceed one request together, even with uneven sentences.
  const maxChunks = provider === "gemini" ? 2 * Math.ceil(MAX_TTS_CHARS / GEMINI_READ_ALOUD_CHARS) : MAX_TTS_CHUNKS;
  if (text.length > MAX_TTS_CHARS) {
    throw new TtsInputBudgetError(
      `narration text (${text.length.toLocaleString("en-US")} characters) exceeds the ${MAX_TTS_CHARS.toLocaleString("en-US")}-character limit; generate a shorter recap or narrate a narrower edition`,
    );
  }
  const chunks = provider === "gemini" ? geminiChunks(text) : chunkText(text, provider === "xai" ? 15_000 : 4_000);
  if (chunks.length > maxChunks) {
    throw new TtsInputBudgetError(
      `narration requires ${chunks.length} speech chunks, exceeding the ${maxChunks}-chunk limit; generate a shorter recap or use a provider with a larger chunk size`,
    );
  }
  return chunks;
}

export function markdownToSpeechText(text: string, provider?: string): string {
  const xai = provider === "xai";
  const cleaned = text.replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[\[\d+\]\]/g, "")
    .replace(/\*\*(.+?)\*\*/g, "$1").replace(/\*(.+?)\*/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/\p{Extended_Pictographic}|[\uFE0F\u200D]/gu, "")
    .replace(invalidSpeechChars, "").trim();
  return cleaned.split("\n").map(line => {
    const s = line.trim();
    if (/^#{1,6}\s/.test(s)) { const h = s.replace(/^#+\s*/, ""); return xai ? `[long-pause] ${h} [pause]` : `${h}.`; }
    if (/^[-*]\s/.test(s)) return `${xai ? "[pause] " : ""}${s.replace(/^[-*]\s+/, "")}`;
    return s;
  }).filter(Boolean).join(xai ? " " : "\n");
}

/** Decode whole WAVs, including extra RIFF chunks; never concatenate headers. */
export function audioToPcm(bytes: Buffer, mime: string): Buffer {
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF") {
    if (bytes.toString("ascii", 8, 12) !== "WAVE" || bytes.readUInt32LE(4) + 8 !== bytes.length) throw new Error("Invalid TTS WAV container");
    let validFormat = false;
    const frames: Buffer[] = [];
    for (let offset = 12; offset + 8 <= bytes.length;) {
      const id = bytes.toString("ascii", offset, offset + 4), size = bytes.readUInt32LE(offset + 4), start = offset + 8;
      if (start + size > bytes.length) throw new Error("Truncated TTS WAV");
      if (id === "fmt ") {
        if (size < 16 || bytes.readUInt16LE(start) !== 1 || bytes.readUInt16LE(start + 2) !== 1 || bytes.readUInt32LE(start + 4) !== 24000 || bytes.readUInt16LE(start + 14) !== 16) throw new Error("TTS audio must be 24kHz mono PCM16");
        validFormat = true;
      }
      if (id === "data") frames.push(bytes.subarray(start, start + size));
      offset = start + size + (size % 2);
    }
    if (!validFormat || !frames.length) throw new Error("Missing TTS WAV audio");
    bytes = Buffer.concat(frames);
  } else if (!/^audio\/l16(?:\s*;|$)/i.test(mime) || (/rate=/.test(mime) && !/rate=24000(?:\s*;|$)/.test(mime)) || (/channels=/.test(mime) && !/channels=1(?:\s*;|$)/.test(mime))) {
    throw new Error("Unexpected TTS audio format");
  }
  if (!bytes.length || bytes.length % 2) throw new Error("Empty or invalid TTS PCM audio");
  return bytes;
}

export function wavHeader(pcmBytes: number): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcmBytes, 4); h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcmBytes, 40);
  return h;
}

export function pcmToWav(pcm: Buffer): Buffer {
  return Buffer.concat([wavHeader(pcm.length), pcm]);
}

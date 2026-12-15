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
/** Keep the separators so joining chunks reproduces the entire input. */
export function sentences(text: string, clauses=false): string[] {
  const parts:string[]=[];
  let start=0;
  for (const match of text.matchAll(/[.!?]["”’)']*\s+|[,;:]\s+|\s[—–]\s+/gu)) {
    const mark=match[0][0];
    if (!clauses && !".!?".includes(mark)) continue;
    if (mark==="." && /(?:\b(?:[A-Za-z]\.)+|\b(?:Mr|Mrs|Ms|Dr|Prof|Inc|Ltd|e\.g|i\.e)\.)$/i.test(text.slice(Math.max(0,match.index-12),match.index+1))) continue;
    const end=match.index+match[0].length;
    parts.push(text.slice(start,end));
    start=end;
  }
  if (start<text.length) parts.push(text.slice(start));
  return parts;
}
export function chunkText(text: string, maxChars: number): string[] {
  if (!Number.isInteger(maxChars) || maxChars < 2) throw new Error("Invalid chunk limit");
  const chunks: string[] = [];
  for (const sentence of sentences(text)) {
    for (const part of sentence.length>maxChars ? sentences(sentence,true) : [sentence]) {
      if(part.length>maxChars) throw new TtsInputBudgetError("a clause exceeds the speech limit. Shorten it before generating audio.");
      if(chunks.length && chunks.at(-1).length+part.length<=maxChars) chunks[chunks.length-1]+=part;
      else chunks.push(part);
    }
  }
  return chunks;
}

/** Bound total narration length and provider chunk calls before any paid TTS call. */
export function boundedSpeechChunks(
  text: string,
  maxCharsPerChunk: number,
  maxTotalChars = MAX_TTS_CHARS,
  maxChunks = MAX_TTS_CHUNKS,
): string[] {
  if (text.length > maxTotalChars) {
    throw new TtsInputBudgetError(
      `narration text (${text.length.toLocaleString("en-US")} characters) exceeds the ${maxTotalChars.toLocaleString("en-US")}-character limit; generate a shorter recap or narrate a narrower edition`,
    );
  }
  const chunks = chunkText(text, maxCharsPerChunk);
  if (chunks.length > maxChunks) {
    throw new TtsInputBudgetError(
      `narration requires ${chunks.length} speech chunks, exceeding the ${maxChunks}-chunk limit; generate a shorter recap or use a provider with a larger chunk size`,
    );
  }
  return chunks;
}

export function markdownToSpeechText(text: string): string {
  return text.replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[\[\d+\]\]/g, "")
    .replace(/\*\*(.+?)\*\*/g, "$1").replace(/\*(.+?)\*/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/\p{Extended_Pictographic}|[\uFE0F\u200D]/gu, "")
    .replace(invalidSpeechChars, "").trim().split("\n").map(line=>{
      const stripped=line.trim().replace(/^(?:#{1,6}|[-*])\s+/,"").trim();
      return stripped && !/[.!?:;]$/.test(stripped) ? stripped+"." : stripped;
    }).filter(Boolean).join("\n");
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

export function pcmToWav(pcm: Buffer): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

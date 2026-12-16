import {
  boundedSpeechChunks,
  MAX_TTS_CHARS,
  MAX_TTS_CHUNKS,
  sentences,
  TtsInputBudgetError,
} from "../lib/ttsAudio.js";
import { MAX_TURN_CHARS } from "./config.js";
import { checkTranscript, type SpeechNormalizer } from "./speech.js";

type VoiceTurn = { text: string; voice: string };
type SpeechServices = {
  synthesize: (text: string, voice: string) => Promise<Buffer>;
  transcribe: (audio: Buffer) => Promise<string>;
};

export async function renderVerified(
  turns: VoiceTurn[],
  normalize: SpeechNormalizer,
  services: SpeechServices,
): Promise<Buffer> {
  const chunks = turns.flatMap(({ text, voice }) =>
    boundedSpeechChunks(text, MAX_TURN_CHARS).map((part) => ({ text: part.trim(), voice })),
  );
  const totalChars = turns.reduce((sum, turn) => sum + turn.text.length, 0);
  if (!chunks.length || chunks.length > MAX_TTS_CHUNKS || totalChars > MAX_TTS_CHARS) {
    throw new TtsInputBudgetError("episode exceeds the speech length or turn limit.");
  }

  const verified: Buffer[] = [];
  let remaining = MAX_TTS_CHUNKS * 3;
  let bytes = 0;

  for (const [index, { text, voice }] of chunks.entries()) {
    let verdict: ReturnType<typeof checkTranscript> = "inconclusive";
    for (let attempt = 0; attempt < 3; attempt++) {
      const parts: Buffer[] = [];
      const segments = attempt === 2 ? sentences(text) : [text];
      for (const part of segments) {
        if (--remaining < 0) {
          throw new TtsInputBudgetError(`verification retry limit reached at turn ${index + 1}.`);
        }
        const audio = await services.synthesize(part.trim(), voice);
        if (!audio.length || audio.length > 23 * 1024 * 1024) {
          verdict = "inconclusive";
          break;
        }
        const transcript = await services.transcribe(audio);
        verdict = checkTranscript(part.trim(), transcript, normalize);
        if (verdict !== "pass") break;
        parts.push(audio);
        bytes += audio.length;
        if (bytes > 192 * 1024 * 1024) {
          throw new TtsInputBudgetError("episode exceeds the audio size limit.");
        }
      }
      if (verdict === "pass") {
        verified.push(...parts);
        break;
      }
    }
    if (verdict !== "pass") {
      throw new TtsInputBudgetError(`turn ${index + 1} failed verification (${verdict}). No episode published.`);
    }
  }

  return Buffer.concat(verified);
}

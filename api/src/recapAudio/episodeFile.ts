import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TtsInputBudgetError, wavHeader } from "../lib/ttsAudio.js";

// Cloud Run charges temporary files to instance memory. Keep just one copy
// of the episode there and finish each write before requesting another turn.
export async function saveEpisodeFile(
  format: "mp3" | "wav",
  parts: AsyncIterable<Buffer>,
  upload: (path: string) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), "recap-audio-"));
  try {
    const path = join(dir, `episode.${format}`);
    const header = format === "wav" ? wavHeader(0) : Buffer.alloc(0);
    await writeFile(path, header, { flag: "wx", mode: 0o600 });
    let bytes = 0;
    for await (const part of parts) {
      if (!part.length) throw new Error("Speech provider returned no audio");
      bytes += part.length;
      if (bytes > 192 * 1024 * 1024) throw new TtsInputBudgetError("episode exceeds the audio size limit.");
      await appendFile(path, part);
    }
    if (!bytes) throw new Error("Speech provider returned no audio");
    // Replace only the placeholder, without truncating the PCM that follows.
    if (format === "wav") await writeFile(path, wavHeader(bytes), { flag: "r+" });
    await upload(path);
    return {
      durationSeconds: Math.round(bytes / (format === "mp3" ? 16000 : 48000)),
      fileSize: bytes + header.length,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

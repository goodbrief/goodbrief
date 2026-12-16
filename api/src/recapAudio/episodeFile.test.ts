import { createReadStream } from "node:fs";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pcmToWav, TtsInputBudgetError } from "../lib/ttsAudio.js";
import { saveEpisodeFile } from "./episodeFile.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "episode-test-"));
  vi.stubEnv("TMPDIR", root);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  try {
    expect(await readdir(root)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function* parts(...buffers: Buffer[]) {
  yield* buffers;
}

it.each(["wav", "mp3"] as const)("matches the previous %s bytes, size and rounded duration", async format => {
  const buffers = [Buffer.alloc(16_000, 1), Buffer.alloc(7_998, 2)];
  const frames = Buffer.concat(buffers);
  const expected = format === "wav" ? pcmToWav(frames) : frames;
  const upload = vi.fn(async (path: string) => {
    expect((await readFile(path)).equals(expected)).toBe(true);
  });
  const result = await saveEpisodeFile(format, parts(...buffers), upload);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(result).toEqual({ fileSize: expected.length, durationSeconds: format === "wav" ? 0 : 1 });
});

it("allows exactly 192 MiB before the WAV header and rejects the next byte before upload", async () => {
  const chunk = Buffer.alloc(4 * 1024 * 1024);
  const full = Array<Buffer>(48).fill(chunk);
  const upload = vi.fn(async (path: string) => {
    expect((await stat(path)).size).toBe(192 * 1024 * 1024 + 44);
  });
  await saveEpisodeFile("wav", parts(...full), upload);
  await expect(saveEpisodeFile("mp3", parts(...full, Buffer.alloc(1)), upload)).rejects.toThrow(TtsInputBudgetError);
  expect(upload).toHaveBeenCalledTimes(1);
});

it("cleans up a partial file when synthesis stops", async () => {
  async function* interrupted() {
    yield Buffer.alloc(10);
    throw new Error("Lost lease");
  }
  const upload = vi.fn();
  await expect(saveEpisodeFile("wav", interrupted(), upload)).rejects.toThrow("Lost lease");
  await expect(saveEpisodeFile("mp3", parts(), upload)).rejects.toThrow("no audio");
  expect(upload).not.toHaveBeenCalled();
});

it("propagates an interrupted upload and removes the file", async () => {
  await expect(saveEpisodeFile("mp3", parts(Buffer.alloc(128_000)), async path => {
    for await (const chunk of createReadStream(path)) {
      expect(chunk.length).toBeLessThan(128_000);
      throw new Error("Upload interrupted");
    }
  })).rejects.toThrow("Upload interrupted");
});

import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { useBaselineDatabase } from "../test/baselineDatabase.js";
import { recapAudioProof } from "../lib/recapAudioStorage.js";
import { speechNormalizer } from "./speech.js";
import { validatePronunciations } from "../recapModules/validate.js";
import { podcastRoutes } from "../routes/podcast.js";

const state = vi.hoisted(() => ({ db: null as Pool, sign: vi.fn(async () => "https://storage.example.com/recording") }));
vi.mock("../lib/db.js", () => ({
  queryOne: async (sql: string, args: unknown[]) => (await state.db.query(sql, args)).rows[0],
  queryRows: async (sql: string, args: unknown[]) => (await state.db.query(sql, args)).rows,
}));
vi.mock("../lib/delegatedAccess.js", () => ({ delegatedAccountStatus: async () => "active" }));
vi.mock("../lib/recapAudioStorage.js", async (original) => ({
  ...(await original<typeof import("../lib/recapAudioStorage.js")>()),
  signRecapAudioUrl: state.sign,
}));

const migration = (direction: string) =>
  readFileSync(new URL(`../../../tools/db/migrations/recap-audio-formats.${direction}.sql`, import.meta.url), "utf8");

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("read-aloud enclosure upgrade", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, (db) => {
    state.db = db;
  });

  it("retains old proofs, stored audio, dictionary rows and independent discussion playback through rollback and re-upgrade", async () => {
    const token = randomUUID();
    const id = randomUUID();
    const discussion = randomUUID();
    const { db } = state;

    await db.query(migration("down"));
    // Reconstruct the previous baseline in this empty disposable database.
    await db.query(`
      DROP TABLE recap_audio;
      DROP TABLE recap_pronunciations;
      ALTER TABLE recap_editions DROP COLUMN audio;
      DROP INDEX recap_dictionary_version;
      ALTER TABLE recap_module_revisions ALTER COLUMN edition_id SET NOT NULL
    `);
    await db.query("INSERT INTO profiles(user_id, podcast_feed_token, approved) VALUES('fixture', $1, true)", [token]);
    await db.query(
      `INSERT INTO digests(id, user_id, period_start, period_end, audio_url, audio_duration_seconds, audio_file_size)
       VALUES($1, 'fixture', now(), now(), 'https://storage.googleapis.com/goodbrief-podcast/fixture/old.wav', 90, 100)`,
      [id],
    );

    const path = (key: string) => "/audio/" + key + "/" + recapAudioProof(token, key);
    const old = path(id);

    await db.query(migration("up"));

    // Verify generic global dictionary rows were seeded and owner rows survive downgrade + re-upgrade.
    const seeded = await db.query<{ token: string; spoken: string; category: "currency" | "unit" | "term" | "handle" }>(
      "SELECT token, spoken, category FROM recap_pronunciations WHERE user_id IS NULL ORDER BY category, token",
    );
    expect(seeded.rows).toHaveLength(68);
    expect(seeded.rows.every((row) => ["currency", "unit", "term"].includes(row.category))).toBe(true);
    expect(() => validatePronunciations(seeded.rows)).not.toThrow();
    expect(speechNormalizer(seeded.rows)("The CEO of an AI startup in the US led an IPO.")).toBe(
      "The C E O of an A I startup in the U S led an I P O.",
    );
    await db.query(
      "INSERT INTO recap_pronunciations (user_id, token, spoken, category) VALUES ('fixture', 'Lab7', 'Lab seven', 'term')",
    );
    await db.query(
      `INSERT INTO recap_audio(id, digest_id, kind, audio_url, duration_seconds, file_size)
       VALUES($1, $2, 'discussion', 'gs://goodbrief-podcast/fixture/new.mp3', 30, 50)`,
      [discussion, id],
    );

    for (let run = 0; run < 2; run++) {
      const xml = await (await podcastRoutes.request("/" + token)).text();
      expect(xml).toContain(old);
      expect(xml).toContain('length="100" type="audio/wav"');
      expect(xml).toContain(path(discussion));
      expect(xml).toContain("Discussion");
      expect(xml).not.toContain("storage.googleapis.com");
      for (const method of ["GET", "HEAD"]) {
        expect((await podcastRoutes.request(old, { method })).status).toBe(302);
        expect(state.sign).toHaveBeenLastCalledWith("fixture/old.wav");
        expect((await podcastRoutes.request(path(discussion), { method })).status).toBe(302);
        expect(state.sign).toHaveBeenLastCalledWith("fixture/new.mp3");
        expect((await podcastRoutes.request(old.replace(id, discussion), { method })).status).toBe(404);
      }

      await db.query(migration("down"));
      expect((await db.query("SELECT audio_duration_seconds, audio_file_size FROM digests")).rows[0]).toEqual({
        audio_duration_seconds: 90,
        audio_file_size: 100,
      });

      await db.query(migration("up"));
      expect(
        (await db.query("SELECT count(*)::int AS n FROM recap_pronunciations WHERE user_id IS NULL")).rows[0].n,
      ).toBe(68);
      expect(
        (await db.query("SELECT token FROM recap_pronunciations WHERE user_id = 'fixture'")).rows,
      ).toEqual([{ token: "Lab7" }]);
    }

    await db.query("DELETE FROM digests WHERE id = $1", [id]);
    expect((await db.query("SELECT FROM recap_audio")).rowCount).toBe(0);
  });
});

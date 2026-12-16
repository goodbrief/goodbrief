import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { useBaselineDatabase } from "../test/baselineDatabase.js";
import { recapAudioProof } from "../lib/recapAudioStorage.js";
import { defaultAudio } from "./config.js";
import { createEdition, getEdition, rollback, updateEdition } from "../recapModules/service.js";
import { podcastRoutes } from "../routes/podcast.js";

const state = vi.hoisted(() => ({ db: null as Pool, sign: vi.fn(async () => "https://storage.example.com/recording") }));
vi.mock("../lib/db.js", () => ({
  getPool: () => state.db,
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

const plain = (direction: string) =>
  readFileSync(new URL(`../../../tools/db/migrations/recap-audio-plain-tts.${direction}.sql`, import.meta.url), "utf8");

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("read-aloud enclosure upgrade", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, (db) => {
    state.db = db;
  });

  it("retains old proofs, stored audio and independent discussion playback through rollback and re-upgrade", async () => {
    const token = randomUUID();
    const id = randomUUID();
    const discussion = randomUUID();
    const { db } = state;

    await db.query(migration("down"));
    // Reconstruct the previous baseline in this empty disposable database.
    await db.query(`
      DROP TABLE recap_audio;
      ALTER TABLE recap_editions DROP COLUMN audio;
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

    await db.query(
      `INSERT INTO recap_audio(id, digest_id, kind, audio_url, duration_seconds, file_size)
       VALUES($1, $2, 'discussion', 'gs://goodbrief-podcast/fixture/new.mp3', 30, 50)`,
      [discussion, id],
    );

    for (let run = 0; run < 2; run++) {
      await db.query(plain("up"));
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

      await db.query(plain("down"));
      await db.query(migration("down"));
      expect((await db.query("SELECT audio_duration_seconds, audio_file_size FROM digests")).rows[0]).toEqual({
        audio_duration_seconds: 90,
        audio_file_size: 100,
      });

      await db.query(migration("up"));
    }

    await db.query(plain("up"));
    await db.query("DELETE FROM digests WHERE id = $1", [id]);
    expect((await db.query("SELECT FROM recap_audio")).rowCount).toBe(0);
  });

  it("moves explicit preview choices to Flash and preserves voices and unrelated preferences", async () => {
    const { db } = state;
    await db.query(plain("down"));
    const preview = "gemini-3.1-flash-tts-preview";
    const gemini = { provider: "gemini", voice: "Kore" };
    const lite = { ...gemini, model: "gemini-3.8-flash-lite-tts" };
    const other = { provider: "openrouter", model: "vendor/audio" };
    const profiles = [{ ...gemini, model: preview }, gemini, lite, other, { voice: "Saved", model: preview }];
    for (const [i, tts] of profiles.entries()) {
      await db.query("INSERT INTO profiles(user_id,preferences) VALUES ($1,$2)", [`audio-choice-${i}`, { tts, theme: "apple" }]);
    }
    await db.query(plain("up"));
    const result = await db.query("SELECT preferences FROM profiles WHERE user_id LIKE 'audio-choice-%' ORDER BY user_id");
    expect(result.rows.map(row => row.preferences)).toEqual([
      { ...gemini, model: "gemini-3.8-flash-tts" }, gemini, lite, other, { voice: "Saved" },
    ].map(tts => ({ tts, theme: "apple" })));
  });

  it("migrates saved formats and revision snapshots without changing versions or active leases", async () => {
    const { db } = state;
    const owner = "migration-fixture";
    await db.query("INSERT INTO profiles(user_id) VALUES ($1)", [owner]);
    const audio = defaultAudio();
    audio.formats[0].hosts[0].voice = "Custom";
    const edition = await createEdition(owner, { key: "sample", label: "Original", audio }, "ui");
    const updated = await updateEdition(owner, edition.id, { label: "Updated" }, edition.version, "ui");
    await db.query(plain("down"));
    expect((await getEdition(owner, edition.id)).audio).toEqual({ ...audio, pronunciations: [] });
    const old = { ...audio, pronunciations: [{ token: "Lab7", spoken: "Lab seven", category: "term" }] };
    await db.query("UPDATE recap_editions SET audio=$1 WHERE id=$2", [old, edition.id]);
    await db.query("INSERT INTO recap_pronunciations(user_id, token, spoken, category) VALUES ($1,'Lab7','Lab seven','term')", [owner]);
    await db.query(`INSERT INTO recap_module_revisions(user_id, action, actor)
      VALUES ($1, 'dictionary', 'ui'), ($1, 'rollback_dictionary', 'ui')`, [owner]);
    const bundle = { edition: { ...edition, audio: old }, modules: [] };
    await db.query(`INSERT INTO recap_module_revisions(user_id, edition_id, action, actor, before, after)
      VALUES ($1, $2, 'delete_edition', 'ui', $3, 'null'), ($1, $2, 'rollback_delete_edition', 'ui', 'null', $3)`,
      [owner, edition.id, bundle]);
    const lease = (await db.query(`WITH d AS (
      INSERT INTO digests(user_id, period_start, period_end) VALUES ($1, now(), now()) RETURNING id
    ) INSERT INTO recap_audio(digest_id, kind, started_at) SELECT id, 'discussion', now() FROM d RETURNING id, started_at::text`, [owner])).rows[0];
    await db.query(plain("up"));
    expect((await db.query("SELECT to_regclass('recap_pronunciations') AS name")).rows[0].name).toBeNull();
    expect((await db.query("SELECT started_at::text FROM recap_audio WHERE id=$1", [lease.id])).rows[0].started_at).toBe(lease.started_at);
    const history = (await db.query("SELECT * FROM recap_module_revisions WHERE user_id=$1", [owner])).rows;
    expect(JSON.stringify(history)).not.toMatch(/pronunciations|dictionary/);
    expect(history.find(r => r.action === "delete_edition").before.edition.audio).toEqual(audio);
    expect(await getEdition(owner, edition.id)).toEqual(updated);
    await rollback(owner, history.find(r => r.action === "update_edition").id, "ui");
    const restored = await getEdition(owner, edition.id);
    expect(restored).toMatchObject({ label: "Original", audio });
    await updateEdition(owner, edition.id, { audio }, restored.version, "ui");
  });
});

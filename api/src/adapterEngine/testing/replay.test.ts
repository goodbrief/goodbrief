import { expect, it } from "vitest";
import { modelDigest, runRecorded, type Recording, type ReplayInputs } from "./replay.js";

const start = "https://example.com/bulletin";
const end = "https://example.com/bulletin/current";
const redirect = { status: 302, headers: { location: "/bulletin/current" }, body: "" };
const page = { status: 200, headers: { "content-type": "text/plain" }, body: "Issue one" };
const request = { schema: { type: "string" }, input: { subject: "Bulletin", lines: ["a", "b"] } };
// Pin the digest used by stored recordings across harness changes.
const digest = "188c1e55397491575f3bb83d5f9c7ae32654fddcce93ea526fde30c6f8022e6e";
const recording: Recording = {
  http: [{ method: "GET", url: start, reply: redirect }, { method: "GET", url: end, reply: page }],
  models: { [digest]: "Summary" },
  ids: ["issue-a", "issue-b"],
  timestamps: [1000, 2000],
};

it("replays each redirect hop and every input in call order on each run", async () => {
  async function read(inputs: ReplayInputs) {
    const id = inputs.nextId();
    const opened = inputs.now();
    const first = await inputs.http("GET", start);
    const second = await inputs.http("GET", new URL(first.headers.location, start).href);
    const summary = await inputs.model(request);
    // Application code may mutate its copy of the reply.
    delete second.headers["content-type"];
    return { id, opened, body: second.body, summary, next: inputs.nextId(), closed: inputs.now() };
  }
  const replay = await runRecorded(recording, read);
  expect(replay).toEqual({
    result: { id: "issue-a", opened: 1000, body: "Issue one", summary: "Summary", next: "issue-b", closed: 2000 },
    transcript: [
      { kind: "id", value: "issue-a" }, { kind: "time", value: 1000 },
      { kind: "http", method: "GET", url: start, reply: redirect },
      { kind: "http", method: "GET", url: end, reply: page },
      { kind: "model", digest },
      { kind: "id", value: "issue-b" }, { kind: "time", value: 2000 },
    ],
  });
  expect(await runRecorded(recording, read)).toEqual(replay);
  expect(page.headers).toEqual({ "content-type": "text/plain" });
});

it("fails on an unrecorded redirect target even if the consumer handles the rejection", async () => {
  const incomplete: Recording = { http: [recording.http![0]] };
  await expect(runRecorded(incomplete, async ({ http }) => {
    const first = await http("GET", start);
    await http("GET", new URL(first.headers.location, start).href).catch(() => null);
  })).rejects.toThrow("Unrecorded HTTP request: GET " + end);
});

it("requires the recorded method as well as the exact URL", async () => {
  // @ts-expect-error Runtime callers cannot use another method either.
  await expect(runRecorded(recording, ({ http }) => http("POST", start))).rejects.toThrow("POST " + start);
  await expect(runRecorded(recording, ({ http }) => http("GET", start + "?page=2"))).rejects.toThrow(start + "?page=2");
});

it("keys model replies by both schema and input across object key order", async () => {
  const reordered = { input: { lines: ["a", "b"], subject: "Bulletin" }, schema: request.schema };
  expect((await runRecorded(recording, inputs => inputs.model(reordered))).result).toBe("Summary");
  for (const other of [{ ...request, schema: {} }, { ...request, input: { ...request.input, lines: ["b", "a"] } }]) {
    await expect(runRecorded(recording, inputs => inputs.model(other))).rejects.toThrow("Unrecorded model request: " + modelDigest(other));
  }
});

it("fails on exhausted ID and clock streams", async () => {
  await expect(runRecorded({}, inputs => inputs.nextId())).rejects.toThrow("ID stream exhausted");
  await expect(runRecorded({}, inputs => inputs.now())).rejects.toThrow("recorded timestamp");
});

it("bounds model input and the number of replayed calls", async () => {
  expect(() => modelDigest({ schema: {}, input: Array(8193) })).toThrow("request too complex");
  await expect(runRecorded(recording, async ({ http }) => {
    for (let i = 0; i < 257; i++) await http("GET", start);
  })).rejects.toThrow("Replay event limit exceeded");
});

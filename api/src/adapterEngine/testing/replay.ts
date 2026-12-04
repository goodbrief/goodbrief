import { createHash } from "node:crypto";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export interface ModelRequest { schema: Json; input: Json }

export interface HttpReply {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** Each request reads one hop. The caller decides whether to request Location. */
export interface ReplayInputs {
  http(method: "GET" | "HEAD", url: string): Promise<HttpReply>;
  model(request: ModelRequest): Promise<Json>;
  nextId(): string;
  now(): number; // milliseconds since epoch
}

export interface Recording {
  http?: readonly { method: "GET" | "HEAD"; url: string; reply: HttpReply }[];
  models?: Readonly<Record<string, Json>>;
  ids?: readonly string[];
  timestamps?: readonly number[];
}

type Event =
  | { kind: "http"; method: string; url: string; reply: HttpReply }
  | { kind: "model"; digest: string }
  | { kind: "id"; value: string }
  | { kind: "time"; value: number };

/** Hash the ordered pair. Object field order is immaterial, array order is significant. */
export function modelDigest({ schema, input }: ModelRequest): string {
  let nodes = 0;
  let bytes = 0;
  function countText(value: string) {
    bytes += Buffer.byteLength(value);
    if (bytes > 256 * 1024) throw new Error("Recorded model request too large");
  }
  function canonical(value: Json, depth: number): Json {
    if (++nodes > 8192 || depth > 32) throw new Error("Recorded model request too complex");
    if (typeof value === "string") countText(value);
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (Array.isArray(value)) {
      if (value.length > 8192 - nodes) throw new Error("Recorded model request too complex");
      return Array.from(value, item => canonical(item, depth + 1));
    }
    if (typeof value !== "object") throw new Error("Expected JSON in recorded model request");
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== null && prototype !== Object.prototype) throw new Error("Expected a JSON object");
    const keys = Object.keys(value);
    if (keys.length > 8192 - nodes) throw new Error("Recorded model request too complex");
    return Object.fromEntries(keys.sort().map(key => {
      countText(key);
      return [key, canonical(value[key], depth + 1)];
    }));
  }
  const serialized = JSON.stringify(canonical([schema, input], 0));
  return createHash("sha256").update(serialized).digest("hex");
}

export async function runRecorded<T>(
  recording: Recording,
  run: (inputs: ReplayInputs) => T | Promise<T>,
): Promise<{ result: T; transcript: Event[] }> {
  const transcript: Event[] = [];
  const replies = new Map<string, HttpReply>();
  for (const { method, url, reply } of recording.http ?? []) {
    const key = method + " " + url;
    if (replies.has(key)) throw new Error("Duplicate HTTP recording: " + key);
    replies.set(key, reply);
  }
  // A consumer may catch a missing response and try a fallback. The test still fails.
  let failure: Error | undefined;
  function fail(message: string): never {
    failure ??= new Error(message);
    throw failure;
  }
  function record(event: Event) {
    if (transcript.length >= 256) fail("Replay event limit exceeded");
    transcript.push(event);
  }
  let idIndex = 0, timeIndex = 0;
  const result = await run({
    async http(method, url) {
      const reply = replies.get(method + " " + url);
      if ((method !== "GET" && method !== "HEAD") || !reply) fail("Unrecorded HTTP request: " + method + " " + url);
      record({ kind: "http", method, url, reply: structuredClone(reply) });
      return structuredClone(reply);
    },
    async model(request) {
      const digest = modelDigest(request);
      if (!recording.models || !Object.hasOwn(recording.models, digest)) fail("Unrecorded model request: " + digest);
      record({ kind: "model", digest });
      return structuredClone(recording.models[digest]);
    },
    nextId() {
      const value = recording.ids?.[idIndex++];
      if (value === undefined) fail("Recorded ID stream exhausted");
      record({ kind: "id", value });
      return value;
    },
    now() {
      const value = recording.timestamps?.[timeIndex++];
      if (!Number.isSafeInteger(value)) fail("Missing or invalid recorded timestamp");
      record({ kind: "time", value });
      return value;
    },
  });
  if (failure) throw failure;
  return { result, transcript };
}

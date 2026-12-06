import { object, string, integer, boolean, uuid, choice } from "../../lib/mcpControlSchema.js";

export const listInput = object({ limit: { ...integer(1, 100), default: 25 }, cursor: uuid,
  include_total: { ...boolean, default: false }, feed_id: uuid });
const title = { ...string(200), minLength: 1, pattern: "\\S" };
const category = string(120);
export const crawlUrl = { ...string(4000), pattern: "^https://" };
const byKind = (kind: string, crawl: boolean) => object({ title, category, kind: choice(kind), ...(crawl ? { url: crawlUrl } : {}) },
  crawl ? ["title", "kind", "url"] : ["title", "kind"]);
export const createInput = { ...object({ title, category, kind: choice("email", "crawl"), url: crawlUrl }, ["title", "kind"]),
  anyOf: [byKind("email", false), byKind("crawl", true)] };
const digest = { ...string(64), minLength: 64, pattern: "^[a-f0-9]{64}$" };
export const activateInput = object({ feed_id: uuid, proposal_id: uuid, base_revision: integer(0, 2147483646),
  candidate_digest: digest, fixture_digest: digest, mode: { ...choice("active", "shadow"), default: "active" },
  publish_mode: { ...choice("issue", "item"), default: "issue" }, include_in_search: { ...boolean, default: false } },
  ["feed_id", "proposal_id", "base_revision", "candidate_digest", "fixture_digest"]);

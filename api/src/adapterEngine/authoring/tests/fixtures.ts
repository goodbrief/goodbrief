import { readFileSync } from "node:fs";
import definition from "../../examples/saved-search-alerts/layouts.definition.json" with { type: "json" };
import expected from "../../examples/saved-search-alerts/expected.json" with { type: "json" };

export { definition };
function mail(name: keyof typeof expected) {
  const body = readFileSync(new URL("../../examples/saved-search-alerts/fixtures/" + name + ".html", import.meta.url), "utf8")
    .split("https://click.example.com").join(definition.network.allowedOrigins[0])
    .split("https://img.example.org").join(definition.network.allowedOrigins[1]);
  return { kind: "newsletter" as const, subject: expected[name].subject, sender: "fixture@" + definition.match.senderDomain,
    body, receivedAt: "2040-04-01T12:00:00Z" };
}
export const samples = {
  now: 0,
  positive: [mail("daily-1"), mail("daily-2"), mail("weekly"), mail("top-vehicle"), mail("empty")],
  negative: [
    { ...mail("daily-1"), sender: "fixture@example.com" },
    { ...mail("daily-1"), body: "<p>Unrelated newsletter</p>" },
  ],
};

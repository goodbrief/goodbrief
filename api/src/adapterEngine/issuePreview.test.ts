import { expect, it } from "vitest";
import example from "./examples/classifieds.definition.json" with { type: "json" };
import { extractDefinitionInput, runDefinitionPreview } from "./preview.js";

const mail = { kind: "newsletter", sender: "bulletin@example.com", subject: "Bulletin" } as const;
const marker = "No listings (today).";

it("preserves blank crawler layout diagnostics and prevents publishing a missing issue body", () => {
  const definition = { ...example, kind: "crawler", match: { origin: "https://example.org", pathPrefix: "/bulletin" },
    extract: { html: { layouts: [{ name: "article", items: "article", columns: [
      { field: "title" }, { field: "key", attribute: "id" },
    ] }] } } };
  const input = { kind: "crawler", url: "https://example.org/bulletin", body: "  " } as const;
  for (const [def, outcome] of [
    [definition, "unrecognizedTemplate"], [{ ...definition, emptyResult: { when: "noItems" } }, "missingHtml"],
  ] as const) {
    const result = runDefinitionPreview(def, input);
    expect(result.outcome).toBe(outcome);
    expect(extractDefinitionInput(def, input)).toEqual({ result, extracted: 0 });
  }
});

it("checks the envelope, HTML and body matcher before accepting the empty marker", () => {
  const definition = { ...example, match: { ...example.match, bodyContains: "Bulletin" },
    extract: { html: { items: "article", columns: [{ field: "title" }, { field: "key", attribute: "id" }] } },
    emptyResult: { when: "marker", marker } };
  expect(runDefinitionPreview(definition, { ...mail, sender: "bulletin@alerts.example.com" }).outcome).toBeUndefined();
  expect(runDefinitionPreview(definition, mail).outcome).toBe("missingHtml");
  expect(runDefinitionPreview(definition, { ...mail, body: marker }).outcome).toBe("unrecognizedTemplate");
  expect(runDefinitionPreview(definition, { ...mail, body: `<main>Bulletin<p>${marker}</p></main>` }))
    .toMatchObject({ outcome: "matchedEmpty", items: [] });
});

it("keeps envelope fields from turning a zero-match line into an issue child", () => {
  const definition = { ...example, emptyResult: { when: "noItems" },
    fields: [{ name: "title", type: "text", fromInput: "subject" }, { name: "key", type: "text" }],
    identity: { fields: ["title"] }, extract: { lines: { delimiter: " | ", columns: [{ field: "key", index: 1 }] } } };
  expect(runDefinitionPreview(definition, { ...mail, body: marker })).toMatchObject({
    outcome: "matchedEmpty", items: [], identityKeys: [], rejected: [{ index: 0, reason: "Unrecognized line" }],
  });
  expect(runDefinitionPreview(definition, { ...mail, body: marker + "\nDesk | desk" })).toMatchObject({
    outcome: "matched", items: [{ title: mail.subject, key: "desk" }], rejected: [{ index: 0, reason: "Unrecognized line" }],
  });
});

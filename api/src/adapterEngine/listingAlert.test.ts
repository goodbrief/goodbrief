import { expect, it } from "vitest";
import alert from "./examples/listing-alert.definition.json" with { type: "json" };
import { runDefinitionPreview } from "./preview.js";
import { validateDefinition } from "./validate.js";

const mail = { kind: "newsletter" as const, sender: "alerts@" + alert.match.senderDomain, subject: "0 listings" };
const card = "<article><h2>Sample</h2><a href='https://example.org/go/1'>Details</a></article>";
function preview(subject: string, body?: string, links = false) {
  const expectedCount = { ...alert.extract.expectedCount, zeroIsFailure: links ? "whenLinksPresent" : "whenExpected" };
  return runDefinitionPreview({ ...alert, extract: { ...alert.extract, expectedCount } }, { ...mail, subject, body });
}

it("keeps real empty bulletins, warns on a partial match and retries a promised zero", () => {
  expect(preview("0 listings", "<main>No listings today</main>")).toMatchObject({ outcome: "matchedEmpty", warnings: [] });
  expect(preview("2 listings", card)).toMatchObject({ outcome: "matched", warnings: ["Expected 2 cards, recognized 1"] });
  expect(runDefinitionPreview(alert, { ...mail, subject: "2 listings" }).outcome).toBe("unexpectedZero");
  for (const body of ["", "<p>No listings today</p>", "<article></article>"]) {
    expect(preview("\u20032 listings", body).outcome).toBe("unexpectedZero");
  }
  expect(preview("999999999999 listings", "<p>No listings today</p>")).toMatchObject({
    outcome: "matchedEmpty", warnings: ["Invalid expected card count"],
  });
});

it("only counts eligible sanitized HTML anchors as link evidence", () => {
  for (const href of ["https://example.org/going", "https://example.org:444/go", "https://example.org.invalid/go",
    "javascript:void(0)", "https://example.org/go/" + "a".repeat(4096)]) {
    expect(preview("Bulletin", "<p>No listings today</p><a href='" + href + "'>More</a>", true).outcome).toBe("matchedEmpty");
  }
  const fake = '<!-- <a href="https://example.org/go"> --> <script>ignored</script><img src="https://example.org/go">';
  expect(preview("0 listings", "<p>No listings today</p>" + fake, true).outcome).toBe("matchedEmpty");
  expect(preview("Bulletin", "<a href='https://example.org/go/1'>Details</a>", true).outcome).toBe("unexpectedZero");
  expect(preview("1 listing", card.replace("<h2>Sample</h2>", ""), true).outcome).toBe("unexpectedZero");
  expect(preview("1 listing", "x".repeat(131073)).warnings).toEqual(["Invalid or oversized preview input"]);
});

it("rejects unknown failure rules and leaves earlier pins warning-only", () => {
  const expectedCount = { ...alert.extract.expectedCount };
  delete expectedCount.zeroIsFailure;
  const def = { ...alert, extract: { ...alert.extract, expectedCount } };
  expect(runDefinitionPreview(def, { ...mail, subject: "2 listings", body: "No listings today" }))
    .toMatchObject({ outcome: "matchedEmpty", warnings: ["Expected 2 cards, recognized 0"] });
  expect(() => validateDefinition({ ...alert, extract: { ...alert.extract, expectedCount: { ...expectedCount, zeroIsFailure: "anything" } } })).toThrow();
});

// Rejected rows still count as recognized boundaries, but cannot satisfy a promised listing.
it("warns when all boundaries match and only some rows survive field checks", () => {
  expect(preview("2 listings", card + "<article></article>")).toMatchObject({
    outcome: "matched", warnings: ["Expected 2 cards, accepted 1"],
  });
});

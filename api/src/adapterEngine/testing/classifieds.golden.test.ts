import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parseListings } from "../../adapters/examples/classifieds/parse.js";

function fixture(name: string) {
  return readFileSync(new URL("./fixtures/classifieds/" + name, import.meta.url), "utf8");
}

const expected = JSON.parse(fixture("expected.json"));
it.each(["issue", "empty"])("replays the %s through the public classifieds parser", name => {
  const text = fixture(name + ".txt");
  expect(parseListings(text)).toEqual(expected[name].asReceived);
  // The worker passes only text_body. Adapt only the fixture origin to the
  // exact synthetic publisher that the existing parser recognizes.
  const publisherText = text.replaceAll("https://example.com/", "https://example.test/");
  expect(parseListings(publisherText)).toEqual(expected[name].publisherRecords);
});

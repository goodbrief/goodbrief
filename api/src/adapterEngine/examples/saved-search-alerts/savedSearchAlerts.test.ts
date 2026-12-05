import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runDefinitionPreview, validateDefinition } from "../../index.js";
import { safeFetch } from "../../../lib/ssrf.js";
import { resolvedPreview, resolveListingCards } from "../../listingLinks.js";
import { recordedRedirect } from "../../testing/__tests__/savedSearchRedirects.js";
import expected from "./expected.json" with { type: "json" };
import layouts from "./layouts.definition.json" with { type: "json" };
import daily from "./daily.definition.json" with { type: "json" };
import second from "./second.definition.json" with { type: "json" };
import featured from "./featured.definition.json" with { type: "json" };
import compact from "./compact.definition.json" with { type: "json" };

vi.mock("../../../lib/ssrf.js", async original => ({ ...await original<object>(), safeFetch: vi.fn(), assertSafeUrl: vi.fn() }));
beforeEach(() => { vi.mocked(safeFetch).mockReset().mockImplementation(recordedRedirect); });

const definitions = [daily, second, featured, compact].map(validateDefinition);
type Fixture = keyof typeof expected;
function input(name: Fixture) {
  return { kind: "newsletter" as const, sender: "fixture@" + daily.match.senderDomain,
    subject: expected[name].subject,
    body: readFileSync(new URL("./fixtures/" + name + ".html", import.meta.url), "utf8") };
}
async function replay(name: Fixture, defs = definitions) {
  return Promise.all(defs.map(async def => {
    const run = runDefinitionPreview(def, input(name));
    const { cards, retry } = await resolveListingCards(def, run, {}, 1, "owner", "definition", { consume: async () => true });
    expect(retry).toBeUndefined();
    return resolvedPreview(def, run, cards, () => 0);
  }));
}

describe("saved-search newsletters", () => {
  it.each(Object.keys(expected) as Fixture[])("extracts the recorded synthetic fields from %s", async name => {
    const runs = await replay(name);
    const items = runs.flatMap(r => r.items);
    expect(items).toEqual(expected[name].items);
    expect(runs.reduce((n,r) => n + Number(r.statistics?.vehicleCount ?? 0), 0)).toBe(items.length);
    for (const r of runs.filter(r => r.statistics)) {
      expect(r.statistics).toMatchObject({medianPrice: null, mileageHistogram: [], pricedInRange: 0, kmInRange: 0});
      const fuelCount = r.items.filter(i => i.fuel === "Diesel").length;
      const electricCount = r.items.filter(i => i.fuel === "Elektro").length;
      expect(r.statistics?.countByFuel).toEqual([
        ...(fuelCount ? [{key:"Diesel", value:fuelCount}] : []),
        ...(electricCount ? [{key:"Elektro", value:electricCount}] : []),
      ]);
    }
    const rejected = runs.flatMap(r => r.rejected);
    expect(rejected).toEqual(name === "weekly" ? [
      {index:0, reason:"Missing or invalid fields: hero, detailLink"},
      {index:1, reason:"Missing or invalid fields: title, hero"},
      {index:2, reason:"Missing or invalid fields: title, hero, detailLink"},
      {index:4, reason:"Missing or invalid fields: title, hero, detailLink"},
    ] : []);
    if (items.length) expect(runs.flatMap(r => r.warnings)).toContain("Item 0: invalid field price");
    else expect(runs[0].statistics?.vehicleCount).toBe(0);
  });

  it("resolves rotating detail links to repeatable listing keys across deliveries", async () => {
    const first = (await replay("daily-1"))[0];
    const updated = (await replay("daily-2"))[1];
    const weekly = (await replay("weekly"))[2];
    expect(first.identityKeys).toHaveLength(1);
    expect(updated.identityKeys).toEqual(first.identityKeys);
    expect(weekly.identityKeys).toEqual(first.identityKeys);
    expect(updated.items[0].priceLabel).not.toEqual(first.items[0].priceLabel);
    const runs = await Promise.all((Object.keys(expected) as Fixture[]).map(n => replay(n)));
    const all = runs.flat().flatMap(r => r.identityKeys);
    expect(all).toHaveLength(7);
    expect(new Set(all).size).toBe(3);
  });

  it("keeps both pending observations when distinct compact cards share one image", () => {
    const mail = input("weekly");
    const [, first, later] = expected.weekly.items;
    mail.body = mail.body.replaceAll(later.hero, first.hero);
    const result = runDefinitionPreview(compact, mail);
    expect(result.identityKeys).toEqual([null, null]);
    expect(result.items.map(i => i.title)).toEqual([first.title, later.title]);
    expect(result.statistics?.vehicleCount).toBe(2);
  });

  it("keeps an unpriced vehicle and does not borrow a later card's price", () => {
    const mail = input("daily-2");
    mail.body = mail.body.replaceAll(expected["daily-2"].items[0].priceLabel, "Preis auf Anfrage");
    const row = runDefinitionPreview(daily, mail).items[0];
    expect(row.priceLabel).toBe("Preis auf Anfrage");
    expect(row.price).toBeUndefined();
    expect(row.hero).toBe(expected["daily-2"].items[0].hero);
  });

  it("separates numeric formatting failures from range, selection and metric behaviour", () => {
    const mail = input("daily-1");
    const range = {helper:"plausibleRange", params:{field:"priceAmount",min:1,max:2000000,inclusive:true}};
    const def = {...daily, extract:{...daily.extract, validate:[range], select:[range]}};
    expect(runDefinitionPreview(def,mail).rejected).toEqual([{index:0,reason:"Failed /extract/validate/0"}]);
    mail.body = mail.body.replaceAll(expected["daily-1"].items[0].priceLabel, "73.217");
    const result = runDefinitionPreview(def, mail);
    expect(result.rejected).toEqual([]);
    expect(result.items[0].price).toEqual({amount:73217,currency:"EUR"});
    expect(result.statistics).toMatchObject({medianPrice:73217,pricedInRange:1});
  });

  it("requires the exact sender domain and the tracking marker", () => {
    const mail = input("daily-1");
    expect(runDefinitionPreview(daily,{...mail,sender:"fixture@example.com"}).items).toEqual([]);
    expect(runDefinitionPreview(daily,{...mail,body:mail.body.replaceAll(daily.match.bodyContains,"click.example.com")}).items).toEqual([]);
  });

  it.each(Object.keys(expected) as Fixture[])("recognizes the cards in %s with one definition", name => {
    const mail = { ...input(name), receivedAt: "2040-03-01T23:00:00Z" };
    const run = runDefinitionPreview(layouts, mail);
    expect(run.warnings).toEqual([]);
    expect(run.rejected).toEqual([]);
    expect(run.outcome).toBe(name === "empty" ? "matchedEmpty" : "matched");
    expect(run.items.map(i => i.detailLink)).toEqual(expected[name].items.map(i => i.detailLink));
    for (const [i, row] of run.items.entries()) {
      const record = expected[name].items[i];
      expect(row.emissionClass).toBe(record.emissionClass);
      expect(row.emissionClassShort).toBe("emissionClassShort" in record ? record.emissionClassShort : undefined);
      expect(row).toMatchObject({ title: record.title, truncated: record.title.endsWith("..."),
        hero: record.hero, link: record.link, priceLabel: record.priceLabel,
        specLine: record.specLine, subject: mail.subject, observedAt: mail.receivedAt, preheader: "Beispielvorschau" });
    }
  });

  it("parses qualified money, tile units and decimal commas in compact and lead cards", () => {
    const mail = input("weekly");
    const run = runDefinitionPreview(layouts, mail);
    expect(run.items).toMatchObject([
      { price: { amount: 73217, currency: "EUR" }, km: 31237, powerPS: 293, fuel: "Diesel", consumption: 7.3, co2: 173 },
      { priceAmount: 66319, km: 28213, powerPS: 287, powerKW: 211, fuel: "Diesel" },
      { priceAmount: 91137, km: 11327, powerPS: 317, powerKW: 233, fuel: "Elektro" },
    ]);
    mail.body = mail.body.replaceAll(expected.weekly.items[0].priceLabel, "Preis auf Anfrage")
      .replaceAll(expected.weekly.items[1].priceLabel, "65.000 € VB");
    const qualified = runDefinitionPreview(layouts, mail);
    expect(qualified.warnings).toEqual([]);
    expect(qualified.items[0].price).toEqual({ amount: null, currency: "EUR", qualifier: "Preis auf Anfrage" });
    expect(qualified.items[1].price).toEqual({ amount: 65000, currency: "EUR", qualifier: "VB" });
    expect(qualified.items.slice(0, 2).map(i => i.pricePerKm)).toEqual([undefined, undefined]);
    expect(qualified.statistics).toMatchObject({ priced: 1, inventory: 0 });
  });

  it("omits both optional emissions fields when the spec has no label", () => {
    const mail = input("daily-1");
    const body = mail.body.replace(", " + expected["daily-1"].items[0].emissionClass, "");
    const run = runDefinitionPreview(layouts, { ...mail, body });
    expect(run.warnings).toEqual([]);
    expect(run.items[0].registration).toBe("2037-09");
    expect(run.items[0]).not.toHaveProperty("emissionClass");
    expect(run.items[0]).not.toHaveProperty("emissionClassShort");
  });

  it("keeps month precision and computes registration-year and mileage-band medians", () => {
    const run = runDefinitionPreview(layouts, input("weekly"));
    expect(run.items.map(i => i.registration)).toEqual(["2037-09", "2038-07", "2039-04"]);
    expect(run.statistics).toMatchObject({
      byYear: [{ key: "2037", value: 73217 }, { key: "2038", value: 66319 }, { key: "2039", value: 91137 }],
      byMileage: [{ key: "10000", value: 91137 }, { key: "20000", value: 66319 }, { key: "30000", value: 73217 }],
    });
    expect(run.items[0].pricePerKm).toBe(2.34);
    const gallery = runDefinitionPreview(layouts, input("daily-1")).items[0].gallery;
    expect(gallery).toHaveLength(3);
  });

  it("compares the subject count before identity replacement and retains observation statistics", () => {
    const mail = input("daily-2");
    const [first, later] = expected["daily-2"].items;
    mail.body = mail.body.replaceAll(later.detailLink, first.detailLink);
    const run = runDefinitionPreview(layouts, { ...mail, receivedAt: "2040-05-01T12:00:00Z" });
    expect(run.warnings).toEqual([]);
    expect(run.items).toHaveLength(2);
    expect(run.statistics).toMatchObject({ inventory: 0, observations: 2, monthly: [{ key: "2040-05", value: 69366 }] });
    expect(runDefinitionPreview(layouts, { ...mail, subject: "3 cards" }).warnings).toEqual(["Expected 3 cards, recognized 2"]);
  });

  it("distinguishes missing HTML, changed templates, and a matched zero-card issue", () => {
    const mail = input("empty");
    expect(runDefinitionPreview(layouts, { ...mail, body: "" }).outcome).toBe("missingHtml");
    expect(runDefinitionPreview(layouts, { ...mail, subject: "2 cards" })).toMatchObject({
      outcome: "unrecognizedTemplate", warnings: ["Expected 2 cards, recognized 0"],
    });
    expect(runDefinitionPreview(layouts, mail).outcome).toBe("matchedEmpty");
  });

  it.each(Object.keys(expected) as Fixture[])("resolves the recorded multi-layout redirects in %s", async name => {
    const [result] = await replay(name, [validateDefinition(layouts)]);
    expect(result.items.map(row => row.listingId)).toEqual(expected[name].items.map(row => row.listingId));
    expect(safeFetch).toHaveBeenCalledTimes(result.items.length);
  });
});

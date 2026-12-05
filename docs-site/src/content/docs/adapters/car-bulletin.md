---
title: "From one car bulletin to two listing records"
description: "Preview a synthetic saved-search email as one issue with typed child records."
---

A saved-search service sends one email when cars match a reader’s filters. In this example, the sender is `alerts@example.com`, the subject is `2 cars in your saved search`, and the HTML body contains two cards. Each detail link identifies a listing within this invented publisher’s catalog.

```html
<article><a href="https://cars.example.com/car/41">Aster City</a>
  <b>12.400 €</b><span>38.500 km</span></article>
<article><a href="https://cars.example.com/car/75">Birch Tour</a>
  <b>Preis auf Anfrage</b><span>9.200 km</span></article>
```

## Definition

Each `article` supplies one row. The definition retains the displayed labels, parses prices and mileage, and marks mileage for indexed filtering. The link comes directly from the publisher in this example. For tracking links whose tokens change with every email, use a verified listing ID. [Link resolution and observations](/adapters/definitions/#listing-identity-and-observations)

```json
{
  "schemaVersion": 1,
  "name": "Saved car search",
  "kind": "newsletter",
  "match": {"senderAddress": "alerts@example.com"},
  "network": {"allowedOrigins": ["https://cars.example.com"], "pathPrefixes": ["/car"]},
  "fields": [
    {"name": "title", "type": "text", "required": true},
    {"name": "detail", "type": "url", "required": true},
    {"name": "priceLabel", "type": "text"},
    {"name": "distance", "type": "text"},
    {"name": "price", "type": "money", "currency": "EUR", "derive": {
      "helper": "parseMoney", "params": {"field": "priceLabel", "locale": "de-DE",
        "currency": "EUR", "symbols": ["€"], "qualifiers": ["Preis auf Anfrage"]}}},
    {"name": "km", "type": "integer", "filterable": true, "derive": {
      "helper": "parseQuantity", "params": {"field": "distance", "locale": "de-DE", "unit": "km"}}}
  ],
  "extract": {
    "html": {"items": "article", "columns": [
      {"field": "title", "selector": "a"},
      {"field": "detail", "selector": "a", "attribute": "href"},
      {"field": "priceLabel", "selector": "b"},
      {"field": "distance", "selector": "span"}
    ]},
    "expectedCount": {"source": "subject", "grammar": "leadingInteger", "whenPresent": true,
      "compare": "recognizedCards", "onMismatch": "warn"}
  },
  "identity": {"source": "detail", "scope": ["owner", "source"]},
  "observationKey": ["source", "messageId", "cardIndex"],
  "publish": {"mode": "issue"},
  "view": {"listing": {"version": 1, "label": "Cars", "card": {
    "title": "title", "price": "price", "link": "detail", "badges": ["km"]}}}
}
```

## Result

`runDefinitionPreview` returns these two items in email order. In active issue mode, the worker publishes one article titled **2 cars in your saved search**. Both child records reference that article. The second price has a known currency and a qualifier. Its amount stays null in numeric comparisons.

```json
[
  {"title":"Aster City","detail":"https://cars.example.com/car/41","priceLabel":"12.400 €","distance":"38.500 km","price":{"amount":12400,"currency":"EUR"},"km":38500},
  {"title":"Birch Tour","detail":"https://cars.example.com/car/75","priceLabel":"Preis auf Anfrage","distance":"9.200 km","price":{"amount":null,"currency":"EUR","qualifier":"Preis auf Anfrage"},"km":9200}
]
```

The issue article omits the detail URLs. Both child records keep them for identity. In the multi-layout saved-search example, `emissionClass` keeps the publisher’s label and `euroClass` derives the filterable `emissionClassShort` card badge. For example, `Schadstoffklasse Euro 6d` displays as `Euro 6d`. [Saved-search definitions and fixtures](https://github.com/goodbrief/goodbrief/tree/main/api/src/adapterEngine/examples/saved-search-alerts)

If another issue lists the Aster at €11,900 under the same detail URL, that issue gets its own child. The latest listing shows the new price and the observation history retains both prices. Replaying the original delivery reuses its original observations.

For an offline replay, save the definition as `cars.json` and the mail body as `cars.html` in a temporary directory. From the public checkout, with the locked API dependencies installed, pass both paths:

```sh
api/node_modules/.bin/tsx -e '
  const fs = require("node:fs");
  const {validateDefinition, runDefinitionPreview} = require("./api/src/adapterEngine/index.ts");
  const [definition, body] = process.argv.slice(1).map(p => fs.readFileSync(p, "utf8"));
  const result = runDefinitionPreview(validateDefinition(JSON.parse(definition)), {
    kind: "newsletter", sender: "alerts@example.com", subject: "2 cars in your saved search", body
  });
  console.log(JSON.stringify(result.items, null, 2));
' /path/to/cars.json /path/to/cars.html
```

## Test the bulletin as a proposal

Use the definition above as `candidate` and set `baseRevision` to `0`. In `samples.positive`, supply one `newsletter` sample with the sender, subject and HTML above. For `samples.negative`, copy that sample and change only `sender` to `other@example.com`. This checks that a bulletin from a different sender cannot produce listings even when its cards match.

After `propose_adapter`, pass the returned `proposalId` to `test_adapter_proposal`. Expect two items for the positive sample, `outcome: "unmatched"` for the negative sample and `result.passed: true` overall. To bind this definition during owner confirmation, use `publishMode: "issue"` to match its declared publication mode. [Review and confirm the proposal](/adapters/authoring/#confirm-the-reviewed-version)

# Writing an adapter

GoodBrief loads trusted extensions at build time. The API reads the typed `adapters` array in
`api/src/adapters/registered.ts`. The web client reads its own array in `src/adapters/registered.ts`.
An empty array on either side is supported. Persisted subtype and preference keys are stable strings.
Removing a registration leaves its data available for a later reinstall.

## A deterministic crawler

An API `FeatureAdapter` can contribute a crawler that recognizes a specific URL. Its `read` method
returns a structured snapshot and a function that renders a change report. The shared crawler retains
scheduling, comparison, history, duplicate suppression, ownership and article publication.
The URL matcher also selects the credential requirements for HTTP and MCP writes. Use these handlers
for sources that need no paid fetch provider. Use the existing bounded `safeFetch` for network
access and validate the response before returning a snapshot.

This synthetic adapter demonstrates the contract without a network request.

```ts
import type { FeatureAdapter } from "./types.js";

export const sample: FeatureAdapter = {
  crawler: {
    matches: url => url === "https://example.com/sample",
    schema: { type: "object", properties: { count: { type: "integer" } } },
    async read() {
      const data = { count: 3 };
      return { data, changeHtml: () => `<p>Count: ${data.count}</p>` };
    },
  },
};
```

Add the object to the API registration array. Unmatched URLs continue through the configured
crawler provider. Only interpolate validated values or escaped text into HTML.

## Structured newsletters

Register a unique lowercase `newsletter.subtype`, icon and MCP descriptions. The core webhook verifies
the signature, resolves the owned feed, checks pause state and queues a recognized subtype.
Supply the queue consumer in the adapter. Claim only its work, fence concurrent retries, persist
progress and deduplicate publication. The generic newsletter path remains available for unknown subtypes.
Registered subtypes are excluded from chronological UI search and story clustering.

`contentRoutes` and `storyRoutes` mount on their respective Hono routers. Attach the provided
`requireAuth` or `requireCron` middleware to each route. Resolve user identity from authenticated
context, check child and parent ownership, parameterize SQL and bound requests. Treat email and extracted
text as untrusted. A `library` contribution provides a fixed MCP projection, required scopes,
parent ownership guards and indexed search columns. Test its list, search and fetch paths with
cross-owner records. Never register an arbitrary caller-selected table or SQL fragment.

## Web client

A `UiAdapter` can register a `NewsletterView` with the same subtype, a sidebar key and icon,
a creation dialog, a feed view, catalog text and prompt metadata. Components can use
`React.lazy`. Fetch owned data through the existing typed API helpers. The registry drives
navigation, filter visibility, settings defaults and onboarding. The core newsletter manager
continues to list ordinary feeds and saved feeds whose extension has been removed.

## Installation defaults

Optional `tickers` provide an initial watchlist. A legacy recap registration supplies a prompt
and presentation defaults for an existing recap ID. An adapter can add a recap instruction
for matching source articles. The optional `suppliedPhotos` setting selects a recap section
whose Agent News articles contribute validated photographs already present in their reports. Per-user preferences and schedules take precedence over defaults.
Keep API and client registrations aligned where both surfaces expose the same preference.

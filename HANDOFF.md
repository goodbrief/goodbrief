# Handoff

Main includes the newsletter sanitizer fix on top of the prompt-injection
hardening (render sanitizer, ai_actions for recap MCP writes, MCP rate limit,
prompt fencing).

Newsletter and article HTML sanitizing now separates two kinds of hiding in
api/src/lib/previewText.ts. Whole-element hiding (display:none, visibility,
opacity:0, hidden attributes, clipped zero boxes) removes the element and its
contents. Inherited text styling (font-size:0, transparent colour, off-screen
text-indent) only removes the text it applies to and is overridden by a
descendant's own visible values, so font-size:0 layout wrappers from MJML-style
templates keep their visible blocks and images. Stylesheet rules nested in
@media blocks are no longer applied unconditionally. The server prune
(emailHtml.ts), preview and model-input text extraction, and the web sanitizer
(src/lib/markdownUtils.ts) share these helpers.

Verified: CI green on the PR head; regression tests use a synthetic font-size:0
wrapper template.

Remaining work: none planned. Open items are tracked in the issue list.

This checkpoint describes code and CI state. It is not a release instruction.

/**
 * Presentational HTML layout attributes used by email templates. DOMPurify runs its
 * ALLOWED_URI_REGEXP check on every attribute that is not URI-safe, so a strict
 * http(s)-only regexp also drops harmless values such as width="100%". The sanitizers
 * keep these attributes when the value is a plain length or a known keyword, and still
 * drop anything else (for example `javascript:`).
 */
export type AttributeHookEvent = {
  attrName: string;
  attrValue: string;
  keepAttr: boolean;
  allowedAttributes: Record<string, boolean>;
  forceKeepAttr?: boolean;
};

const LENGTH = /^\d{1,5}(?:\.\d{1,3})?(?:%|px)?$/;
const LENGTH_OR_AUTO = /^(?:\d{1,5}(?:\.\d{1,3})?(?:%|px)?|auto)$/;
const COLOR = /^(?:#[0-9a-f]{3}|#[0-9a-f]{6}|[a-z]{3,20})$/i;

const LAYOUT_VALUE_CHECKS: Record<string, RegExp> = {
  width: LENGTH_OR_AUTO,
  height: LENGTH_OR_AUTO,
  align: /^(?:left|right|center|justify|char)$/i,
  valign: /^(?:top|middle|bottom|baseline)$/i,
  border: LENGTH,
  cellpadding: LENGTH,
  cellspacing: LENGTH,
  hspace: LENGTH,
  vspace: LENGTH,
  bgcolor: COLOR,
};

/** DOMPurify `uponSanitizeAttribute` hook: keep safe layout attributes, drop unsafe values. */
export function keepSafeLayoutAttributes(_node: unknown, event: AttributeHookEvent): void {
  const check = LAYOUT_VALUE_CHECKS[event.attrName];
  if (!check) return;
  // Respect an explicit allow-list (strict mode) and earlier hook decisions.
  if (!event.allowedAttributes?.[event.attrName] || !event.keepAttr) return;
  if (check.test(event.attrValue.trim())) event.forceKeepAttr = true;
  else event.keepAttr = false;
}

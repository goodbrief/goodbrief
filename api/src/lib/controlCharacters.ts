/** Character-class fragments for sanitizers that treat ASCII controls differently. */
const range = (first: number, last: number) =>
  String.fromCharCode(first) + "-" + String.fromCharCode(last);

export const c0Controls = range(0, 31);
export const nonWhitespaceControls = range(0, 8) + range(14, 31);
export const nonTextControls = nonWhitespaceControls + String.fromCharCode(11, 12);

// PostgreSQL text and JSONB reject NUL and unpaired UTF-16 surrogates.
export const databaseText = (s: string) => !s.includes("\0") && !/[\uD800-\uDFFF]/u.test(s);

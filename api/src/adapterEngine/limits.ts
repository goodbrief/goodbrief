export const listingLimits = { records: 5000, text: 8 * 1024 * 1024 } as const;
export const limits = {
  outputChars: 1_048_576, bodyBytes: 131_072, items: 500, value: 4096, markupStarts: 2048, treeNodes: 4096, depth: 32, visits: 100_000,
} as const;

export class PreviewLimit extends Error {}
export class DefinitionError extends Error {
  constructor(readonly pointer: string, reason: string) {
    super(`${pointer || "(root)"}: ${reason}`);
  }
}

export function invalid(pointer: string, reason: string): never {
  throw new DefinitionError(pointer, reason);
}

export function child(pointer: string, key: string | number) {
  // Untrusted property names also occur in diagnostics.
  const short = String(key).slice(0, 48).replace(/[\p{C}]/gu, "?").replace(/~/g, "~0").replace(/\//g, "~1");
  return pointer + "/" + short;
}

export function safeName(name: string) {
  return name !== "__proto__" && name !== "prototype" && name !== "constructor";
}

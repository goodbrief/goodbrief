import { describe, expect, it } from "vitest";
import { writeCsv } from "./csv";

describe("CSV cell serialization", () => {
  it.each(["=1", "+1", "-1", "@label", "\tlabel", "\rlabel", "  =1", "\u0000\u00a0+1",
    "\ufeff-1", "\u200b@label", " \tlabel", "\n\rlabel"])("writes literal spreadsheet text for %j", value => {
    const literal = "'" + value;
    expect(writeCsv([[value]])).toBe(/[\r\n]/.test(value) ? '"' + literal + '"' : literal);
  });

  it("preserves column and row boundaries and scalar values", () => {
    expect(writeCsv([[' =a,"b"\nnext', 'x\ry', "plain text", "a@b"], [null, false, -2, 0]]))
      .toBe('"\' =a,""b""\nnext","x\ry",plain text,a@b\r\n,false,-2,0');
  });
});

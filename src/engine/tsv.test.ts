import { describe, expect, it } from "vitest";
import { parseTsv, writeTsv } from "./tsv";

describe("parseTsv (PLAN-rule-editor-keyboard-ledger KL-C10)", () => {
  it("splits cells on tabs and rows on CRLF, LF or CR, dropping one trailing line break", () => {
    expect(parseTsv("a\tb\r\nc\td\r\n")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
    expect(parseTsv("a\nb\rc")).toEqual([["a"], ["b"], ["c"]]);
    expect(parseTsv("value\r\n")).toEqual([["value"]]);
    expect(parseTsv("value")).toEqual([["value"]]);
    expect(parseTsv("")).toEqual([[""]]);
    // only ONE trailing line break is dropped: a second is an empty row
    expect(parseTsv("a\n\n")).toEqual([["a"], [""]]);
    expect(parseTsv("a\t\tb")).toEqual([["a", "", "b"]]);
  });

  it("reads quoted fields with tabs, line breaks and doubled quotes", () => {
    expect(parseTsv('"a\tb"\tc')).toEqual([["a\tb", "c"]]);
    expect(parseTsv('"x""y"')).toEqual([['x"y']]);
    expect(parseTsv('"l1\r\nl2"\tz\r\n')).toEqual([["l1\r\nl2", "z"]]);
    // a quote not at the start of a field is literal
    expect(parseTsv('ab"c\td')).toEqual([['ab"c', "d"]]);
  });

  it("answers null for an unterminated quote: the clipboard is plain text, not a block", () => {
    expect(parseTsv('"abc')).toBeNull();
    expect(parseTsv('a\t"b\nc')).toBeNull();
  });
});

describe("writeTsv (PLAN-rule-editor-keyboard-ledger KL-C10)", () => {
  it("joins cells with tabs and rows with CRLF, quoting a cell with a tab, line break or quote", () => {
    expect(
      writeTsv([
        ["a", 'b"c'],
        ["x\ty", ".A"],
      ]),
    ).toBe('a\t"b""c"\r\n"x\ty"\t.A');
    expect(writeTsv([["l1\nl2", "r\r"]])).toBe('"l1\nl2"\t"r\r"');
    expect(writeTsv([["only"]])).toBe("only");
  });

  it("round-trips through parseTsv", () => {
    const rows = [
      ["a", 'b"c', ""],
      ["x\ty", "l1\r\nl2", '"'],
    ];
    expect(parseTsv(writeTsv(rows))).toEqual(rows);
  });
});

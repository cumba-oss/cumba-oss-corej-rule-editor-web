import { describe, expect, it } from "vitest";
import { StringStream } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { cdtLanguage, cdtParser, type CdtState } from "./cdtLanguage";

/** Every styled token of `text`, line by line, as `[text, style]`. */
function tokens(text: string): [string, string][] {
  const state: CdtState = cdtParser.startState!(2);
  const out: [string, string][] = [];
  for (const line of text.split(/\r?\n/)) {
    const stream = new StringStream(line, 4, 2);
    if (line === "") {
      cdtParser.blankLine?.(state, 2);
      continue;
    }
    while (!stream.eol()) {
      const style = cdtParser.token(stream, state);
      const piece = line.slice(stream.start, stream.pos);
      if (style) out.push([piece, style]);
      stream.start = stream.pos;
    }
  }
  return out;
}

const SCENARIO = [
  "#!RuleTest",
  "#test CDISC-CG0270 expect=violation domain=AE",
  '#note "row 2 \\"fires\\""',
  "# a plain comment",
  "#expectViolationCount 1",
  'dataset AE label="Adverse Events"',
  "col AESEQ type=Num",
  "col AETERM",
  "---",
  "1 | HEADACHE",
  "2 | .",
  "# a row comment",
  "3 | NAUSEA # not a comment",
  "---",
].join("\n");

describe("cdtLanguage", () => {
  it("highlights the shebang, directives, keys and quoted values of the prelude", () => {
    const t = tokens(SCENARIO);
    expect(t.slice(0, 9)).toEqual([
      ["#!RuleTest", "keyword"],
      ["#test", "keyword"],
      ["expect=", "attributeName"],
      ["domain=", "attributeName"],
      ["#note", "keyword"],
      ['"row 2 \\"fires\\""', "string"],
      ["# a plain comment", "comment"],
      ["#expectViolationCount", "keyword"],
      ["1", "number"],
    ]);
  });

  it("highlights dataset and col headers, fences, sentinels, numbers and row comments", () => {
    const t = tokens(SCENARIO).slice(9);
    expect(t).toEqual([
      ["dataset", "keyword"],
      ["AE", "propertyName"],
      ["label=", "attributeName"],
      ['"Adverse Events"', "string"],
      ["col", "keyword"],
      ["AESEQ", "propertyName"],
      ["type=", "attributeName"],
      ["col", "keyword"],
      ["AETERM", "propertyName"],
      ["---", "keyword"],
      ["1 ", "number"],
      ["2 ", "number"],
      [" .", "atom"],
      ["# a row comment", "comment"],
      ["3 ", "number"],
      ["---", "keyword"],
    ]);
  });

  it("reads a # inside a row as cell text, not a comment", () => {
    const t = tokens(SCENARIO);
    expect(t.some(([text]) => text.includes("# not a comment"))).toBe(false);
  });

  it("reads CRLF line ends like LF", () => {
    expect(tokens(SCENARIO.replace(/\n/g, "\r\n"))).toEqual(tokens(SCENARIO));
  });

  it("accepts a custom fence length and a second block after the closing fence", () => {
    const t = tokens(
      ["#!RuleTest", "dataset AE", "col A", "-----", "._", "-----", "dataset DM", "col B"].join(
        "\n",
      ),
    );
    expect(t).toEqual([
      ["#!RuleTest", "keyword"],
      ["dataset", "keyword"],
      ["AE", "propertyName"],
      ["col", "keyword"],
      ["A", "propertyName"],
      ["-----", "keyword"],
      ["._", "atom"],
      ["-----", "keyword"],
      ["dataset", "keyword"],
      ["DM", "propertyName"],
      ["col", "keyword"],
      ["B", "propertyName"],
    ]);
  });

  it("treats a dataset line between a block's fences as a row, as the parser does", () => {
    const t = tokens(["dataset AE", "col A", "---", "dataset X", "---"].join("\n"));
    expect(t.filter(([, s]) => s === "keyword").map(([x]) => x)).toEqual([
      "dataset",
      "col",
      "---",
      "---",
    ]);
  });

  it("highlights a plain .cdt without a shebang from its first dataset line", () => {
    expect(tokens("dataset AE\ncol A\n---\n.A")).toEqual([
      ["dataset", "keyword"],
      ["AE", "propertyName"],
      ["col", "keyword"],
      ["A", "propertyName"],
      ["---", "keyword"],
      [".A", "atom"],
    ]);
  });

  it("is a CodeMirror language with # line comments", () => {
    const state = EditorState.create({ doc: SCENARIO, extensions: [cdtLanguage] });
    expect(state.languageDataAt<{ line: string }>("commentTokens", 0)[0]).toEqual({ line: "#" });
  });
});

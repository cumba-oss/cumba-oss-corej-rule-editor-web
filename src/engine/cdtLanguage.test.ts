import { describe, expect, it } from "vitest";
import { ensureSyntaxTree, StringStream } from "@codemirror/language";
import { classHighlighter, highlightTree } from "@lezer/highlight";
import { EditorState } from "@codemirror/state";
import { cdtLanguage, cdtParser, type CdtState } from "./cdtLanguage";

/** Every styled token of `text`, line by line, as `[text, style]`. */
function tokens(text: string, split: RegExp = /\r?\n/): [string, string][] {
  const state: CdtState = cdtParser.startState!(2);
  const out: [string, string][] = [];
  for (const line of text.split(split)) {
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

/** The highlighted ranges of `doc` through a real editor state: `[text, class]`. */
function highlighted(doc: string): [string, string][] {
  const state = EditorState.create({ doc, extensions: [cdtLanguage] });
  const tree = ensureSyntaxTree(state, state.doc.length, 5000)!;
  const out: [string, string][] = [];
  highlightTree(tree, classHighlighter, (from, to, cls) =>
    out.push([state.sliceDoc(from, to), cls]),
  );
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

  it("reads CRLF line ends like LF, raw and through the editor", () => {
    // raw: lines that still end in "\r" (a split on "\n" alone) style exactly like LF lines
    const raw = tokens(SCENARIO.replace(/\n/g, "\r\n"), /\n/).map(([t, st]) => [t.trimEnd(), st]);
    expect(raw).toEqual(tokens(SCENARIO).map(([t, st]) => [t.trimEnd(), st]));
    // through CodeMirror: a CRLF document highlights token for token like the LF one
    expect(highlighted(SCENARIO.replace(/\n/g, "\r\n"))).toEqual(highlighted(SCENARIO));
    expect(highlighted(SCENARIO).length).toBeGreaterThan(20);
  });

  it("reads an indented row comment as a comment, as the loader trims first", () => {
    const t = tokens(["dataset AE", "col A", "---", "   # indented", "x", "---"].join("\n"));
    expect(t).toContainEqual(["   # indented", "comment"]);
  });

  it("closes the rows only on the opener's exact fence; another dash line is a row", () => {
    const t = tokens(["dataset AE", "col A", "-----", "---", "------", "-----", "#c"].join("\n"));
    expect(t.filter(([, st]) => st === "keyword").map(([x]) => x)).toEqual([
      "dataset",
      "col",
      "-----",
      "-----",
    ]);
    // outside the block again after the closer
    expect(t.at(-1)).toEqual(["#c", "comment"]);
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

  it("declares no comment token, so the comment toggle cannot strip a directive's #", () => {
    const state = EditorState.create({ doc: SCENARIO, extensions: [cdtLanguage] });
    expect(state.languageDataAt("commentTokens", 0)).toEqual([]);
    expect(state.languageDataAt("commentTokens", SCENARIO.indexOf("#test"))).toEqual([]);
  });
});

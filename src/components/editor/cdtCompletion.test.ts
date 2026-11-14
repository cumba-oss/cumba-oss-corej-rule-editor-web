import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { FAKE_DIRECTIVES } from "../../test/fakeEngine";
import { cdtCompletionSource, inPrelude } from "./cdtCompletion";
import { directiveTooltipAt } from "./cdtTooltips";

const SCENARIO = [
  "#!RuleTest",
  "#test CDISC-CG0270 expect=violation domain=AE",
  "# a comment",
  "#ru",
  "dataset AE",
  "col AETERM",
  "---",
  "#ru",
].join("\n");

function complete(doc: string, pos: number, explicit = true): CompletionResult | null {
  const state = EditorState.create({ doc });
  const result = cdtCompletionSource(() => FAKE_DIRECTIVES)(
    new CompletionContext(state, pos, explicit),
  );
  return result instanceof Promise ? null : result;
}

/** The offset just after the `n`th (1-based) line's text. */
function endOfLine(doc: string, n: number): number {
  return EditorState.create({ doc }).doc.line(n).to;
}

describe("cdtCompletion", () => {
  it("completes the directives at the start of a prelude line, from the line's #", () => {
    const r = complete(SCENARIO, endOfLine(SCENARIO, 4));
    expect(r).not.toBeNull();
    expect(r!.from).toBe(SCENARIO.indexOf("#ru"));
    expect(r!.options.map((o) => o.label)).toEqual(["#test", "#runLevel", "#dictionaries"]);
    const runLevel = r!.options.find((o) => o.label === "#runLevel")!;
    expect(runLevel.detail).toBe("#runLevel <LEVEL>");
    expect(runLevel.apply).toBe("#runLevel ");
    expect(typeof runLevel.info).toBe("function");
    expect(r!.options.find((o) => o.label === "#dictionaries")!.info).toBeUndefined();
  });

  it("offers only the shebang on the first line", () => {
    const r = complete("#", 1);
    expect(r!.options.map((o) => o.label)).toEqual(["#!RuleTest"]);
    expect(r!.options[0].apply).toBe("#!RuleTest");
    expect(complete("\n\n  #!", 6)!.options.map((o) => o.label)).toEqual(["#!RuleTest"]);
  });

  it("offers nothing after the prelude, mid-line, on a comment or without a catalogue", () => {
    expect(complete(SCENARIO, SCENARIO.length), "a row after the prelude").toBeNull();
    expect(complete(SCENARIO, endOfLine(SCENARIO, 2)), "after the keyword").toBeNull();
    expect(complete(SCENARIO, endOfLine(SCENARIO, 3)), "a # comment").toBeNull();
    const state = EditorState.create({ doc: "#!RuleTest\n#" });
    expect(cdtCompletionSource(() => [])(new CompletionContext(state, 12, true))).toBeNull();
  });

  it("knows where the prelude ends", () => {
    const doc = EditorState.create({ doc: SCENARIO }).doc;
    expect(inPrelude(doc, 4)).toBe(true);
    expect(inPrelude(doc, 5)).toBe(true);
    expect(inPrelude(doc, 6)).toBe(false);
  });
});

describe("cdtTooltips", () => {
  const doc = EditorState.create({ doc: SCENARIO.replace("#ru\n", "#runLevel Info\n") }).doc;

  it("shows the syntax, the summary and the constraints of a directive under the pointer", () => {
    const at = doc.toString().indexOf("#runLevel") + 3;
    const t = directiveTooltipAt(doc, at, FAKE_DIRECTIVES);
    expect(t).not.toBeNull();
    expect(t!.from).toBe(doc.toString().indexOf("#runLevel"));
    expect(t!.to).toBe(t!.from + "#runLevel".length);
    expect(t!.content).toEqual({
      title: "#runLevel <LEVEL>",
      summary: "The run's severity threshold.",
      lines: ["`Reject`, `Error`, `Warning` or `Info`."],
      markdown: true,
    });
    expect(directiveTooltipAt(doc, 2, FAKE_DIRECTIVES)!.content.title).toBe("#!RuleTest");
  });

  it("shows nothing off the keyword, outside the prelude, or without help text", () => {
    const text = doc.toString();
    expect(directiveTooltipAt(doc, text.indexOf("Info") + 1, FAKE_DIRECTIVES)).toBeNull();
    expect(directiveTooltipAt(doc, text.lastIndexOf("#ru") + 1, FAKE_DIRECTIVES)).toBeNull();
    expect(directiveTooltipAt(doc, text.indexOf("# a comment") + 3, FAKE_DIRECTIVES)).toBeNull();
    const bare = EditorState.create({ doc: "#!RuleTest\n#dictionaries dummy" }).doc;
    expect(directiveTooltipAt(bare, 14, FAKE_DIRECTIVES), "listed by name only").toBeNull();
    expect(directiveTooltipAt(doc, text.indexOf("#test") + 1, []), "no catalogue").toBeNull();
  });
});

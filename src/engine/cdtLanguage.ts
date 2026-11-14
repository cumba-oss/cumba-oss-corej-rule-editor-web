import { StreamLanguage, type StreamParser } from "@codemirror/language";

/**
 * The `.cdt` scenario language of the Text view (PLAN-feature-rule-editor-extras RX1): a
 * line-oriented `StreamLanguage` over the same block state machine as `blockHasComments` — the
 * `#!RuleTest` shebang, the directive prelude, then `dataset` / `col` header lines, a `---` fence,
 * pipe-delimited rows and a closing fence. Only the tags the shared brand theme already styles are
 * emitted (call C7): keyword, atom, string, number, attributeName, propertyName, comment.
 *
 * - The prelude: `#!RuleTest` and each `#directive` are keywords, `key=` an attributeName, a quoted
 *   value a string, a numeric value a number; `# text` (a hash and a space) or a lone `#` is a
 *   comment, as the parser reads it.
 * - A header: `dataset` / `col` keywords, the name a propertyName, `key=` / quoted values as above.
 * - A row: a missing sentinel (`.`, `._`, `.A`…`.Z`) is an atom, a numeric cell a number. A row
 *   line that starts with `#` once trimmed is a comment (the loader trims first); a `#` inside a
 *   row is cell text. Only the opener's exact fence closes the rows; another dash line is a row.
 * - No `commentTokens`: the comment toggle would strip a directive's `#`.
 */

type Region = "start" | "prelude" | "body";
type LineKind = "shebang" | "directive" | "comment" | "dataset" | "col" | "fence" | "row" | "text";

export interface CdtState {
  region: Region;
  /** 0 in a block's header, 1 between its fences (the rows), 2 outside any block. */
  fences: number;
  line: LineKind;
  /** The positional tokens read so far on a header line (the first after the keyword is the name). */
  positional: number;
  /** The next token is the value of a `key=` just read. */
  value: boolean;
  /** The fence that opened the current block's rows: only the same fence closes them. */
  opener: string;
}

const FENCE = /^-{3,}$/;
const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;
const MISSING = /^\.(?:_|[A-Z])?$/;

/** Classify a line at its start, moving the block state machine. */
function classify(line: string, state: CdtState): LineKind {
  const t = line.trim();
  if (state.region === "start") {
    if (t === "") return "text";
    if (t === "#!RuleTest") {
      state.region = "prelude";
      return "shebang";
    }
    state.region = "body";
  }
  if (state.region === "prelude") {
    if (t === "") return "text";
    if (t.startsWith("#")) {
      const after = t.slice(1);
      return after === "" || /^\s/.test(after) ? "comment" : "directive";
    }
    state.region = "body";
  }
  if (state.fences === 1) {
    // the loader closes the rows only on the opener's exact fence; another dash line is data
    if (t === state.opener) {
      state.fences = 2;
      return "fence";
    }
    // the loader trims a row line before it looks for `#`, so an indented comment is one too
    if (t.startsWith("#")) return "comment";
    return t === "" ? "text" : "row";
  }
  if (t.startsWith("#")) return "comment";
  if (/^dataset(?:\s|$)/.test(t)) {
    state.fences = 0;
    return "dataset";
  }
  if (state.fences === 0) {
    if (/^col(?:\s|$)/.test(t)) return "col";
    if (FENCE.test(t)) {
      state.fences = 1;
      state.opener = t;
      return "fence";
    }
  }
  return "text";
}

/** One token of a directive or header line (after the leading keyword). */
function argumentToken(stream: Parameters<StreamParser<CdtState>["token"]>[0], state: CdtState) {
  if (stream.eatSpace()) return null;
  if (stream.peek() === '"') {
    stream.next();
    let escaped = false;
    let ch: string | void;
    while ((ch = stream.next()) !== undefined) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') break;
    }
    state.value = false;
    return "string";
  }
  if (!state.value && stream.match(/^[^\s="]+=/)) {
    state.value = true;
    return "attributeName";
  }
  const word = stream.match(/^[^\s"]+/);
  const text = Array.isArray(word) ? word[0] : "";
  if (!text) {
    stream.next();
    return null;
  }
  const wasValue = state.value;
  state.value = false;
  if (NUMBER.test(text)) return "number";
  if (!wasValue && (state.line === "dataset" || state.line === "col") && state.positional++ === 0)
    return "propertyName";
  return null;
}

/** One cell (or pipe) of a row. */
function rowToken(stream: Parameters<StreamParser<CdtState>["token"]>[0]) {
  if (stream.eat("|")) return null;
  const cell = stream.match(/^[^|]+/);
  const text = Array.isArray(cell) ? cell[0].trim() : "";
  if (MISSING.test(text)) return "atom";
  if (NUMBER.test(text)) return "number";
  return null;
}

export const cdtParser: StreamParser<CdtState> = {
  name: "cdt",
  startState: () => ({
    region: "start",
    fences: 2,
    line: "text",
    positional: 0,
    value: false,
    opener: "",
  }),
  copyState: (s) => ({ ...s }),
  token(stream, state) {
    if (stream.sol()) {
      state.line = classify(stream.string, state);
      state.positional = 0;
      state.value = false;
      if (state.line === "directive" || state.line === "dataset" || state.line === "col") {
        stream.eatSpace();
        stream.match(/^\S+/);
        return "keyword";
      }
    }
    switch (state.line) {
      case "comment":
        stream.skipToEnd();
        return "comment";
      case "shebang":
      case "fence":
        stream.skipToEnd();
        return "keyword";
      case "directive":
      case "dataset":
      case "col":
        return argumentToken(stream, state);
      case "row":
        return rowToken(stream);
      default:
        stream.skipToEnd();
        return null;
    }
  },
  // no commentTokens: a line comment is "# " and a directive is "#name", so the generic toggle
  // (Ctrl+/) would strip the "#" of a directive and break the prelude (RV-O12-M-B L3)
};

/** The `.cdt` language support for CodeMirror. */
export const cdtLanguage = StreamLanguage.define(cdtParser);

import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
} from "@codemirror/autocomplete";
import type { Extension, Text } from "@codemirror/state";
import type { DirectiveInfoT } from "../../api/types";
import { renderSummary } from "./functionDocs";

const SHEBANG = "#!RuleTest";

/**
 * Whether line `lineNo` (1-based) of `doc` is in a scenario's directive prelude: every non-blank
 * line before it starts with `#` (the shebang, a directive or a comment). The prelude ends at the
 * first line that does not, as the parser reads it.
 */
export function inPrelude(doc: Text, lineNo: number): boolean {
  for (let n = 1; n < lineNo; n++) {
    const t = doc.line(n).text.trim();
    if (t !== "" && !t.startsWith("#")) return false;
  }
  return true;
}

/** Whether no non-blank line precedes line `lineNo`: only the shebang belongs there. */
function firstLine(doc: Text, lineNo: number): boolean {
  for (let n = 1; n < lineNo; n++) if (doc.line(n).text.trim() !== "") return false;
  return true;
}

/** One directive as a completion option: its syntax as the detail, its summary as the info. */
function option(d: DirectiveInfoT): Completion {
  const summary = d.summary;
  return {
    label: d.name ?? "",
    type: "keyword",
    detail: d.syntax ?? undefined,
    info: summary ? () => renderSummary(summary) : undefined,
    apply: d.name === SHEBANG ? SHEBANG : `${d.name} `,
  };
}

/**
 * The `.cdt` completion of PLAN-feature-rule-editor-extras RX1: `#…` typed at the start of a
 * prelude line completes the directives of the engine's catalogue (`GET
 * /api/engine/cdt-directives`), the shebang only on the first line. Anywhere else — a header, a
 * row, a `# comment` — nothing. Without a catalogue (the endpoint failed) there are no options.
 */
export function cdtCompletionSource(getDirectives: () => DirectiveInfoT[]): CompletionSource {
  return (cm: CompletionContext): CompletionResult | null => {
    const line = cm.state.doc.lineAt(cm.pos);
    const before = line.text.slice(0, cm.pos - line.from);
    const m = /^(\s*)(#[\w!-]*)$/.exec(before);
    if (!m || !inPrelude(cm.state.doc, line.number)) return null;
    const first = firstLine(cm.state.doc, line.number);
    const options = getDirectives()
      .filter((d) => !!d.name && (d.name === SHEBANG) === first)
      .map(option);
    if (!options.length) return null;
    return { from: line.from + m[1].length, options, validFor: /^#[\w!-]*$/ };
  };
}

/**
 * The completion extension of the `.cdt` Text view, reading the catalogue lazily. Like the rule
 * editor's, it opens only on request (Ctrl+Space; owner 2026-10-08: never while typing).
 */
export function cdtCompletion(getDirectives: () => DirectiveInfoT[]): Extension {
  return autocompletion({
    override: [cdtCompletionSource(getDirectives)],
    activateOnTyping: false,
  });
}

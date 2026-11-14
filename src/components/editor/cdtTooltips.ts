import { hoverTooltip, type Tooltip } from "@codemirror/view";
import type { Extension, Text } from "@codemirror/state";
import type { DirectiveInfoT } from "../../api/types";
import { inPrelude } from "./cdtCompletion";
import { renderTooltip, type TooltipContent } from "./ruleTooltips";

/** A directive tooltip: the token range and what it shows. */
export interface DirectiveTooltip {
  from: number;
  to: number;
  content: TooltipContent;
}

/**
 * The directive under `pos`: the `#name` token that opens a prelude line (the shebang included),
 * with the catalogue's syntax as the title, its summary, and its Constraints section (inline
 * markdown, as the guide writes it). `null` off a directive, on a directive the catalogue does not
 * know, or on one it lists without help text (no page on the branch).
 */
export function directiveTooltipAt(
  doc: Text,
  pos: number,
  directives: DirectiveInfoT[],
): DirectiveTooltip | null {
  const line = doc.lineAt(pos);
  const m = /^(\s*)(#[^\s]+)/.exec(line.text);
  if (!m || m[2].length === 1) return null;
  const from = line.from + m[1].length;
  const to = from + m[2].length;
  if (pos < from || pos > to || !inPrelude(doc, line.number)) return null;
  const d = directives.find((x) => x.name === m[2]);
  if (!d || (!d.syntax && !d.summary)) return null;
  const constraints = d.sections?.Constraints;
  return {
    from,
    to,
    content: {
      title: d.syntax ?? d.name ?? m[2],
      summary: d.summary ?? undefined,
      lines: constraints ? constraints.split("\n").filter((l) => l.trim() !== "") : [],
      markdown: true,
    },
  };
}

/** The hover-tooltip extension of the `.cdt` Text view, reading the catalogue lazily. */
export function cdtTooltips(getDirectives: () => DirectiveInfoT[]): Extension {
  return hoverTooltip(
    (view, pos): Tooltip | null => {
      const t = directiveTooltipAt(view.state.doc, pos, getDirectives());
      if (!t) return null;
      return {
        pos: t.from,
        end: t.to,
        above: true,
        create: () => ({ dom: renderTooltip(t.content) }),
      };
    },
    { hoverTime: 300 },
  );
}

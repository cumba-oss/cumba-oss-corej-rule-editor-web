import { isMap, isSeq, parseDocument } from "yaml";

/** The TIG legs a TIG package's standard token carries (`TIG-SDTM`), as the authoring API knows them. */
const TIG_LEGS = new Set(["SDTM", "SEND", "CDASH", "ADAM"]);

/**
 * The leg of a TIG leg package's standard (`TIG-SEND` ⇒ `SEND`), else `null` — the client's copy
 * of `TigLegPackages.legOf` (upper-case here: it is written into `Substandard`, as the server's
 * template prefill writes it).
 */
export function tigLegOf(standard: string): string | null {
  const s = standard.trim().toUpperCase();
  if (!s.startsWith("TIG-")) return null;
  const leg = s.slice(4);
  return TIG_LEGS.has(leg) ? leg : null;
}

/** A package version in the dash form `package-standards.json` keys and expands (`3.1.2` ⇒ `3-1-2`). */
export function dashVersion(version: string): string {
  return version.toLowerCase().replace(/[. ]/g, "-");
}

/** What adding a package's `Standards` entry to a rule's check text came to. */
export type AddEntryOutcome =
  { kind: "added"; text: string } | { kind: "present" } | { kind: "unsupported"; reason: string };

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

/**
 * Whether a binding `(Name, Substandard, Version)` names the package `(standard, version)`, as the
 * corpus packaging derives a rule's packages (`TigLegPackages.packageStandard`).
 */
function names(
  name: string | null,
  substandard: string | null,
  ver: string | null,
  standard: string,
  version: string,
): boolean {
  if (ver !== version || name === null) return false;
  const leg = tigLegOf(standard);
  if (name.trim().toUpperCase() === "TIG") {
    return leg !== null && (substandard ?? "").trim().toUpperCase() === leg;
  }
  return leg === null && name === standard;
}

/**
 * Adds the `Standards` entry naming the package `(standard, version)` to a rule's check text —
 * the "add existing rules" step of the New package wizard (PLAN-feature-rule-editor-packaging
 * 5.4). The entry is appended, as text, to the first organisation's `Standards` list, in that
 * list's own indentation, so nothing else of the file changes: `Name` and `Version` quoted, and
 * for a TIG leg package `Name: "TIG"` with the leg in `Substandard` (the server's template prefill
 * writes the same). A rule that already names the package is `present`; a rule whose `Standards`
 * has no block list to append to is `unsupported`, with the reason — the author adds it by hand.
 */
export function addStandardsEntry(
  text: string,
  standard: string,
  version: string,
): AddEntryOutcome {
  // failsafe: every scalar a string, so an unquoted `Version: 1.0` stays "1.0"
  const doc = parseDocument(text, { schema: "failsafe" });
  if (doc.errors.length > 0) {
    return { kind: "unsupported", reason: "its YAML does not parse" };
  }
  const top = doc.get("Standards", true);
  if (!isSeq(top) || top.items.length === 0) {
    return { kind: "unsupported", reason: "it has no Standards list" };
  }
  for (const org of top.items) {
    if (!isMap(org)) continue;
    const inner = org.get("Standards", true);
    if (!isSeq(inner)) continue;
    for (const item of inner.items) {
      if (!isMap(item)) continue;
      if (
        names(
          str(item.get("Name")),
          str(item.get("Substandard")),
          str(item.get("Version")),
          standard,
          version,
        )
      ) {
        return { kind: "present" };
      }
    }
  }
  const first = top.items[0];
  const inner = isMap(first) ? first.get("Standards", true) : null;
  if (!isSeq(inner) || inner.flow || inner.items.length === 0 || !inner.range) {
    return {
      kind: "unsupported",
      reason: "its first organisation has no block Standards list to add to",
    };
  }
  const column = (offset: number) => offset - (text.lastIndexOf("\n", offset - 1) + 1);
  const firstItem = inner.items[0] as { range?: [number, number, number] | null };
  const lastItem = inner.items[inner.items.length - 1] as {
    range?: [number, number, number] | null;
  };
  if (!firstItem.range || !lastItem.range) {
    return { kind: "unsupported", reason: "its Standards list has no position" };
  }
  const dashCol = column(inner.range[0]);
  const keyCol = column(firstItem.range[0]);
  const dash = " ".repeat(dashCol);
  const key = " ".repeat(keyCol);
  // the gap after the dash puts `Name` in the key column of the list's own items (`-   Name`)
  const gap = " ".repeat(Math.max(1, keyCol - dashCol - 1));
  // JSON's string form is a valid YAML double-quoted scalar: a `"` or `\` in a name stays one
  const q = (s: string) => JSON.stringify(s);
  const leg = tigLegOf(standard);
  const lines = [
    `${dash}-${gap}Name: ${q(leg ? "TIG" : standard)}`,
    `${key}Version: ${q(version)}`,
    ...(leg ? [`${key}Substandard: ${q(leg)}`] : []),
  ];
  // the buffer's own line ending: a CRLF file stays CRLF
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const at = lastItem.range[1];
  const before = text.slice(0, at);
  const lead = before.endsWith("\n") || before === "" ? "" : eol;
  return { kind: "added", text: `${before}${lead}${lines.join(eol)}${eol}${text.slice(at)}` };
}

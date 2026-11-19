import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  ActionIcon,
  Autocomplete,
  Box,
  Button,
  Group,
  Loader,
  Modal,
  NumberInput,
  ScrollArea,
  SegmentedControl,
  Select,
  Stack,
  Table,
  Tabs,
  Text,
  TextInput,
  Tooltip,
  VisuallyHidden,
} from "@mantine/core";
import { cdtParse, cdtSplice } from "../api/editor";
import type { AnalysisT, ColumnT, DatasetT, DirectiveInfoT, ParsedT } from "../api/types";
import {
  blockHasComments,
  columnFor,
  readExpectations,
  writeExpectations,
  type Expectations,
} from "../engine/cdt";
import { parseTsv, writeTsv } from "../engine/tsv";
import type { Tab } from "../state/tabs";
import { CodeEditor } from "./CodeEditor";

interface Props {
  tab: Tab;
  onChange: (content: string) => void;
  onSave: () => void;
  /** The rule's analysis, for the scope variables an added column may take. */
  analysis: AnalysisT | null;
  /** The `.cdt` directive catalogue for the Text view's completion and tooltips (none: no help). */
  directives?: DirectiveInfoT[];
}

/** A missing sentinel in the parser's field encoding: `.`, `._`, `.A`…`.Z` (unescaped). */
export function isMissing(cell: string): boolean {
  return /^\.(?:_|[A-Z])?$/.test(cell);
}

/**
 * A scenario tab (PLAN-rule-editor §5.6): two views of one document, the text being the truth.
 * The Grid view is one sub-tab per dataset block (`POST /api/cdt/parse`); every grid edit is a
 * `POST /api/cdt/splice` of the text the grid was parsed from — a `CDT_UNREPRESENTABLE` (or a
 * `CDT_HEADER_READ_ONLY`: label / attrs / fence differ — read-only) answer is shown and nothing
 * changes. The expectations header edits the `#test … expect=`,
 * `#expectViolationCount` and `#expectViolationAt` lines in place.
 *
 * Splices are serialized (review 2): while one is in flight, or while the grid shows a parse of
 * older text, the grid and the header are read-only; an answer is applied only when the text is
 * still the one it was computed from. The previous parse stays mounted (dimmed) while the new text
 * is parsed, so focus and the active block survive an edit. The first splice of a block that
 * carries comment lines asks first — a splice drops them (`CdtDocument`, §12).
 */
export function ScenarioEditor({ tab, onChange, onSave, analysis, directives }: Props) {
  const [view, setView] = useState<"text" | "grid">("text");
  const [parsed, setParsed] = useState<{ forContent: string; value: ParsedT } | null>(null);
  const [spliceError, setSpliceError] = useState<string | null>(null);
  const [splicing, setSplicing] = useState(false);
  const [askComments, setAskComments] = useState<{
    name: string;
    resolve: (ok: boolean) => void;
  } | null>(null);
  const content = tab.content;
  const contentRef = useRef(content);
  useEffect(() => {
    contentRef.current = content;
  }, [content]);
  const splicingRef = useRef(false);
  /**
   * The last grid splice, for the grid's one-step undo / redo (RV-P22 M1): the text before and
   * after it; `undone` once Ctrl/Meta+Z wrote `before` back. The Text view's CodeMirror is
   * unmounted in the Grid view, so this is the grid's only way back short of discarding.
   */
  const lastSplice = useRef<{ before: string; after: string; undone: boolean } | null>(null);
  /** Blocks (by index) whose comment loss the user accepted, in this tab. */
  const commentsAccepted = useRef(new Set<number>());
  const fresh = parsed !== null && parsed.forContent === content;

  useEffect(() => {
    if (view !== "grid") return undefined;
    let cancelled = false;
    void cdtParse(content).then((r) => {
      if (cancelled) return;
      setParsed({
        forContent: content,
        value: r.problem ? { datasets: [], directives: [], error: r.problem.detail } : r.data,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [view, content]);

  function confirmComments(name: string, index: number): Promise<boolean> {
    if (commentsAccepted.current.has(index) || !blockHasComments(contentRef.current, index)) {
      return Promise.resolve(true);
    }
    return new Promise((resolve) =>
      setAskComments({
        name,
        resolve: (ok) => {
          setAskComments(null);
          if (ok) commentsAccepted.current.add(index);
          resolve(ok);
        },
      }),
    );
  }

  /**
   * Splice `dataset` into `base` — the text the grid was parsed from — as the block at `index`
   * of that parse (a scenario may hold two blocks of one name).
   */
  async function splice(dataset: DatasetT, base: string, index: number): Promise<void> {
    if (splicingRef.current) return;
    splicingRef.current = true;
    setSplicing(true);
    try {
      if (!(await confirmComments(dataset.name ?? "", index))) return;
      if (contentRef.current !== base) {
        setSpliceError("the text changed before the grid edit was sent — redo it on the new grid");
        return;
      }
      const r = await cdtSplice(base, dataset, index);
      if (r.problem) {
        setSpliceError(`${r.problem.detail} (${r.problem.code})`);
        return;
      }
      if (contentRef.current !== base) {
        setSpliceError(
          "the text changed while the grid edit was written — redo it on the new grid",
        );
        return;
      }
      setSpliceError(null);
      const next = r.data.content;
      if (next !== undefined && next !== base) {
        lastSplice.current = { before: base, after: next, undone: false };
        contentRef.current = next;
        onChange(next);
      }
    } finally {
      splicingRef.current = false;
      setSplicing(false);
    }
  }

  /**
   * Undo (or redo) the last grid splice — one step, and only while the text is still the one that
   * step left (RV-P22 M1): a write from elsewhere since is not silently reverted. Never while a
   * splice is in flight (C6; the grid also refuses while its parse is stale).
   */
  function undoGridSplice(redo: boolean): void {
    const u = lastSplice.current;
    if (splicingRef.current || u === null || u.undone !== redo) return;
    const [from, to] = redo ? [u.before, u.after] : [u.after, u.before];
    if (contentRef.current !== from) {
      setSpliceError(
        `nothing to ${redo ? "redo" : "undo"} — the text changed after the last grid edit`,
      );
      return;
    }
    u.undone = !redo;
    setSpliceError(null);
    contentRef.current = to;
    onChange(to);
  }

  return (
    <Box style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <ExpectationsForm content={content} onChange={onChange} disabled={splicing} />
      <Group px="xs" py={2} gap="xs">
        <SegmentedControl
          size="xs"
          value={view}
          onChange={(v) => setView(v as "text" | "grid")}
          disabled={splicing}
          data={[
            { label: "Text", value: "text" },
            { label: "Grid", value: "grid" },
          ]}
        />
        {view === "grid" && (splicing || (parsed !== null && !fresh)) && (
          <Text size="xs" c="dimmed" role="status">
            {splicing ? "Writing the grid edit…" : "Re-reading the text…"}
          </Text>
        )}
        {spliceError && (
          <Text size="xs" c="red" role="alert">
            Not written: {spliceError}
          </Text>
        )}
      </Group>
      {view === "text" ? (
        <CodeEditor
          key={tab.path}
          label={tab.title}
          value={content}
          onChange={onChange}
          onSave={onSave}
          language="cdt"
          directives={directives}
        />
      ) : (
        <GridView
          parsed={parsed?.value ?? null}
          blocked={splicing || !fresh}
          analysis={analysis}
          onSplice={(d, i) => (parsed ? splice(d, parsed.forContent, i) : Promise.resolve())}
          onRefused={setSpliceError}
          onUndo={undoGridSplice}
        />
      )}
      <Modal
        opened={askComments !== null}
        onClose={() => askComments?.resolve(false)}
        title={`Rewrite dataset ${askComments?.name ?? ""}?`}
        size="md"
      >
        <Stack gap="sm">
          <Text size="sm">
            The block <code>{askComments?.name}</code> carries comment lines. A grid edit rewrites
            the whole block and drops them — the text view keeps them if you edit there instead.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => askComments?.resolve(false)}>
              Cancel
            </Button>
            <Button onClick={() => askComments?.resolve(true)}>Rewrite without the comments</Button>
          </Group>
        </Stack>
      </Modal>
    </Box>
  );
}

// ---- the expectations header ------------------------------------------------------------------

/** The `expect=` tokens `RuleTestCdt` accepts (`RuleTestScenario.Verdict.token()`). */
const EXPECT_VALUES = ["violation", "noViolation", "skipped", "executionError"];

function ExpectationsForm({
  content,
  onChange,
  disabled,
}: {
  content: string;
  onChange: (c: string) => void;
  /** A grid splice is in flight: the header waits (its edit would race the splice). */
  disabled: boolean;
}) {
  const e = readExpectations(content);
  const write = (next: Partial<Expectations>) =>
    onChange(writeExpectations(content, { ...e, ...next }));
  // A new #expectViolationAt line is written only once it has text (review 10): a bare directive
  // line is a half-filled expectation the buffer would carry into a save.
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  const editDraft = (v: string | null) => {
    draftRef.current = v;
    setDraft(v);
  };
  const commitDraft = () => {
    const v = draftRef.current?.trim() ?? "";
    editDraft(null);
    if (v) write({ expectViolationAt: [...e.expectViolationAt, v] });
  };
  return (
    <Group
      px="xs"
      py={4}
      gap="xs"
      align="flex-end"
      wrap="wrap"
      aria-label="expectations"
      style={disabled ? { pointerEvents: "none", opacity: 0.6 } : undefined}
      aria-disabled={disabled || undefined}
    >
      <Text size="xs" c="dimmed" style={{ fontFamily: "var(--mantine-font-family-monospace)" }}>
        #test {e.ruleId ?? "?"}
      </Text>
      <Select
        size="xs"
        label="expect"
        aria-label="expect"
        data={
          EXPECT_VALUES.includes(e.expect ?? "") || !e.expect
            ? EXPECT_VALUES
            : [e.expect, ...EXPECT_VALUES]
        }
        value={e.expect}
        onChange={(v) => write({ expect: v })}
        clearable
        disabled={disabled}
        w={140}
      />
      <TextInput
        size="xs"
        label="domain"
        aria-label="domain"
        value={e.domain ?? ""}
        onChange={(ev) => write({ domain: ev.currentTarget.value || null })}
        readOnly={disabled}
        w={100}
      />
      <NumberInput
        size="xs"
        label="#expectViolationCount"
        aria-label="expectViolationCount"
        value={e.expectViolationCount ?? ""}
        min={0}
        allowDecimal={false}
        onChange={(v) => write({ expectViolationCount: v === "" ? null : Number(v) })}
        readOnly={disabled}
        w={160}
      />
      <Stack gap={2}>
        {e.expectViolationAt.map((at, i) => (
          <Group key={i} gap={2} wrap="nowrap">
            <TextInput
              size="xs"
              aria-label={`expectViolationAt ${i + 1}`}
              value={at}
              style={{ fontFamily: "var(--mantine-font-family-monospace)" }}
              onChange={(ev) => {
                const ats = [...e.expectViolationAt];
                ats[i] = ev.currentTarget.value;
                write({ expectViolationAt: ats });
              }}
              readOnly={disabled}
              w={320}
            />
            <ActionIcon
              size="xs"
              variant="subtle"
              aria-label={`remove expectViolationAt ${i + 1}`}
              onClick={() =>
                write({ expectViolationAt: e.expectViolationAt.filter((_, j) => j !== i) })
              }
            >
              ×
            </ActionIcon>
          </Group>
        ))}
        {draft !== null && (
          <TextInput
            size="xs"
            aria-label={`expectViolationAt ${e.expectViolationAt.length + 1}`}
            placeholder="COLUMN=value … (Enter adds the line)"
            value={draft}
            autoFocus
            style={{ fontFamily: "var(--mantine-font-family-monospace)" }}
            onChange={(ev) => editDraft(ev.currentTarget.value)}
            onBlur={commitDraft}
            onKeyDown={(ev) => {
              // an IME's Enter / Escape confirm or cancel a candidate, not the line (KL-C5)
              if (isComposing(ev)) return;
              if (ev.key === "Enter") commitDraft();
              if (ev.key === "Escape") editDraft(null);
            }}
            w={320}
          />
        )}
        <Button
          size="compact-xs"
          variant="subtle"
          disabled={disabled || draft !== null}
          onClick={() => editDraft("")}
        >
          + #expectViolationAt
        </Button>
      </Stack>
    </Group>
  );
}

// ---- the grid ---------------------------------------------------------------------------------

function GridView({
  parsed,
  blocked,
  analysis,
  onSplice,
  onRefused,
  onUndo,
}: {
  parsed: ParsedT | null;
  /** A splice is in flight or the parse is of older text: shown, dimmed, read-only. */
  blocked: boolean;
  analysis: AnalysisT | null;
  onSplice: (d: DatasetT, index: number) => Promise<void>;
  /** A grid refusal for the `Not written:` line; `null` clears it (KL-C11). */
  onRefused: (message: string | null) => void;
  /** Ctrl/Meta+Z (redo: Ctrl/Meta+Y, Shift+Ctrl/Meta+Z) in navigation mode (RV-P22 M1). */
  onUndo: (redo: boolean) => void;
}) {
  // sub-tabs by POSITION: a scenario may hold two blocks of one name
  const [active, setActive] = useState<string | null>(null);
  if (!parsed) {
    return (
      <Group p="md">
        <Loader size="xs" />
      </Group>
    );
  }
  if (parsed.error) {
    return (
      <Text p="md" size="sm" c="red" role="alert">
        The text does not parse as a .cdt: {parsed.error} — fix it in the Text view.
      </Text>
    );
  }
  const datasets = parsed.datasets ?? [];
  if (datasets.length === 0) {
    return (
      <Text p="md" size="sm" c="dimmed">
        No dataset block yet — add one in the Text view (`dataset NAME`, `col …`, a `---` fence).
      </Text>
    );
  }
  const value = active !== null && Number(active) < datasets.length ? active : "0";
  return (
    <Tabs
      value={value}
      onChange={setActive}
      aria-busy={blocked || undefined}
      style={{
        flex: 1,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        ...(blocked ? { opacity: 0.6 } : {}),
      }}
    >
      <Tabs.List>
        {datasets.map((d, i) => (
          <Tabs.Tab key={i} value={String(i)}>
            {d.name}
          </Tabs.Tab>
        ))}
      </Tabs.List>
      {datasets.map((d, i) => (
        <Tabs.Panel key={i} value={String(i)} style={{ flex: 1, minHeight: 0 }}>
          <ScrollArea h="100%" type="auto">
            <DatasetGrid
              dataset={d}
              blocked={blocked}
              analysis={analysis}
              onSplice={(next) => onSplice(next, i)}
              onRefused={onRefused}
              onUndo={onUndo}
            />
          </ScrollArea>
        </Tabs.Panel>
      ))}
    </Tabs>
  );
}

/** A grid position: `col` 0 is the row-header (remove) cell, 1… the data columns (C8). */
interface GridPos {
  row: number;
  col: number;
}

/** An edit in progress: the cell and the text typed so far. */
interface GridEdit extends GridPos {
  text: string;
}

/**
 * A printable key starts an edit that replaces the cell (C5): one character, no Ctrl / Alt / Meta
 * shortcut — but AltGr (reported as Ctrl+Alt on Windows) types characters too (`@`, `€`, `{`).
 */
function isPrintable(e: React.KeyboardEvent): boolean {
  if (e.key.length !== 1 || e.metaKey) return false;
  return !(e.ctrlKey || e.altKey) || e.getModifierState("AltGraph");
}

/**
 * The Latin letter of a Ctrl / Meta shortcut: the key itself, or — on a non-Latin layout, whose
 * key is localised (Cyrillic, Greek) — the physical key's code (RV-P22 L3).
 */
function shortcutLetter(e: React.KeyboardEvent): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  return /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : "";
}

/**
 * A keystroke that belongs to an IME composition (PLAN-rule-editor-keyboard-ledger KL-C5): the
 * event's own flag, or Chromium / Firefox's `Process` key / `keyCode` 229 — which Safari also sends
 * for the Enter that ends a composition, after `compositionend`. Such a key is the IME's: it never
 * commits, moves or drops an edit.
 */
function isComposing(e: React.KeyboardEvent): boolean {
  return e.nativeEvent.isComposing || e.key === "Process" || e.keyCode === 229;
}

/**
 * One dataset block as a grid with the spreadsheet / `JTable` keyboard model of
 * PLAN-feature-rule-editor-extras RX2 (calls C5, C6, C8, and the review fold RV-O12-M-B), extended
 * by PLAN-rule-editor-keyboard-ledger (KL-C2…KL-C11). The grid has one active cell, which holds the
 * roving `tabIndex` — a data cell's input or, in column 0, the row's remove button — so Tab into
 * the grid lands on it (the column headers' remove buttons stay Tab stops of their own).
 *
 * The data cell's input holds the focus in both modes (KL-C4 design B: an IME composition needs an
 * editable target, and the owner's probe of a focused `<td>` was not in); the mode comes from the
 * edit state, never from the focused element (`data-editing` on the gridcell). In navigation mode
 * the input's whole value is selected; focusing it starts no edit and leaving it commits nothing,
 * and its own editing commands never rewrite the value (keyboard, menu or `beforeinput`: undo,
 * redo, delete, cut — they would start an edit no key asked for; RV-P22 L3). Ctrl/Meta+Z there
 * undoes the editor's last grid splice, Ctrl/Meta+Y or Shift+Ctrl/Meta+Z redoes it — one step,
 * only while the text is still what that splice left (RV-P22 M1). Shortcut letters fall back to
 * the physical key on a non-Latin layout.
 * The arrows move the active cell (clamped), Tab / Shift+Tab walk the data cells and wrap at the
 * row ends (skipping column 0, which ← still reaches; leaving the grid past the last / first data
 * cell), Home / End go to the row's first data cell / last cell (with Ctrl or Meta: the grid's
 * first data cell / last cell), Delete or Backspace clear the cell to the missing sentinel `.` (one
 * splice, never on column 0), Enter or F2 start an edit with the caret at the end, and a printable
 * key, a paste or an IME composition (`compositionstart`) starts one that replaces the content; an
 * IME keystroke on column 0 moves the focus to column 1's input inside the keydown. A click starts
 * an edit with the cell's text. In edit mode ← → move the caret, ↑ ↓ / Tab / Enter commit and move,
 * Escape drops the edit and returns to navigation mode on the cell (review 10); a key that belongs
 * to an IME composition (`isComposing`, `Process`, `keyCode` 229) is left to the IME — it picks a
 * candidate, it never commits, moves or drops the edit (KL-C5). Column 0 is the row-header cell:
 * Enter or Space removes the row (never on a key's auto-repeat), and a printable key or a paste
 * there edits column 1.
 *
 * A range (KL-C9, owner KL-Q1 (c)) is the rectangle from an anchor to the active cell over the data
 * columns: Shift with an arrow, Home / End or Ctrl/Meta+Home / End extends it (never into column
 * 0), Shift+click extends it to the clicked cell without starting an edit, Ctrl/Meta+A selects
 * every data cell; any other move, Tab, Enter, a plain click, an edit or Escape collapses it to
 * the active cell. It is `aria-selected` on the gridcells of a multi-selectable grid, tinted, and
 * survives a splice clamped like the active cell. Delete / Backspace clear the whole range.
 *
 * Copy and paste speak spreadsheet TSV (`../engine/tsv`, KL-C6 / KL-C7 / KL-C10). Ctrl/Meta+C in
 * navigation mode copies the range (else the active cell; column 0: the row's data cells) from
 * the keydown — the async clipboard API in a secure context, else a hidden textarea and
 * `execCommand("copy")`, a refusal reported — and the browser's own copy event gets the same text;
 * Ctrl/Meta+X and the browser's cut copy it and then clear it in one splice. A paste of one cell
 * starts an edit with its parsed value; a block is written from the range's top-left (else the
 * active cell) in one splice, rows past the end appended, or refused as a whole on the editor's
 * `Not written:` line (`onRefused`, KL-C11): wider than the columns from the anchor, ragged, or a
 * cell holding a line break. The clipboard's size governs (no fill-down); the pasted block becomes
 * the selection. Edit mode keeps the input's own copy and paste.
 *
 * While the grid is blocked (a splice in flight or a stale parse) the active cell still moves but
 * no edit starts and nothing removes a row (C6): the status line already says why, and nothing
 * typed then can commit. The grid is keyed by block index, so its state — and the focused cell's
 * DOM element — survives the re-parse after a splice. A cell a removal took away is clamped and
 * the focus put back on the clamped cell: whether a blur left the grid is decided a microtask
 * later, so a browser that fires blur on the node it is about to remove (Chromium) still counts
 * as "the focus was in the grid".
 */
function DatasetGrid({
  dataset,
  blocked,
  analysis,
  onSplice,
  onRefused,
  onUndo,
}: {
  dataset: DatasetT;
  blocked: boolean;
  analysis: AnalysisT | null;
  onSplice: (d: DatasetT) => Promise<void>;
  /**
   * A paste refused as a whole, for the editor's one `Not written:` line (KL-C11); `null` clears
   * it when the next paste or clear is accepted, before its splice starts.
   */
  onRefused: (message: string | null) => void;
  /** Undo / redo the editor's last grid splice (RV-P22 M1). */
  onUndo: (redo: boolean) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [active, setActive] = useState<GridPos>({ row: 0, col: 1 });
  /**
   * The range's fixed end (KL-C9): the selection is the rectangle from `anchor` to the active cell
   * over the data columns; `null` = the active cell alone.
   */
  const [anchor, setAnchor] = useState<GridPos | null>(null);
  const [edit, setEdit] = useState<GridEdit | null>(null);
  const editRef = useRef<GridEdit | null>(null);
  /**
   * Where the focus goes after the next render: the active cell in navigation mode (its input with
   * the whole value selected, or column 0's button) or its input in edit mode (caret at the end).
   */
  const focusNext = useRef<"cell" | "input" | null>(null);
  /** Whether the focus was inside this grid (so a clamp after a re-parse may take it back). */
  const hadFocus = useRef(false);
  /** The focusable element of each cell: a data cell's input, column 0's remove button. */
  const cellRefs = useRef(new Map<string, HTMLElement>());
  const missingId = useId();
  const columns = dataset.columns ?? [];
  const rows = dataset.rows ?? [];
  const lastCol = columns.length;
  const key = (p: GridPos) => `${p.row}:${p.col}`;
  // the active cell, clamped to the grid as it is now (a row or column may have gone)
  const at: GridPos = {
    row: Math.max(0, Math.min(active.row, rows.length - 1)),
    col: Math.max(0, Math.min(active.col, lastCol)),
  };
  // the anchor, clamped the same way (a range survives a splice, shrunk to the grid) — never in
  // column 0 (a range covers data cells only)
  const anc: GridPos | null =
    anchor === null
      ? null
      : {
          row: Math.max(0, Math.min(anchor.row, rows.length - 1)),
          col: Math.max(1, Math.min(anchor.col, lastCol)),
        };
  /** The selected rectangle (data columns `c0…c1`), or `null`: column 0 active, an empty grid. */
  const sel =
    at.col < 1 || rows.length === 0
      ? null
      : {
          r0: Math.min(at.row, anc?.row ?? at.row),
          r1: Math.max(at.row, anc?.row ?? at.row),
          c0: Math.min(at.col, anc?.col ?? at.col),
          c1: Math.max(at.col, anc?.col ?? at.col),
        };
  const inSel = (r: number, c: number) =>
    sel !== null && r >= sel.r0 && r <= sel.r1 && c >= sel.c0 && c <= sel.c1;

  const setEditing = (e: GridEdit | null) => {
    editRef.current = e;
    setEdit(e);
  };

  /**
   * Focus cell `p` now. Navigation mode selects a data input's whole value (KL-C4 design B: a
   * composition the browser starts there replaces the cell, as a printable key does); edit mode
   * puts the caret at the end.
   */
  const focusCell = (p: GridPos, mode: "cell" | "input") => {
    const el = cellRefs.current.get(key(p));
    if (!el) return;
    el.focus();
    if (el instanceof HTMLInputElement) {
      if (mode === "cell") el.select();
      else el.setSelectionRange(el.value.length, el.value.length);
    }
  };

  useEffect(() => {
    const target = focusNext.current;
    if (target === null) {
      // a re-parse removed the focused cell: the focus fell to the body; give it back
      if (hadFocus.current && document.activeElement === document.body) focusCell(at, "cell");
      return;
    }
    focusNext.current = null;
    focusCell(at, target);
  });

  const commitCell = (r: number, c: number, text: string) => {
    if (blocked || rows[r]?.[c] === undefined || rows[r][c] === text) return;
    const next = rows.map((row, i) =>
      i === r ? row.map((cell, j) => (j === c ? text : cell)) : row,
    );
    void onSplice({ ...dataset, rows: next });
  };
  /**
   * Clear the data cells of rows `r0…r1`, columns `c0…c1` (1-based data columns) to the missing
   * sentinel `.` — one splice (KL-C3); nothing while blocked (C6) or when every cell is already `.`.
   */
  const clearCells = (r0: number, r1: number, c0: number, c1: number) => {
    if (blocked || c0 < 1) return;
    let changed = false;
    const next = rows.map((row, i) =>
      i < r0 || i > r1
        ? row
        : row.map((cell, j) => {
            if (j + 1 < c0 || j + 1 > c1 || cell === ".") return cell;
            changed = true;
            return ".";
          }),
    );
    if (!changed) return;
    onRefused(null);
    void onSplice({ ...dataset, rows: next });
  };
  const addRow = () => void onSplice({ ...dataset, rows: [...rows, columns.map(() => ".")] });
  const removeRow = (r: number) =>
    void onSplice({ ...dataset, rows: rows.filter((_, i) => i !== r) });
  const removeColumn = (c: number) =>
    void onSplice({
      ...dataset,
      columns: columns.filter((_, i) => i !== c),
      rows: rows.map((row) => row.filter((_, j) => j !== c)),
    });
  const addColumn = (col: ColumnT) => {
    setAdding(false);
    void onSplice({
      ...dataset,
      columns: [...columns, col],
      rows: rows.map((row) => [...row, "."]),
    });
  };

  /**
   * Make `p` (clamped) the active cell and focus it (navigation mode). `extend` (Shift) keeps the
   * range's anchor — set to the active cell when there is none — and never reaches column 0;
   * any other move collapses the range (KL-C9).
   */
  const moveTo = (p: GridPos, extend = false) => {
    const fromData = at.col >= 1 && rows.length > 0;
    if (extend && fromData) setAnchor(anc ?? at);
    else setAnchor(null);
    setActive({
      row: Math.max(0, Math.min(p.row, rows.length - 1)),
      col: Math.max(extend && fromData ? 1 : 0, Math.min(p.col, lastCol)),
    });
    focusNext.current = "cell";
  };
  /**
   * The data cell after / before `p` in reading order, wrapping at the row ends and skipping
   * column 0 (the remove cell: ← reaches it, Tab never lands on it); `null` past the grid.
   */
  const step = (p: GridPos, by: 1 | -1): GridPos | null => {
    if (lastCol < 1) return null;
    let { row, col } = p;
    col += by;
    if (col > lastCol) {
      row++;
      col = 1;
    } else if (col < 1) {
      row--;
      col = lastCol;
    }
    return row < 0 || row >= rows.length ? null : { row, col };
  };
  /** Start an edit of data cell `p` with `text` (C6: never while the grid is blocked). */
  const beginEdit = (p: GridPos, text: string) => {
    if (blocked || p.col < 1 || p.col > lastCol) return;
    setAnchor(null);
    setActive(p);
    setEditing({ ...p, text });
    focusNext.current = "input";
  };
  /** Commit the edit in progress (if any) without moving. */
  const commitEdit = () => {
    const e = editRef.current;
    if (!e) return;
    setEditing(null);
    commitCell(e.row, e.col - 1, e.text);
  };

  /**
   * A key in navigation mode — on a data cell's input (not editing) or on column 0's button. The
   * mode comes from the edit state, never from the focused element (KL-C4 design B).
   */
  const onCellKeyDown = (ev: React.KeyboardEvent<HTMLElement>, p: GridPos) => {
    if (isComposing(ev)) {
      // an IME keystroke: never prevented, so the composition starts in the focused input; on
      // column 0 the focus moves to column 1's input NOW, inside the keydown, for it to land there
      if (p.col === 0 && !blocked && lastCol >= 1) {
        const q = { row: p.row, col: 1 };
        setActive(q);
        focusCell(q, "cell");
      }
      return;
    }
    const cellText = p.col >= 1 ? (rows[p.row]?.[p.col - 1] ?? "") : "";
    const shift = ev.shiftKey;
    const mod = (ev.ctrlKey || ev.metaKey) && !ev.altKey;
    const letter = mod ? shortcutLetter(ev) : "";
    if (letter === "a") {
      // Ctrl / Meta+A: every data cell (KL-C9)
      ev.preventDefault();
      if (rows.length > 0 && lastCol >= 1) {
        setAnchor({ row: 0, col: 1 });
        setActive({ row: rows.length - 1, col: lastCol });
        focusNext.current = "cell";
      }
      return;
    }
    if (letter === "z" || letter === "y") {
      // the grid's one-step undo / redo of its last splice (RV-P22 M1) — never the focused
      // input's own, which would rewrite its value and start an edit no key asked for
      ev.preventDefault();
      if (!blocked) onUndo(letter === "y" || shift);
      return;
    }
    if (letter === "c" || letter === "x") {
      // Ctrl / Meta+C: the selection as TSV, from the keydown (KL-C6: deterministic in every
      // browser, where a copy event at the focused cell is not); X also clears it (RV-P22 L3)
      ev.preventDefault();
      if (letter === "c") copyText(selectionTsv());
      else if (!blocked) copyText(selectionTsv(), clearSelection);
      return;
    }
    switch (ev.key) {
      case "ArrowUp":
        ev.preventDefault();
        moveTo({ row: p.row - 1, col: p.col }, shift);
        return;
      case "ArrowDown":
        ev.preventDefault();
        moveTo({ row: p.row + 1, col: p.col }, shift);
        return;
      case "ArrowLeft":
        ev.preventDefault();
        moveTo({ row: p.row, col: p.col - 1 }, shift);
        return;
      case "ArrowRight":
        ev.preventDefault();
        moveTo({ row: p.row, col: p.col + 1 }, shift);
        return;
      case "Home":
        ev.preventDefault();
        // Ctrl / Meta: the grid's first data cell (KL-C2), else the row's; Shift extends
        moveTo({ row: ev.ctrlKey || ev.metaKey ? 0 : p.row, col: 1 }, shift);
        return;
      case "End":
        ev.preventDefault();
        moveTo({ row: ev.ctrlKey || ev.metaKey ? rows.length - 1 : p.row, col: lastCol }, shift);
        return;
      case "Delete":
      case "Backspace":
        // clear the cell or the range to the missing sentinel, staying in navigation mode;
        // column 0 never (KL-C3)
        ev.preventDefault();
        if (sel !== null) clearCells(sel.r0, sel.r1, sel.c0, sel.c1);
        return;
      case "Escape":
        setAnchor(null); // collapse the range (KL-C9)
        return;
      case "Tab": {
        const next = step(p, ev.shiftKey ? -1 : 1);
        if (next === null) return; // leave the grid the browser's way
        ev.preventDefault();
        moveTo(next);
        return;
      }
      case "Enter":
      case "F2":
        ev.preventDefault();
        if (p.col === 0) {
          // the remove cell: Enter removes the row, never on a held key's auto-repeat
          if (ev.key === "Enter" && !ev.repeat && !blocked) removeRow(p.row);
        } else {
          beginEdit(p, cellText);
        }
        return;
      default:
        if (p.col === 0 && ev.key === " ") {
          ev.preventDefault();
          if (!ev.repeat && !blocked) removeRow(p.row);
          return;
        }
        if (isPrintable(ev)) {
          ev.preventDefault();
          // a printable key on the remove cell edits the row's first data cell
          beginEdit(p.col === 0 ? { row: p.row, col: 1 } : p, ev.key);
        }
    }
  };

  /**
   * The selection as spreadsheet TSV (KL-C6, KL-C10): the range, or the active cell's field text
   * (its `.cdt` encoding, so a paste back round-trips); column 0 active: the row's data cells.
   */
  const selectionTsv = (): string => {
    if (sel === null) return writeTsv([rows[at.row] ?? []]);
    return writeTsv(rows.slice(sel.r0, sel.r1 + 1).map((row) => row.slice(sel.c0 - 1, sel.c1)));
  };

  /** Clear the selection (column 0 active: the row's data cells) — the second half of a cut. */
  const clearSelection = () => {
    if (sel !== null) clearCells(sel.r0, sel.r1, sel.c0, sel.c1);
    else if (rows.length > 0) clearCells(at.row, at.row, 1, lastCol);
  };

  /**
   * Put `text` on the clipboard from inside the key handler, then run `copied` (a cut's clear):
   * the async clipboard API where the page is a secure context (a write under user activation
   * needs no permission), else a hidden, selected textarea and `execCommand("copy")`, after which
   * the focus goes back to the active cell, which the textarea took (CL-RK-10). A refused copy is
   * reported on the `Not written:` line and runs nothing — never a late `execCommand` outside the
   * user activation, nor a focus grab (RV-P22 L6).
   */
  const copyText = (text: string, copied?: () => void) => {
    const refused = () => onRefused("could not copy — the browser refused the clipboard");
    if (window.isSecureContext && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(copied, refused);
      return;
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    let ok: boolean;
    try {
      ok = document.execCommand("copy"); // the only synchronous copy where the async API is absent
    } catch {
      ok = false;
    }
    const back = document.activeElement === ta;
    ta.remove();
    if (back) focusCell(at, "cell");
    if (ok) copied?.();
    else refused();
  };

  /** The browser's own copy (its Edit menu) in navigation mode: the same TSV (KL-C6). */
  const onCellCopy = (ev: React.ClipboardEvent<HTMLElement>) => {
    ev.preventDefault();
    ev.clipboardData.setData("text/plain", selectionTsv());
  };

  /**
   * The browser's own cut (Edit / context menu) in navigation mode: the TSV, then the selection
   * cleared in one splice — never the input's cut, which would leave "" and start an edit
   * (RV-P22 L3). While blocked nothing is cut (C6).
   */
  const onCellCut = (ev: React.ClipboardEvent<HTMLElement>) => {
    ev.preventDefault();
    if (blocked) return;
    ev.clipboardData.setData("text/plain", selectionTsv());
    clearSelection();
  };

  /**
   * A paste in navigation mode (KL-C7, KL-C10): a block of several cells is written from the
   * range's top-left (else the active data cell; column 0: column 1) in ONE splice, or refused as
   * a whole through `onRefused` — never partially. One cell starts an edit with its parsed value
   * (a quote without its closing quote is literal text, RV-P22 L2).
   */
  const onCellPaste = (ev: React.ClipboardEvent<HTMLElement>, p: GridPos) => {
    ev.preventDefault();
    if (blocked) return; // C6
    const raw = ev.clipboardData.getData("text/plain");
    const from: GridPos =
      sel !== null ? { row: sel.r0, col: sel.c0 } : { row: p.row, col: Math.max(1, p.col) };
    const block = parseTsv(raw);
    const widths = block.map((row) => row.length);
    if (widths.some((w) => w !== widths[0])) {
      onRefused(`the pasted rows have ${widths.join(", ")} cells — paste a rectangular block`);
      return;
    }
    for (let i = 0; i < block.length; i++) {
      const j = block[i].findIndex((cell) => /[\r\n]/.test(cell));
      if (j >= 0) {
        onRefused(`a cell cannot hold a line break (row ${i + 1}, column ${j + 1})`);
        return;
      }
    }
    if (block.length === 1 && widths[0] === 1) {
      onRefused(null);
      beginEdit(from, block[0][0]);
      return;
    }
    const room = lastCol - from.col + 1;
    if (widths[0] > room) {
      onRefused(
        `the pasted block is ${widths[0]} columns wide; from ${columns[from.col - 1]?.name ?? from.col} there are ${room}`,
      );
      return;
    }
    // rows past the end are appended, their cells outside the pasted columns missing (F4)
    const next = rows.map((row) => [...row]);
    for (let i = 0; i < block.length; i++) {
      const r = from.row + i;
      if (r >= next.length) next.push(columns.map(() => "."));
      block[i].forEach((cell, j) => {
        next[r][from.col - 1 + j] = cell;
      });
    }
    // the pasted block becomes the selection; the active cell stays at its top-left
    setAnchor({ row: from.row + block.length - 1, col: from.col + widths[0] - 1 });
    setActive(from);
    focusNext.current = "cell";
    onRefused(null);
    const same =
      next.length === rows.length && next.every((row, i) => row.every((c, j) => c === rows[i][j]));
    if (!same) void onSplice({ ...dataset, rows: next });
  };

  const onInputKeyDown = (ev: React.KeyboardEvent<HTMLInputElement>, p: GridPos) => {
    if (isComposing(ev)) return; // the IME's Enter / Escape / arrows (KL-C5)
    const move = (to: GridPos | null) => {
      ev.preventDefault();
      commitEdit();
      if (to) moveTo(to);
      else moveTo(p);
    };
    switch (ev.key) {
      case "ArrowUp":
        move({ row: p.row - 1, col: p.col });
        return;
      case "ArrowDown":
        move({ row: p.row + 1, col: p.col });
        return;
      case "Enter":
        move({ row: p.row + (ev.shiftKey ? -1 : 1), col: p.col });
        return;
      case "Tab": {
        const next = step(p, ev.shiftKey ? -1 : 1);
        if (next === null) {
          commitEdit(); // leaving the grid: commit, and let the browser move the focus
          return;
        }
        move(next);
        return;
      }
      case "Escape":
        ev.preventDefault();
        setEditing(null);
        moveTo(p);
        return;
      default:
    }
  };

  /** The edit in progress is cell `p`'s (edit mode); otherwise `p` is in navigation mode. */
  const isEditing = (p: GridPos) =>
    editRef.current !== null && editRef.current.row === p.row && editRef.current.col === p.col;

  const refFor = (p: GridPos) => (el: HTMLElement | null) => {
    if (el) cellRefs.current.set(key(p), el);
    else cellRefs.current.delete(key(p));
  };

  return (
    <Stack gap={4} p="xs">
      <Group gap="xs">
        <Text size="xs" c="dimmed">
          {dataset.name}
          {dataset.label ? ` — ${dataset.label}` : ""} · {rows.length} row
          {rows.length === 1 ? "" : "s"}
        </Text>
        <Button size="compact-xs" variant="default" onClick={addRow} disabled={blocked}>
          + row
        </Button>
        <Button
          size="compact-xs"
          variant="default"
          onClick={() => setAdding(true)}
          disabled={blocked}
        >
          + column
        </Button>
      </Group>
      <VisuallyHidden id={missingId}>missing value</VisuallyHidden>
      <Table
        role="grid"
        aria-multiselectable="true"
        withColumnBorders
        withTableBorder
        verticalSpacing={0}
        fz="xs"
        aria-label={`grid ${dataset.name}`}
        onFocus={() => {
          hadFocus.current = true;
        }}
        onBlur={(e) => {
          // decided a microtask later: a blur fired on a node that a re-parse is removing (the
          // node is gone by then) keeps the flag, so the focus is restored to the clamped cell;
          // a focus that moved elsewhere in the page clears it (RV-O12-M-B M1)
          const target = e.target as Node;
          const table = e.currentTarget;
          queueMicrotask(() => {
            const now = document.activeElement;
            if (now !== null && table.contains(now)) return;
            if (!target.isConnected) return;
            hadFocus.current = false;
          });
        }}
      >
        <Table.Thead>
          <Table.Tr>
            <Table.Th w={28}>
              <VisuallyHidden>row actions</VisuallyHidden>
            </Table.Th>
            {columns.map((c, i) => (
              <Table.Th key={`${c.name}-${i}`}>
                <Group gap={4} wrap="nowrap" justify="space-between">
                  <Tooltip
                    label={[c.type, c.label, c.codelist ? `codelist ${c.codelist}` : ""]
                      .filter(Boolean)
                      .join(" · ")}
                  >
                    <Text
                      span
                      size="xs"
                      fw={600}
                      style={{ fontFamily: "var(--mantine-font-family-monospace)" }}
                    >
                      {c.name}
                      <Text span c="dimmed" fw={400}>
                        {" "}
                        {c.type}
                      </Text>
                    </Text>
                  </Tooltip>
                  <ActionIcon
                    size="xs"
                    variant="subtle"
                    aria-label={`remove column ${c.name}`}
                    disabled={blocked}
                    onClick={() => removeColumn(i)}
                  >
                    ×
                  </ActionIcon>
                </Group>
                {c.label && (
                  <Text size="xs" c="dimmed" fw={400} truncate maw={160}>
                    {c.label}
                  </Text>
                )}
              </Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((row, r) => {
            const header: GridPos = { row: r, col: 0 };
            const headerActive = at.row === r && at.col === 0;
            return (
              <Table.Tr key={r}>
                <Table.Td role="gridcell">
                  <ActionIcon
                    ref={refFor(header)}
                    size="xs"
                    variant="subtle"
                    tabIndex={headerActive ? 0 : -1}
                    aria-label={`remove row ${r + 1}`}
                    // aria-disabled, not disabled: a disabled button cannot hold the focus, and
                    // the active cell must stay reachable while the grid is blocked (C6)
                    aria-disabled={blocked || undefined}
                    data-disabled={blocked || undefined}
                    onClick={() => {
                      if (!blocked) removeRow(r);
                    }}
                    onKeyDown={(e: React.KeyboardEvent<HTMLButtonElement>) =>
                      onCellKeyDown(e, header)
                    }
                    onPaste={(e: React.ClipboardEvent<HTMLButtonElement>) => onCellPaste(e, header)}
                    onCopy={onCellCopy}
                    onCut={onCellCut}
                    onFocus={() => setActive(header)}
                  >
                    ×
                  </ActionIcon>
                </Table.Td>
                {row.map((cell, c) => {
                  const p: GridPos = { row: r, col: c + 1 };
                  const isActive = at.row === r && at.col === c + 1;
                  const editing = edit !== null && edit.row === r && edit.col === c + 1;
                  return (
                    <Table.Td
                      key={c}
                      p={0}
                      role="gridcell"
                      data-editing={editing}
                      aria-selected={inSel(r, c + 1)}
                    >
                      <Cell
                        shown={editing ? edit.text : cell}
                        label={`${columns[c]?.name ?? c} row ${r + 1}`}
                        missingId={missingId}
                        blocked={blocked}
                        active={isActive}
                        navigating={isActive && !editing}
                        inRange={anc !== null && inSel(r, c + 1)}
                        inputRef={refFor(p)}
                        onFocus={() => setActive(p)}
                        onMouseDown={(e) => {
                          if (!e.shiftKey) {
                            setAnchor(null); // a plain click collapses the range
                            return;
                          }
                          // Shift+click extends the range to this cell: the input must not take
                          // the focus by the browser's default and the click starts no edit
                          e.preventDefault();
                          if (isEditing(p)) return;
                          setAnchor(at.col >= 1 ? (anc ?? at) : null);
                          setActive(p);
                          focusNext.current = "cell";
                        }}
                        onClick={(e) => {
                          // a plain click starts an edit with the cell's text (C5)
                          if (e.shiftKey || isEditing(p) || blocked) return;
                          setActive(p);
                          setEditing({ ...p, text: cell });
                        }}
                        onCompositionStart={() => {
                          // an IME starts an edit here; the input's value is NOT written mid-
                          // composition (that aborts the IME) — the text arrives through onType
                          if (!isEditing(p) && !blocked) {
                            setAnchor(null); // an edit collapses the range (KL-C9, RV-P22 L4)
                            setActive(p);
                            setEditing({ ...p, text: cell });
                          }
                        }}
                        onType={(t) => {
                          if (blocked) return;
                          if (!isEditing(p)) setAnchor(null); // an edit starts (RV-P22 L4)
                          setActive(p);
                          setEditing({ ...p, text: t });
                        }}
                        onBlur={() => {
                          if (isEditing(p)) commitEdit(); // navigation mode commits nothing
                        }}
                        onKeyDown={(e) =>
                          isEditing(p) ? onInputKeyDown(e, p) : onCellKeyDown(e, p)
                        }
                        onPaste={(e) => {
                          if (!isEditing(p)) onCellPaste(e, p); // edit mode: the input's own
                        }}
                        onCopy={(e) => {
                          if (!isEditing(p)) onCellCopy(e); // edit mode: the input's own
                        }}
                        onCut={(e) => {
                          if (!isEditing(p)) onCellCut(e); // edit mode: the input's own
                        }}
                        isNavigating={() => !isEditing(p)}
                      />
                    </Table.Td>
                  );
                })}
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
      <AddColumnDialog
        opened={adding}
        analysis={analysis}
        existing={columns.map((c) => c.name ?? "")}
        onAdd={addColumn}
        onCancel={() => setAdding(false)}
      />
    </Stack>
  );
}

/**
 * One cell's input: the raw field text, a missing sentinel shown distinctly (dimmed, marked, and
 * described as a missing value to a screen reader). The edit itself is the grid's
 * ({@link DatasetGrid}). Under KL-C4 design B the input is also the cell's focus in navigation
 * mode: the active cell's input holds the roving `tabIndex` (one Tab stop for the grid's cells),
 * and while it navigates its whole value stays selected — re-selected when a splice changes the
 * value under the focus — so a composition the browser starts there replaces the cell. Read-only
 * while the grid is blocked.
 */
function Cell({
  shown,
  label,
  missingId,
  blocked,
  active,
  navigating,
  inRange,
  inputRef,
  onFocus,
  onMouseDown,
  onClick,
  onCompositionStart,
  onType,
  onBlur,
  onKeyDown,
  onPaste,
  onCopy,
  onCut,
  isNavigating,
}: {
  shown: string;
  label: string;
  missingId: string;
  blocked: boolean;
  /** The grid's active cell: it holds the roving `tabIndex`. */
  active: boolean;
  /** The active cell in navigation mode: its whole value is kept selected while it has the focus. */
  navigating: boolean;
  /** Inside a selected range of more than the active cell (KL-C9): shown with the theme's tint. */
  inRange: boolean;
  inputRef: (el: HTMLInputElement | null) => void;
  onFocus: () => void;
  onMouseDown: (e: React.MouseEvent<HTMLInputElement>) => void;
  onClick: (e: React.MouseEvent<HTMLInputElement>) => void;
  onCompositionStart: () => void;
  onType: (t: string) => void;
  onBlur: () => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onPaste: (e: React.ClipboardEvent<HTMLInputElement>) => void;
  onCopy: (e: React.ClipboardEvent<HTMLInputElement>) => void;
  onCut: (e: React.ClipboardEvent<HTMLInputElement>) => void;
  /** The cell is not editing, read when an event arrives (the edit state, not a render's copy). */
  isNavigating: () => boolean;
}) {
  const missing = isMissing(shown);
  const own = useRef<HTMLInputElement | null>(null);
  const [focused, setFocused] = useState(false);
  // Mantine's TextInput owns aria-describedby (its description / error ids) and drops a passed
  // one, so the missing-value description is set on the element itself
  useEffect(() => {
    const el = own.current;
    if (!el) return;
    if (missing) el.setAttribute("aria-describedby", missingId);
    else el.removeAttribute("aria-describedby");
  }, [missing, missingId]);
  // navigation mode: the browser's own undo / redo / delete (context menu, macOS Ctrl+H / Ctrl+D,
  // …) never rewrite the value — they would start an edit no key asked for (RV-P22 L3). A native
  // listener: React's onBeforeInput is a polyfill that does not see these input types.
  const navigatingNow = useRef(isNavigating);
  useLayoutEffect(() => {
    navigatingNow.current = isNavigating;
  });
  useEffect(() => {
    const el = own.current;
    if (!el) return undefined;
    const guard = (e: InputEvent) => {
      if (e.isComposing || e.inputType === "deleteCompositionText") return;
      if (/^(history|delete)/.test(e.inputType) && navigatingNow.current()) e.preventDefault();
    };
    el.addEventListener("beforeinput", guard);
    return () => el.removeEventListener("beforeinput", guard);
  }, []);
  // navigation mode keeps the whole value selected, also when a splice rewrote it under the focus
  // (writing an input's value collapses its selection to the end)
  useLayoutEffect(() => {
    const el = own.current;
    if (el && navigating && document.activeElement === el) el.select();
  }, [navigating, shown]);
  return (
    <TextInput
      ref={(el) => {
        own.current = el;
        inputRef(el);
      }}
      size="xs"
      variant="unstyled"
      tabIndex={active ? 0 : -1}
      aria-label={label}
      title={missing ? `missing (${shown})` : undefined}
      value={shown}
      readOnly={blocked}
      onFocus={() => {
        setFocused(true);
        onFocus();
      }}
      onMouseDown={onMouseDown}
      onClick={onClick}
      onCompositionStart={onCompositionStart}
      onChange={(e) => onType(e.currentTarget.value)}
      onBlur={() => {
        setFocused(false);
        onBlur();
      }}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      onCopy={onCopy}
      onCut={onCut}
      styles={{
        input: {
          fontFamily: "var(--mantine-font-family-monospace)",
          paddingLeft: 6,
          minHeight: 24,
          height: 24,
          // the focused cell is marked: the input, not the <td>, holds the focus (KL-C4 design B)
          ...(focused ? { boxShadow: "inset 0 0 0 2px var(--mantine-primary-color-filled)" } : {}),
          ...(missing
            ? {
                color: "var(--mantine-color-dimmed)",
                fontStyle: "italic",
                background: "var(--mantine-color-default-hover)",
              }
            : {}),
          // a selected range: the theme's light primary tint (aria-selected carries the state, so
          // the selection is not colour-only)
          ...(inRange ? { background: "var(--mantine-primary-color-light)" } : {}),
        },
      }}
    />
  );
}

/** Adding a column offers the rule's scope variables and fills type / label from the catalogue. */
function AddColumnDialog({
  opened,
  analysis,
  existing,
  onAdd,
  onCancel,
}: {
  opened: boolean;
  analysis: AnalysisT | null;
  existing: string[];
  onAdd: (c: ColumnT) => void;
  onCancel: () => void;
}) {
  return (
    <Modal opened={opened} onClose={onCancel} title="Add a column" size="sm">
      {opened && (
        <AddColumnBody analysis={analysis} existing={existing} onAdd={onAdd} onCancel={onCancel} />
      )}
    </Modal>
  );
}

function AddColumnBody({
  analysis,
  existing,
  onAdd,
  onCancel,
}: {
  analysis: AnalysisT | null;
  existing: string[];
  onAdd: (c: ColumnT) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [type, setType] = useState<string>("Char");
  const [label, setLabel] = useState("");
  const [touched, setTouched] = useState(false);
  const options = (analysis?.scope?.variables ?? [])
    .filter((v) => !v.classLevel && !existing.includes(v.name ?? ""))
    .map((v) => v.name ?? "");
  const pick = (n: string) => {
    setName(n);
    if (!touched) {
      const c = columnFor(n, analysis);
      setType(c.type ?? "Char");
      setLabel(c.label ?? "");
    }
  };
  const upper = name.trim().toUpperCase();
  const duplicate = existing.includes(upper);
  return (
    <Stack gap="sm">
      <Autocomplete
        label="Variable"
        aria-label="Variable"
        data={options}
        value={name}
        onChange={pick}
        placeholder="a scope variable, or any name"
        data-autofocus
        limit={50}
      />
      <Group grow>
        <Select
          label="type"
          aria-label="type"
          data={["Char", "Num", "Date", "DateTime", "Time"]}
          value={type}
          onChange={(v) => {
            setTouched(true);
            setType(v ?? "Char");
          }}
        />
        <TextInput
          label="label"
          aria-label="label"
          value={label}
          onChange={(e) => {
            setTouched(true);
            setLabel(e.currentTarget.value);
          }}
        />
      </Group>
      {duplicate && (
        <Text size="xs" c="red">
          {upper} is already a column.
        </Text>
      )}
      <Group justify="flex-end">
        <Button variant="default" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          disabled={!upper || duplicate}
          onClick={() => onAdd({ name: upper, type, label: label || undefined, attrs: {} })}
        >
          Add column
        </Button>
      </Group>
    </Stack>
  );
}

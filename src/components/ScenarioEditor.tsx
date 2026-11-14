import { useEffect, useId, useRef, useState } from "react";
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
        contentRef.current = next;
        onChange(next);
      }
    } finally {
      splicingRef.current = false;
      setSplicing(false);
    }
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
}: {
  parsed: ParsedT | null;
  /** A splice is in flight or the parse is of older text: shown, dimmed, read-only. */
  blocked: boolean;
  analysis: AnalysisT | null;
  onSplice: (d: DatasetT, index: number) => Promise<void>;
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
 * One dataset block as a grid with the spreadsheet / `JTable` keyboard model of
 * PLAN-feature-rule-editor-extras RX2 (calls C5, C6, C8, and the review fold RV-O12-M-B). The grid
 * has one active cell, which holds the roving `tabIndex` — a data cell's `<td>` (`role="gridcell"`)
 * or, in column 0, the row's remove button — so Tab into the grid lands on it (the column
 * headers' remove buttons stay Tab stops of their own). In navigation mode the arrows move it
 * (clamped), Tab / Shift+Tab walk the data cells and wrap at the row ends (skipping column 0,
 * which ← still reaches; leaving the grid past the last / first data cell), Home / End go to the
 * row's first data cell / last cell, Enter or F2 start an edit with the caret at the end, and a
 * printable key or a paste starts one that replaces the content. In edit mode the input has the
 * focus: ← → move the caret, ↑ ↓ / Tab / Enter commit and move, Escape drops the edit and returns
 * the focus to the cell (review 10). Column 0 is the row-header cell: Enter or Space removes the
 * row (never on a key's auto-repeat), and a printable key or a paste there edits column 1. A click
 * still focuses the input and starts an edit.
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
}: {
  dataset: DatasetT;
  blocked: boolean;
  analysis: AnalysisT | null;
  onSplice: (d: DatasetT) => Promise<void>;
}) {
  const [adding, setAdding] = useState(false);
  const [active, setActive] = useState<GridPos>({ row: 0, col: 1 });
  const [edit, setEdit] = useState<GridEdit | null>(null);
  const editRef = useRef<GridEdit | null>(null);
  /** Where the focus goes after the next render: the active cell itself or its input. */
  const focusNext = useRef<"cell" | "input" | null>(null);
  /** Whether the focus was inside this grid (so a clamp after a re-parse may take it back). */
  const hadFocus = useRef(false);
  /** The focusable element of each cell: a data cell's `<td>`, column 0's remove button. */
  const cellRefs = useRef(new Map<string, HTMLElement>());
  const inputRefs = useRef(new Map<string, HTMLInputElement>());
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

  const setEditing = (e: GridEdit | null) => {
    editRef.current = e;
    setEdit(e);
  };

  useEffect(() => {
    const target = focusNext.current;
    if (target === null) {
      // a re-parse removed the focused cell: the focus fell to the body; give it back
      if (hadFocus.current && document.activeElement === document.body) {
        cellRefs.current.get(key(at))?.focus();
      }
      return;
    }
    focusNext.current = null;
    if (target === "input") {
      const input = inputRefs.current.get(key(at));
      if (input) {
        input.focus();
        const end = input.value.length;
        input.setSelectionRange(end, end);
      }
    } else {
      cellRefs.current.get(key(at))?.focus();
    }
  });

  const commitCell = (r: number, c: number, text: string) => {
    if (blocked || rows[r]?.[c] === undefined || rows[r][c] === text) return;
    const next = rows.map((row, i) =>
      i === r ? row.map((cell, j) => (j === c ? text : cell)) : row,
    );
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

  /** Make `p` (clamped) the active cell and focus it (navigation mode). */
  const moveTo = (p: GridPos) => {
    setActive({
      row: Math.max(0, Math.min(p.row, rows.length - 1)),
      col: Math.max(0, Math.min(p.col, lastCol)),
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

  const onCellKeyDown = (ev: React.KeyboardEvent<HTMLElement>, p: GridPos) => {
    if (ev.target !== ev.currentTarget) return; // the input's own keys (edit mode)
    const cellText = p.col >= 1 ? (rows[p.row]?.[p.col - 1] ?? "") : "";
    switch (ev.key) {
      case "ArrowUp":
        ev.preventDefault();
        moveTo({ row: p.row - 1, col: p.col });
        return;
      case "ArrowDown":
        ev.preventDefault();
        moveTo({ row: p.row + 1, col: p.col });
        return;
      case "ArrowLeft":
        ev.preventDefault();
        moveTo({ row: p.row, col: p.col - 1 });
        return;
      case "ArrowRight":
        ev.preventDefault();
        moveTo({ row: p.row, col: p.col + 1 });
        return;
      case "Home":
        ev.preventDefault();
        moveTo({ row: p.row, col: 1 });
        return;
      case "End":
        ev.preventDefault();
        moveTo({ row: p.row, col: lastCol });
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

  /** A paste in navigation mode starts an edit with the pasted text (column 0: column 1's). */
  const onCellPaste = (ev: React.ClipboardEvent<HTMLElement>, p: GridPos) => {
    if (ev.target !== ev.currentTarget) return; // a paste into the input edits as usual
    ev.preventDefault();
    const text = ev.clipboardData.getData("text/plain").replace(/\r?\n[\s\S]*$/, "");
    beginEdit(p.col === 0 ? { row: p.row, col: 1 } : p, text);
  };

  const onInputKeyDown = (ev: React.KeyboardEvent<HTMLInputElement>, p: GridPos) => {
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
                      tabIndex={isActive ? 0 : -1}
                      ref={refFor(p)}
                      onKeyDown={(e: React.KeyboardEvent<HTMLTableCellElement>) =>
                        onCellKeyDown(e, p)
                      }
                      onPaste={(e: React.ClipboardEvent<HTMLTableCellElement>) => onCellPaste(e, p)}
                      onFocus={(e: React.FocusEvent<HTMLTableCellElement>) => {
                        if (e.target === e.currentTarget) setActive(p);
                      }}
                    >
                      <Cell
                        shown={editing ? edit.text : cell}
                        label={`${columns[c]?.name ?? c} row ${r + 1}`}
                        missingId={missingId}
                        blocked={blocked}
                        inputRef={(el) => {
                          if (el) inputRefs.current.set(key(p), el);
                          else inputRefs.current.delete(key(p));
                        }}
                        onFocus={() => {
                          setActive(p);
                          // a click starts an edit, as before; the keyboard's own start is kept
                          if (!editing && !blocked) setEditing({ ...p, text: cell });
                        }}
                        onType={(t) => {
                          if (blocked) return;
                          setEditing({ ...p, text: t });
                        }}
                        onBlur={() => {
                          if (editRef.current?.row === r && editRef.current.col === c + 1)
                            commitEdit();
                        }}
                        onKeyDown={(e) => onInputKeyDown(e, p)}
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
 * ({@link DatasetGrid}); the input is out of the Tab order (the cell's `<td>` holds it) and
 * read-only while the grid is blocked.
 */
function Cell({
  shown,
  label,
  missingId,
  blocked,
  inputRef,
  onFocus,
  onType,
  onBlur,
  onKeyDown,
}: {
  shown: string;
  label: string;
  missingId: string;
  blocked: boolean;
  inputRef: (el: HTMLInputElement | null) => void;
  onFocus: () => void;
  onType: (t: string) => void;
  onBlur: () => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}) {
  const missing = isMissing(shown);
  const own = useRef<HTMLInputElement | null>(null);
  // Mantine's TextInput owns aria-describedby (its description / error ids) and drops a passed
  // one, so the missing-value description is set on the element itself
  useEffect(() => {
    const el = own.current;
    if (!el) return;
    if (missing) el.setAttribute("aria-describedby", missingId);
    else el.removeAttribute("aria-describedby");
  }, [missing, missingId]);
  return (
    <TextInput
      ref={(el) => {
        own.current = el;
        inputRef(el);
      }}
      size="xs"
      variant="unstyled"
      tabIndex={-1}
      aria-label={label}
      title={missing ? `missing (${shown})` : undefined}
      value={shown}
      readOnly={blocked}
      onFocus={onFocus}
      onChange={(e) => onType(e.currentTarget.value)}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
      styles={{
        input: {
          fontFamily: "var(--mantine-font-family-monospace)",
          paddingLeft: 6,
          minHeight: 24,
          height: 24,
          ...(missing
            ? {
                color: "var(--mantine-color-dimmed)",
                fontStyle: "italic",
                background: "var(--mantine-color-default-hover)",
              }
            : {}),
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

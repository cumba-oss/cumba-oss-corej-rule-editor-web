import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../test/renderWithProviders";
import { fake } from "../test/handlers";
import type { Tab } from "../state/tabs";
import { isMissing, ScenarioEditor } from "./ScenarioEditor";
import { EditorView } from "@codemirror/view";
import { currentCompletions, startCompletion } from "@codemirror/autocomplete";
import { FAKE_DIRECTIVES } from "../test/fakeEngine";

const PATH =
  "src/test/resources/net/cumba/corej/core/ruletestsuites/cdisc/CDISC-CG0270/CDISC-CG0270-invalid-AE.cdt";

function tab(content = fake.files.get(PATH)!.content): Tab {
  return {
    path: PATH,
    kind: "scenario",
    title: "CDISC-CG0270-invalid-AE.cdt",
    content,
    savedContent: content,
    blob: "s1",
  };
}

/** A harness that feeds edits back as the shell would (the text is the truth). */
function Harness({ initial, onChange }: { initial: string; onChange: (c: string) => void }) {
  return <ScenarioEditorState initial={initial} onChange={onChange} />;
}

function ScenarioEditorState({
  initial,
  onChange,
}: {
  initial: string;
  onChange: (c: string) => void;
}) {
  const [content, setContent] = useState(initial);
  return (
    <ScenarioEditor
      tab={tab(content)}
      onChange={(c) => {
        setContent(c);
        onChange(c);
      }}
      onSave={vi.fn()}
      analysis={fake.engine.analyse('Core:\n  Id: "X"\n')}
    />
  );
}

/** The harness plus a button that changes the text from outside (take-as-expected, say). */
function PokeHarness({ initial, onChange }: { initial: string; onChange: (c: string) => void }) {
  const [content, setContent] = useState(initial);
  const set = (c: string) => {
    setContent(c);
    onChange(c);
  };
  return (
    <>
      <button type="button" onClick={() => set(content.replace("domain=AE", "domain=CM"))}>
        poke
      </button>
      <ScenarioEditor
        tab={tab(content)}
        onChange={set}
        onSave={vi.fn()}
        analysis={fake.engine.analyse('Core:\n  Id: "X"\n')}
      />
    </>
  );
}

function gate(): { promise: Promise<void>; release: () => void } {
  let release!: () => void;
  const promise = new Promise<void>((r) => {
    release = r;
  });
  return { promise, release };
}

describe("isMissing", () => {
  it("recognises the parser's missing sentinels only", () => {
    for (const s of [".", "._", ".A", ".Z"]) expect(isMissing(s)).toBe(true);
    for (const s of ["", "..", ".a", "x", "\\."]) expect(isMissing(s)).toBe(false);
  });
});

describe("ScenarioEditor — Text view (PLAN-feature-rule-editor-extras RX1)", () => {
  it("opens the scenario in the .cdt language with the directive catalogue", async () => {
    const content = fake.files.get(PATH)!.content;
    const { container } = renderWithProviders(
      <ScenarioEditor
        tab={tab(content)}
        onChange={vi.fn()}
        onSave={vi.fn()}
        analysis={null}
        directives={FAKE_DIRECTIVES}
      />,
    );
    const region = screen.getByRole("region", { name: "CDISC-CG0270-invalid-AE.cdt" });
    expect(region.querySelector(".cm-foldGutter")).toBeNull();
    const spans = Array.from(region.querySelectorAll(".cm-line span")).map((s) => s.textContent);
    expect(spans).toContain("#!RuleTest");
    expect(spans).toContain("#test");
    const view = EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement)!;
    const at = view.state.doc.line(2).from;
    act(() =>
      view.dispatch({ changes: { from: at, insert: "#ru\n" }, selection: { anchor: at + 3 } }),
    );
    act(() => {
      startCompletion(view);
    });
    await waitFor(() =>
      expect(currentCompletions(view.state).map((c) => c.label)).toContain("#runLevel"),
    );
  });
});

describe("ScenarioEditor — expectations header", () => {
  it("edits the #test, #expectViolationCount and #expectViolationAt lines in place", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<Harness initial={tab().content} onChange={onChange} />);
    expect(screen.getByText("#test CDISC-CG0270")).toBeInTheDocument();
    expect(screen.getByLabelText("domain")).toHaveValue("AE");
    expect(screen.getByLabelText("expectViolationCount")).toHaveValue("1");
    expect(screen.getByLabelText("expectViolationAt 1")).toHaveValue("AETERM=HEADACHE");

    // the header offers exactly the parser's expect= tokens (RuleTestScenario.Verdict)
    await user.click(screen.getAllByLabelText("expect").find((e) => e.tagName === "INPUT")!);
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
      "violation",
      "noViolation",
      "skipped",
      "executionError",
    ]);
    await user.keyboard("{Escape}");
    await user.clear(screen.getByLabelText("domain"));
    await user.type(screen.getByLabelText("domain"), "CM");
    expect(onChange.mock.calls.at(-1)![0]).toContain(
      "#test CDISC-CG0270 expect=violation domain=CM\n",
    );

    await user.clear(screen.getByLabelText("expectViolationCount"));
    await user.type(screen.getByLabelText("expectViolationCount"), "2");
    expect(onChange.mock.calls.at(-1)![0]).toContain(
      "#expectViolationCount 2\n#expectViolationAt AETERM=HEADACHE\n",
    );

    // a new line is written only once it has text (review 10): the + alone writes nothing
    const calls = onChange.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "+ #expectViolationAt" }));
    expect(onChange.mock.calls).toHaveLength(calls);
    await user.type(screen.getByLabelText("expectViolationAt 2"), "AESEQ=2");
    expect(onChange.mock.calls).toHaveLength(calls);
    await user.keyboard("{Enter}");
    expect(onChange.mock.calls).toHaveLength(calls + 1);
    expect(onChange.mock.calls.at(-1)![0]).toContain(
      "#expectViolationAt AETERM=HEADACHE\n#expectViolationAt AESEQ=2\ndataset AE",
    );
    await user.click(screen.getByLabelText("remove expectViolationAt 1"));
    expect(onChange.mock.calls.at(-1)![0]).not.toContain("AETERM=HEADACHE");
    // everything else is untouched
    expect(onChange.mock.calls.at(-1)![0]).toContain("01-701-1015 | HEADACHE | 1");
  });
});

describe("ScenarioEditor — grid", () => {
  it("shows one sub-tab per dataset, missing sentinels distinctly, and splices a cell edit", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<Harness initial={tab().content} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "Grid" }));
    const grid = await screen.findByRole("grid", { name: "grid AE" });
    expect(screen.getByRole("tab", { name: "AE" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "DM" })).toBeInTheDocument();
    expect(within(grid).getByText("USUBJID")).toBeInTheDocument();
    expect(within(grid).getByText("Reported Term")).toBeInTheDocument();
    const missing = within(grid).getByLabelText("AETERM row 2");
    expect(missing).toHaveValue(".");
    expect(missing).toHaveAttribute("title", "missing (.)");
    expect(within(grid).getByLabelText("AETERM row 1")).not.toHaveAttribute("title");

    const cell = within(grid).getByLabelText("AETERM row 1");
    await user.click(cell); // a click starts the edit (C5); clearing is an edit-mode command
    await user.clear(cell);
    await user.type(cell, "NAUSEA{Enter}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(fake.engine.splices[0].rows![0]).toEqual(["01-701-1015", "NAUSEA", "1"]);
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const text = onChange.mock.calls.at(-1)![0] as string;
    expect(text).toContain("01-701-1015 | NAUSEA | 1");
    expect(text).toContain("01-701-1016 | . | 2");
    // the prelude and the other block are byte for byte as before
    expect(text.startsWith("#!RuleTest\n#test CDISC-CG0270 expect=violation domain=AE\n")).toBe(
      true,
    );
    expect(text).toContain("dataset DM\ncol USUBJID type=Char\n---\n01-701-1015\n---");
    // an Escape drops the edit
    const other = within(await screen.findByRole("grid", { name: "grid AE" })).getByLabelText(
      "AESEQ row 1",
    );
    await user.type(other, "9{Escape}");
    expect(fake.engine.splices).toHaveLength(1);
  });

  it("adds and removes rows and columns, offering scope variables with type and label", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<Harness initial={tab().content} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "Grid" }));
    await screen.findByRole("grid", { name: "grid AE" });
    await user.click(screen.getByRole("button", { name: "+ row" }));
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(fake.engine.splices[0].rows).toHaveLength(3);
    expect(fake.engine.splices[0].rows![2]).toEqual([".", ".", "."]);

    await user.click(await screen.findByRole("button", { name: "+ column" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByPlaceholderText("a scope variable, or any name"),
      "AEDECOD",
    );
    expect(within(dialog).getByLabelText("label")).toHaveValue("Dictionary-Derived Term");
    await user.click(within(dialog).getByRole("button", { name: "Add column" }));
    await waitFor(() => expect(fake.engine.splices).toHaveLength(2));
    const added = fake.engine.splices[1];
    expect(added.columns!.at(-1)).toMatchObject({
      name: "AEDECOD",
      type: "Char",
      label: "Dictionary-Derived Term",
    });
    expect(added.rows![0]).toEqual(["01-701-1015", "HEADACHE", "1", "."]);
    expect(onChange.mock.calls.at(-1)![0]).toContain(
      'col AEDECOD type=Char label="Dictionary-Derived Term"',
    );

    await user.click(await screen.findByLabelText("remove column AEDECOD"));
    await waitFor(() => expect(fake.engine.splices).toHaveLength(3));
    expect(fake.engine.splices[2].columns).toHaveLength(3);
    await user.click(await screen.findByLabelText("remove row 3"));
    await waitFor(() => expect(fake.engine.splices).toHaveLength(4));
    expect(fake.engine.splices[3].rows).toHaveLength(2);
  });

  it("shows a CDT_UNREPRESENTABLE refusal and changes nothing", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<Harness initial={tab().content} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "Grid" }));
    const grid = await screen.findByRole("grid", { name: "grid AE" });
    const cell = within(grid).getByLabelText("AETERM row 1");
    await user.click(cell); // a click starts the edit (C5); clearing is an edit-mode command
    await user.clear(cell);
    await user.type(cell, "a|b{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not written: cell 'a|b' cannot be written so that the parser reads it back (CDT_UNREPRESENTABLE)",
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it("explains a text that does not parse, and a document without blocks", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <Harness
        initial={"#test X\ndataset AE\ncol A type=Char\n---\na | b\n---\n"}
        onChange={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("radio", { name: "Grid" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("expected 1 fields, got 2");
    renderWithProviders(<Harness initial={"#test X\n"} onChange={vi.fn()} />);
    await user.click(screen.getAllByRole("radio", { name: "Grid" })[1]);
    expect(await screen.findByText(/No dataset block yet/)).toBeInTheDocument();
  });
});

describe("ScenarioEditor — splices in flight (review 2, 6, 10)", () => {
  it("blocks the grid while a splice is in flight and drops an answer for text that changed meanwhile", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<PokeHarness initial={tab().content} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "Grid" }));
    const grid = await screen.findByRole("grid", { name: "grid AE" });
    const held = gate();
    fake.engine.holdSplice = held.promise;
    const cell = within(grid).getByLabelText("AETERM row 1");
    await user.click(cell); // a click starts the edit (C5); clearing is an edit-mode command
    await user.clear(cell);
    await user.type(cell, "NAUSEA{Enter}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    // serialized: while it is in flight the grid takes no second edit
    expect(await screen.findByText("Writing the grid edit…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ row" })).toBeDisabled();
    expect(within(grid).getByLabelText("AESEQ row 1")).toHaveAttribute("readonly");
    await user.click(screen.getByLabelText("remove row 2"));
    expect(fake.engine.splices).toHaveLength(1);
    // the text changes under it (a write from elsewhere): the answer must not land on it
    await user.click(screen.getByRole("button", { name: "poke" }));
    const poked = onChange.mock.calls.at(-1)![0] as string;
    expect(poked).toContain("domain=CM");
    held.release();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not written: the text changed while the grid edit was written",
    );
    expect(onChange.mock.calls.at(-1)![0]).toBe(poked);
    // and the grid takes edits again once the new text is parsed
    await waitFor(() => expect(screen.getByRole("button", { name: "+ row" })).toBeEnabled());
  });

  it("keeps the grid mounted and the focus where it was across a splice", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<Harness initial={tab().content} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "Grid" }));
    const grid = await screen.findByRole("grid", { name: "grid AE" });
    const cell = within(grid).getByLabelText("AETERM row 1");
    await user.click(cell); // a click starts the edit (C5); clearing is an edit-mode command
    await user.clear(cell);
    await user.type(cell, "NAUSEA");
    await user.tab(); // commits AETERM, moves to AESEQ
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByText(/Re-reading the text|Writing the grid/)).toBeNull(),
    );
    // RX2: Tab committed and moved the active cell; its input keeps the focus in navigation mode
    // (KL-C8: the gridcell held it before design B)
    expectNav(screen.getByRole("grid", { name: "grid AE" }), "AESEQ row 1");
    expect(
      within(screen.getByRole("grid", { name: "grid AE" })).getByLabelText("AETERM row 1"),
    ).toHaveValue("NAUSEA");
  });

  it("asks once before the first splice of a block that carries comments (review 6)", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const commented = tab().content.replace("01-701-1016 | . | 2", "# a note\n01-701-1016 | . | 2");
    renderWithProviders(<Harness initial={commented} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "Grid" }));
    await screen.findByRole("grid", { name: "grid AE" });
    await user.click(screen.getByRole("button", { name: "+ row" }));
    const dialog = await screen.findByRole("dialog", { name: "Rewrite dataset AE?" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(fake.engine.splices).toHaveLength(0);
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "+ row" }));
    await user.click(
      within(await screen.findByRole("dialog", { name: "Rewrite dataset AE?" })).getByRole(
        "button",
        { name: "Rewrite without the comments" },
      ),
    );
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(onChange.mock.calls.at(-1)![0]).not.toContain("# a note");
    // the DM block carries none: no question
    await user.click(screen.getByRole("tab", { name: "DM" }));
    const dm = await screen.findByRole("grid", { name: "grid DM" });
    await waitFor(() =>
      expect(
        within(screen.getByRole("tabpanel", { name: "DM" })).getByRole("button", { name: "+ row" }),
      ).toBeEnabled(),
    );
    await user.click(
      within(screen.getByRole("tabpanel", { name: "DM" })).getByRole("button", { name: "+ row" }),
    );
    await waitFor(() => expect(fake.engine.splices).toHaveLength(2));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(dm).toBeInTheDocument();
  });

  it("addresses a block by its position, so the second of two same-named blocks is the one written", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const twice =
      "#!RuleTest\n#test X expect=violation\ndataset AE\ncol A type=Char\n---\nfirst\n---\ndataset AE\ncol A type=Char\n---\nsecond\n---\n";
    renderWithProviders(<Harness initial={twice} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "Grid" }));
    const tabs = await screen.findAllByRole("tab", { name: "AE" });
    expect(tabs).toHaveLength(2);
    await user.click(tabs[1]);
    const panel = screen
      .getAllByRole("tabpanel")
      .find((p) => within(p).queryByDisplayValue("second"))!;
    const cell = within(panel).getByLabelText("A row 1");
    await user.click(cell); // a click starts the edit (C5); clearing is an edit-mode command
    await user.clear(cell);
    await user.type(cell, "SECOND{Enter}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(fake.engine.spliceIndexes).toEqual([1]);
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const text = onChange.mock.calls.at(-1)![0] as string;
    expect(text).toContain("---\nfirst\n---");
    expect(text).toContain("---\nSECOND\n---");
  });

  it("drops what is typed after Escape instead of committing it unseen (review 10)", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<Harness initial={tab().content} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "Grid" }));
    const grid = await screen.findByRole("grid", { name: "grid AE" });
    const cell = within(grid).getByLabelText("AESEQ row 1");
    await user.click(cell);
    await user.keyboard("9{Escape}");
    expect(cell).toHaveValue("1");
    // KL-C8: the input keeps the focus, but in navigation mode — the 9 is gone and nothing
    // typed after Escape can commit (the guarantee, through the splice count below)
    expectNav(grid, "AESEQ row 1");
    act(() => cell.blur());
    expect(fake.engine.splices).toHaveLength(0);
    // a fresh edit after Escape starts from the cell's value and commits what is shown
    await user.click(cell);
    await user.keyboard("2{Enter}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(fake.engine.splices[0].rows![0]).toEqual(["01-701-1015", "HEADACHE", "12"]);
  });
});

// ---- grid keyboard helpers (shared by the RX2 suite and the O12 ledger suite) -----------------

/**
 * The focusable element of the data cell labelled `label`: its input, which holds the focus in
 * navigation mode too (PLAN-rule-editor-keyboard-ledger KL-C4 design B; it was the `<td>` before).
 */
function cellOf(grid: HTMLElement, label: string): HTMLElement {
  return within(grid).getByLabelText(label);
}

/** The input of the data cell labelled `label`. */
function inputOf(grid: HTMLElement, label: string): HTMLInputElement {
  return within(grid).getByLabelText(label);
}

/** Column 0's focusable element: the row's remove button. */
function removeOf(grid: HTMLElement, row: number): HTMLElement {
  return within(grid).getByLabelText(`remove row ${row}`);
}

/** The grid of block AE as it is now (a splice re-renders it). */
function gridAE(): HTMLElement {
  return screen.getByRole("grid", { name: "grid AE" });
}

async function openGrid(initial = tab().content, onChange = vi.fn()) {
  const user = userEvent.setup();
  renderWithProviders(<Harness initial={initial} onChange={onChange} />);
  await user.click(screen.getByRole("radio", { name: "Grid" }));
  const grid = await screen.findByRole("grid", { name: "grid AE" });
  return { user, grid, onChange };
}

/** Waits until the splice's re-parse is in: the grid takes edits again. */
async function settled() {
  await waitFor(() =>
    expect(screen.queryByText(/Re-reading the text|Writing the grid/)).toBeNull(),
  );
}

describe("ScenarioEditor — grid keyboard (PLAN-feature-rule-editor-extras RX2)", () => {
  it("is an ARIA grid: one tab stop among its cells, a named row-header column, unique labels", async () => {
    const { grid } = await openGrid();
    const cells = within(grid).getAllByRole("gridcell");
    expect(cells).toHaveLength(2 * 4); // two rows: the remove cell + three data cells
    const body = grid.querySelector("tbody")!;
    expect(body.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    expect(cellOf(grid, "USUBJID row 1")).toHaveAttribute("tabindex", "0");
    // KL-C9 lifts RV-O12-M-B L6 (owner KL-Q1 (c)): a multi-selectable grid; every data cell
    // carries aria-selected (the active cell alone is the selection), column 0's cells none
    expect(grid).toHaveAttribute("aria-multiselectable", "true");
    expect(grid.querySelectorAll('[aria-selected="true"]')).toHaveLength(1);
    expect(cellOf(grid, "USUBJID row 1").closest("td")).toHaveAttribute("aria-selected", "true");
    expect(grid.querySelectorAll('[aria-selected="false"]')).toHaveLength(2 * 3 - 1);
    expect(removeOf(grid, 1).closest("td")).not.toHaveAttribute("aria-selected");
    // the column-0 header is named
    expect(within(grid).getByRole("columnheader", { name: "row actions" })).toBeInTheDocument();
    // the td repeats no label: the input's label stays unique
    expect(within(grid).getAllByLabelText("AESEQ row 1")).toHaveLength(1);
    // KL-C8 (design B): the roving tabindex is on the active cell's input, none on the <td>s
    for (const input of within(grid).getAllByRole("textbox"))
      expect(input).toHaveAttribute(
        "tabindex",
        input === inputOf(grid, "USUBJID row 1") ? "0" : "-1",
      );
    for (const td of cells) expect(td).not.toHaveAttribute("tabindex");
    // a missing cell is described as one
    const missing = within(grid).getByLabelText("AETERM row 2");
    expect(missing).toHaveAccessibleDescription("missing value");
    expect(within(grid).getByLabelText("AETERM row 1")).not.toHaveAttribute("aria-describedby");
  });

  it("moves the active cell with the arrows, clamped, and Home / End within the row", async () => {
    const { user, grid } = await openGrid();
    // past the toolbar and the column headers' buttons: Tab lands on the cells' one stop
    for (let i = 0; i < 20 && !grid.querySelector("tbody")!.contains(document.activeElement); i++)
      await user.tab();
    expectNav(grid, "USUBJID row 1");
    await user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
    expectNav(grid, "AESEQ row 1"); // clamped at the last column
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expectNav(grid, "AESEQ row 2"); // clamped at the last row
    await user.keyboard("{Home}");
    expectNav(grid, "USUBJID row 2"); // the first DATA cell
    await user.keyboard("{ArrowLeft}");
    expect(removeOf(grid, 2)).toHaveFocus(); // column 0: the focus is on its button
    expect(removeOf(grid, 2)).toHaveAttribute("tabindex", "0");
    await user.keyboard("{End}");
    expectNav(grid, "AESEQ row 2");
    await user.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}");
    expectNav(grid, "AESEQ row 1");
    expect(fake.engine.splices).toHaveLength(0);
  });

  it("walks the data cells with Tab / Shift+Tab, skipping column 0, and leaves past either end", async () => {
    const { user, grid } = await openGrid();
    act(() => cellOf(grid, "AESEQ row 1").focus());
    await user.tab();
    expectNav(grid, "USUBJID row 2"); // wrapped past the remove cell
    await user.tab({ shift: true });
    expectNav(grid, "AESEQ row 1");
    // from the remove cell (reached with ←) Tab goes to the row's first data cell
    act(() => cellOf(grid, "USUBJID row 2").focus());
    await user.keyboard("{ArrowLeft}");
    await user.tab();
    expectNav(grid, "USUBJID row 2");
    // past the last data cell: out of the grid's cells
    act(() => cellOf(grid, "AESEQ row 2").focus());
    await user.tab();
    expect(grid.querySelector("tbody")!.contains(document.activeElement)).toBe(false);
    // RV-O12-M-B L5: Shift+Tab before the first data cell leaves the cells too
    act(() => cellOf(grid, "USUBJID row 1").focus());
    await user.tab({ shift: true });
    expect(grid.querySelector("tbody")!.contains(document.activeElement)).toBe(false);
  });

  it("starts an edit with Enter or F2 at the end, and with a printable key replacing the cell", async () => {
    const { user, grid } = await openGrid();
    act(() => cellOf(grid, "AETERM row 1").focus());
    await user.keyboard("{Enter}");
    const input = within(grid).getByLabelText("AETERM row 1");
    expect(input).toHaveFocus();
    await user.keyboard("S{Enter}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(fake.engine.splices[0].rows![0]).toEqual(["01-701-1015", "HEADACHES", "1"]);
    // Enter committed and moved down; the focus is on that gridcell after the re-parse
    await settled();
    expectNav(screen.getByRole("grid", { name: "grid AE" }), "AETERM row 2");
    await user.keyboard("X");
    expect(
      within(screen.getByRole("grid", { name: "grid AE" })).getByLabelText("AETERM row 2"),
    ).toHaveValue("X");
    await user.keyboard("{ArrowUp}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(2));
    expect(fake.engine.splices[1].rows![1]).toEqual(["01-701-1016", "X", "2"]);
    await settled();
    const g = screen.getByRole("grid", { name: "grid AE" });
    expectNav(g, "AETERM row 1");
    await user.keyboard("{F2}7{Escape}");
    expectNav(g, "AETERM row 1");
    expect(within(g).getByLabelText("AETERM row 1")).toHaveValue("HEADACHES");
    expect(fake.engine.splices).toHaveLength(2);
  });

  it("types AltGr characters, and starts an edit from a paste in navigation mode", async () => {
    const { user, grid } = await openGrid();
    const cell = cellOf(grid, "AETERM row 1");
    act(() => cell.focus());
    // AltGr arrives as Ctrl+Alt with the AltGraph modifier state
    const altGr = new KeyboardEvent("keydown", {
      key: "@",
      ctrlKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(altGr, "getModifierState", { value: (k: string) => k === "AltGraph" });
    act(() => {
      cell.dispatchEvent(altGr);
    });
    expect(within(grid).getByLabelText("AETERM row 1")).toHaveValue("@");
    await user.keyboard("{Escape}");
    // Ctrl+Alt without AltGraph is a shortcut, not a character
    act(() => {
      cell.dispatchEvent(
        new KeyboardEvent("keydown", { key: "x", ctrlKey: true, altKey: true, bubbles: true }),
      );
    });
    expect(within(grid).getByLabelText("AETERM row 1")).toHaveValue("HEADACHE");
    expectNav(grid, "AETERM row 1");
    // a paste replaces the cell's content, as a typed key does; on column 0 it edits column 1
    fireEvent.paste(cell, { clipboardData: { getData: () => "PASTED" } });
    expect(within(grid).getByLabelText("AETERM row 1")).toHaveValue("PASTED");
    await user.keyboard("{Escape}");
    act(() => cellOf(grid, "USUBJID row 2").focus());
    await user.keyboard("{ArrowLeft}");
    fireEvent.paste(removeOf(grid, 2), { clipboardData: { getData: () => "01-701-9999" } });
    expect(within(grid).getByLabelText("USUBJID row 2")).toHaveValue("01-701-9999");
    expect(within(grid).getByLabelText("USUBJID row 2")).toHaveFocus();
  });

  it("commits with Tab in edit mode and moves to the next cell", async () => {
    const { user, grid } = await openGrid();
    act(() => cellOf(grid, "AETERM row 1").focus());
    await user.keyboard("Z{Tab}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(fake.engine.splices[0].rows![0]).toEqual(["01-701-1015", "Z", "1"]);
    await settled();
    expectNav(screen.getByRole("grid", { name: "grid AE" }), "AESEQ row 1");
  });

  it("refuses to start an edit while a splice is in flight, but still moves (C6)", async () => {
    const { user, grid } = await openGrid();
    const held = gate();
    fake.engine.holdSplice = held.promise;
    act(() => cellOf(grid, "AETERM row 1").focus());
    await user.keyboard("Q{Enter}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(await screen.findByText("Writing the grid edit…")).toBeInTheDocument();
    expectNav(grid, "AETERM row 2");
    await user.keyboard("W{Enter}{F2}");
    expect(within(grid).getByLabelText("AETERM row 2")).toHaveValue(".");
    // no edit started: the input keeps the focus in navigation mode (KL-C8)
    expectNav(grid, "AETERM row 2");
    await user.keyboard("{ArrowRight}");
    expectNav(grid, "AESEQ row 2");
    held.release();
    await settled();
    expect(fake.engine.splices).toHaveLength(1);
    expect(fake.engine.splices[0].rows![0]).toEqual(["01-701-1015", "Q", "1"]);
  });

  it("refuses edits and removals while the parse is stale, by the grid itself (C6, RV-O12-M-B L4a)", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<PokeHarness initial={tab().content} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "Grid" }));
    const grid = await screen.findByRole("grid", { name: "grid AE" });
    const held = gate();
    fake.engine.holdParse = held.promise;
    await user.click(screen.getByRole("button", { name: "poke" })); // the text changes: stale parse
    expect(await screen.findByText("Re-reading the text…")).toBeInTheDocument();
    act(() => cellOf(grid, "AETERM row 1").focus());
    await user.keyboard("Q{F2}");
    expect(within(grid).getByLabelText("AETERM row 1")).toHaveValue("HEADACHE");
    await user.keyboard("{Home}{ArrowLeft}{Enter} ");
    expect(removeOf(grid, 1)).toHaveFocus();
    // nothing reached splice(): no splice and no "Not written" refusal from it
    expect(fake.engine.splices).toHaveLength(0);
    expect(screen.queryByRole("alert")).toBeNull();
    held.release();
    await settled();
  });

  it("removes a row from its row-header cell with Enter or Space, never on auto-repeat, and clamps", async () => {
    const { user, grid } = await openGrid();
    act(() => cellOf(grid, "AESEQ row 2").focus());
    await user.keyboard("{Home}{ArrowLeft}");
    expect(removeOf(grid, 2)).toHaveFocus();
    // a held key's auto-repeat removes nothing
    fireEvent.keyDown(removeOf(grid, 2), { key: "Enter", repeat: true });
    fireEvent.keyDown(removeOf(grid, 2), { key: " ", repeat: true });
    expect(fake.engine.splices).toHaveLength(0);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(fake.engine.splices[0].rows).toHaveLength(1);
    await settled();
    // row 2 went away: the active cell is clamped to row 1, and the focus put back on it
    const g = screen.getByRole("grid", { name: "grid AE" });
    expect(within(g).queryByLabelText("remove row 2")).toBeNull();
    await waitFor(() => expect(removeOf(g, 1)).toHaveFocus());
    await user.keyboard(" ");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(2));
    expect(fake.engine.splices[1].rows).toHaveLength(0);
  });

  it("restores the focus after a removal also when the browser blurs the removed node first (RV-O12-M-B M1)", async () => {
    const { user, grid } = await openGrid();
    // Chromium fires blur on a focused node while it is still in the page, then removes it
    const original = Node.prototype.removeChild;
    const spy = vi.spyOn(Node.prototype, "removeChild").mockImplementation(function (
      this: Node,
      child: Node,
    ) {
      const active = document.activeElement;
      if (active && child.contains(active)) {
        active.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
        active.dispatchEvent(new FocusEvent("blur", { relatedTarget: null }));
      }
      return original.call(this, child) as never;
    } as typeof Node.prototype.removeChild);
    try {
      act(() => cellOf(grid, "AESEQ row 2").focus());
      await user.keyboard("{Home}{ArrowLeft}{Enter}");
      await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
      await settled();
      const g = screen.getByRole("grid", { name: "grid AE" });
      await waitFor(() => expect(removeOf(g, 1)).toHaveFocus());
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps a click starting an edit; a printable key on column 0 edits column 1", async () => {
    const { user, grid } = await openGrid();
    await user.click(within(grid).getByLabelText("AESEQ row 2"));
    expect(within(grid).getByLabelText("AESEQ row 2")).toHaveFocus();
    await user.keyboard("{Escape}{Home}{ArrowLeft}x");
    expect(within(grid).getByLabelText("USUBJID row 2")).toHaveFocus();
    expect(within(grid).getByLabelText("USUBJID row 2")).toHaveValue("x");
    await user.keyboard("{Escape}");
    expectNav(grid, "USUBJID row 2");
    expect(fake.engine.splices).toHaveLength(0);
  });
});

// ---- the O12 ledger (PLAN-rule-editor-keyboard-ledger) -------------------------------------------

/**
 * Navigation mode on `label` (KL-C4 design B): its input holds the focus, the cell is not
 * editing, and the input's whole value is selected (so a composition replaces it).
 */
function expectNav(grid: HTMLElement, label: string) {
  const input = inputOf(grid, label);
  expect(input).toHaveFocus();
  expect(input.closest("td")).toHaveAttribute("data-editing", "false");
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
}

/** The AE block with a third row, so a range has cells outside it. */
const THREE = tab().content.replace(
  "01-701-1016 | . | 2\n",
  "01-701-1016 | . | 2\n01-701-1017 | NAUSEA | 3\n",
);

/** The labels of the data cells whose gridcell is `aria-selected="true"`. */
function selected(grid: HTMLElement): string[] {
  return Array.from(grid.querySelectorAll('td[aria-selected="true"]')).map((td) =>
    td.querySelector("input")!.getAttribute("aria-label")!,
  );
}

function paste(el: HTMLElement, text: string) {
  fireEvent.paste(el, { clipboardData: { getData: () => text } });
}

/** Edit mode on `label`: its input holds the focus and the cell is editing. */
function expectEditing(grid: HTMLElement, label: string) {
  const input = inputOf(grid, label);
  expect(input).toHaveFocus();
  expect(input.closest("td")).toHaveAttribute("data-editing", "true");
}

describe("ScenarioEditor — grid keyboard — the O12 ledger: Ctrl+Home / End, Delete, the IME guard (PLAN-rule-editor-keyboard-ledger)", () => {
  // -- K1: Ctrl/Meta+Home / End, Delete / Backspace, the composition guard -----------------------

  it("1-2: Ctrl+Home / Ctrl+End (and Meta) go to the grid's first data cell / last cell", async () => {
    const { user, grid } = await openGrid();
    act(() => cellOf(grid, "AETERM row 2").focus());
    await user.keyboard("{Control>}{Home}{/Control}");
    expectNav(grid, "USUBJID row 1");
    await user.keyboard("{Control>}{End}{/Control}");
    expectNav(grid, "AESEQ row 2");
    await user.keyboard("{Meta>}{Home}{/Meta}");
    expectNav(grid, "USUBJID row 1");
    await user.keyboard("{Meta>}{End}{/Meta}");
    expectNav(grid, "AESEQ row 2");
    expect(fake.engine.splices).toHaveLength(0);
  });

  it("3: plain Home / End stay row-local; Ctrl+Home in edit mode is the input's", async () => {
    const { user, grid } = await openGrid();
    act(() => cellOf(grid, "AETERM row 2").focus());
    await user.keyboard("{Home}");
    expectNav(grid, "USUBJID row 2");
    await user.keyboard("{End}");
    expectNav(grid, "AESEQ row 2");
    await user.keyboard("{ArrowLeft}{Enter}{Control>}{Home}{/Control}");
    expectEditing(grid, "AETERM row 2");
    expect(fake.engine.splices).toHaveLength(0);
  });

  it("4: Delete / Backspace clear a data cell to the missing sentinel in one splice, staying in navigation mode", async () => {
    const { user, grid } = await openGrid();
    act(() => cellOf(grid, "AETERM row 1").focus());
    await user.keyboard("{Delete}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(fake.engine.splices[0].rows).toEqual([
      ["01-701-1015", ".", "1"],
      ["01-701-1016", ".", "2"],
    ]);
    await settled();
    expect(inputOf(gridAE(), "AETERM row 1")).toHaveValue(".");
    expectNav(gridAE(), "AETERM row 1");
    await user.keyboard("{ArrowRight}{Backspace}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(2));
    expect(fake.engine.splices[1].rows![0]).toEqual(["01-701-1015", ".", "."]);
    await settled();
    expectNav(gridAE(), "AESEQ row 1");
  });

  it("5: Delete / Backspace do nothing on column 0, on a cell already '.', or while blocked", async () => {
    const { user, grid } = await openGrid();
    act(() => cellOf(grid, "USUBJID row 1").focus());
    await user.keyboard("{ArrowLeft}");
    expect(removeOf(grid, 1)).toHaveFocus();
    await user.keyboard("{Delete}{Backspace}");
    act(() => cellOf(grid, "AETERM row 2").focus()); // holds "."
    await user.keyboard("{Delete}{Backspace}");
    expect(fake.engine.splices).toHaveLength(0);
    expect(within(grid).getAllByRole("row")).toHaveLength(3); // the header row + two
    // blocked: a splice in flight
    const held = gate();
    fake.engine.holdSplice = held.promise;
    act(() => cellOf(grid, "AESEQ row 1").focus());
    await user.keyboard("{Delete}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(await screen.findByText("Writing the grid edit…")).toBeInTheDocument();
    await user.keyboard("{ArrowLeft}{Delete}{Backspace}");
    held.release();
    await settled();
    expect(fake.engine.splices).toHaveLength(1);
  });

  it("8: Enter / Escape during an IME composition neither commit nor drop the cell edit (F7)", async () => {
    const { user, grid } = await openGrid();
    act(() => cellOf(grid, "AETERM row 1").focus());
    await user.keyboard("{Enter}X");
    const input = inputOf(grid, "AETERM row 1");
    expect(input).toHaveValue("HEADACHEX");
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(input, { key: "Process", keyCode: 229 });
    fireEvent.keyDown(input, { key: "Escape", keyCode: 229 });
    fireEvent.keyDown(input, { key: "ArrowDown", isComposing: true });
    fireEvent.keyDown(input, { key: "Tab", isComposing: true });
    expect(fake.engine.splices).toHaveLength(0);
    expectEditing(grid, "AETERM row 1");
    expect(input).toHaveValue("HEADACHEX");
    // once the composition is over, Enter commits as before
    await user.keyboard("{Enter}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(fake.engine.splices[0].rows![0]).toEqual(["01-701-1015", "HEADACHEX", "1"]);
  });

  it("9: the #expectViolationAt draft adds no line on an Enter that confirms an IME candidate (F7)", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<Harness initial={tab().content} onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "+ #expectViolationAt" }));
    const draft = screen.getByLabelText("expectViolationAt 2");
    await user.type(draft, "AESEQ=2");
    fireEvent.keyDown(draft, { key: "Enter", isComposing: true });
    fireEvent.keyDown(draft, { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(draft, { key: "Escape", keyCode: 229 });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByLabelText("expectViolationAt 2")).toHaveValue("AESEQ=2");
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toContain("#expectViolationAt AESEQ=2\n");
  });
});
describe("ScenarioEditor — grid keyboard — the O12 ledger: design B, the input holds the focus (PLAN-rule-editor-keyboard-ledger)", () => {
  // -- K1b: design B, the active cell's input holds the focus in navigation mode -------------------

  it("6B: in navigation mode the active input is the one Tab stop with its value selected; a composition starts an edit there", async () => {
    const { user, grid } = await openGrid();
    for (let i = 0; i < 20 && !grid.querySelector("tbody")!.contains(document.activeElement); i++)
      await user.tab();
    expectNav(grid, "USUBJID row 1");
    const body = grid.querySelector("tbody")!;
    expect(body.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    expect(inputOf(grid, "USUBJID row 1")).toHaveAttribute("tabindex", "0");
    for (const td of within(grid).getAllByRole("gridcell"))
      expect(td).not.toHaveAttribute("tabindex");
    // arrows move the focus between inputs, starting no edit and committing nothing on the blur
    await user.keyboard("{ArrowRight}{ArrowDown}");
    expectNav(grid, "AETERM row 2");
    expect(inputOf(grid, "AETERM row 2")).toHaveAttribute("tabindex", "0");
    expect(inputOf(grid, "USUBJID row 1")).toHaveAttribute("tabindex", "-1");
    await user.keyboard("{ArrowUp}");
    expectNav(grid, "AETERM row 1");
    expect(fake.engine.splices).toHaveLength(0);
    // an IME keystroke is left to the browser: no default prevented, no edit started by the key
    const input = inputOf(grid, "AETERM row 1");
    const ime = new KeyboardEvent("keydown", {
      key: "Process",
      keyCode: 229,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      input.dispatchEvent(ime);
    });
    expect(ime.defaultPrevented).toBe(false);
    expectNav(grid, "AETERM row 1");
    // the composition starts in the focused input: the cell edits, its value not written yet
    fireEvent.compositionStart(input, { data: "" });
    expectEditing(grid, "AETERM row 1");
    expect(input).toHaveValue("HEADACHE");
    // the composed text arrives as an input event and replaces the (selected) content
    fireEvent.change(input, { target: { value: "頭痛" } });
    fireEvent.compositionEnd(input, { data: "頭痛" });
    expect(input).toHaveValue("頭痛");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(fake.engine.splices[0].rows![0]).toEqual(["01-701-1015", "頭痛", "1"]);
  });

  it("6D: in navigation mode the input's own editing commands never change its value (RV-P22 L3)", async () => {
    const { grid } = await openGrid();
    act(() => cellOf(grid, "AETERM row 1").focus());
    const input = inputOf(grid, "AETERM row 1");
    // keyboard undo / redo are the grid's (nothing to undo yet), also on a non-Latin layout
    for (const init of [
      { key: "z", code: "KeyZ", ctrlKey: true },
      { key: "y", code: "KeyY", ctrlKey: true },
      { key: "Z", code: "KeyZ", metaKey: true, shiftKey: true },
      { key: "я", code: "KeyZ", ctrlKey: true },
    ]) {
      const ev = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
      act(() => {
        input.dispatchEvent(ev);
      });
      expect(ev.defaultPrevented).toBe(true);
    }
    // the browser's own undo / delete (context menu, macOS Ctrl+H / Ctrl+D) arrive as beforeinput
    for (const inputType of [
      "historyUndo",
      "historyRedo",
      "deleteContentBackward",
      "deleteByCut",
    ]) {
      const ev = new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true });
      act(() => {
        input.dispatchEvent(ev);
      });
      expect(ev.defaultPrevented).toBe(true);
    }
    expectNav(grid, "AETERM row 1");
    expect(input).toHaveValue("HEADACHE");
    // in edit mode they stay the input's
    fireEvent.keyDown(input, { key: "F2" });
    const undo = new KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    const del = new InputEvent("beforeinput", {
      inputType: "deleteContentBackward",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      input.dispatchEvent(undo);
      input.dispatchEvent(del);
    });
    expect(undo.defaultPrevented).toBe(false);
    expect(del.defaultPrevented).toBe(false);
    expect(fake.engine.splices).toHaveLength(0);
  });

  it("6E: an IME edit or an input event collapses the range (RV-P22 L4)", async () => {
    const { user, grid } = await openGrid(THREE);
    act(() => cellOf(grid, "USUBJID row 1").focus());
    await user.keyboard("{Shift>}{ArrowRight}{ArrowDown}{/Shift}");
    expect(selected(grid)).toHaveLength(4);
    fireEvent.compositionStart(inputOf(grid, "AETERM row 2"), { data: "" });
    expectEditing(grid, "AETERM row 2");
    expect(selected(grid)).toEqual(["AETERM row 2"]);
    await user.keyboard("{Escape}{Shift>}{ArrowUp}{/Shift}");
    expect(selected(grid)).toHaveLength(2);
    fireEvent.change(inputOf(grid, "AETERM row 1"), { target: { value: "DROPPED" } });
    expect(selected(grid)).toEqual(["AETERM row 1"]);
    expect(inputOf(grid, "AETERM row 1")).toHaveValue("DROPPED");
  });

  it("6C: focusing an input starts no edit; a plain click starts one with the cell's text", async () => {
    const { user, grid } = await openGrid();
    act(() => inputOf(grid, "AESEQ row 2").focus()); // as Tab into the grid does
    expect(inputOf(grid, "AESEQ row 2").closest("td")).toHaveAttribute("data-editing", "false");
    expect(inputOf(grid, "AESEQ row 2")).toHaveAttribute("tabindex", "0");
    act(() => inputOf(grid, "AESEQ row 2").blur());
    expect(fake.engine.splices).toHaveLength(0);
    await user.click(inputOf(grid, "AETERM row 1"));
    expectEditing(grid, "AETERM row 1");
    expect(inputOf(grid, "AETERM row 1")).toHaveValue("HEADACHE");
    await user.keyboard("{Escape}");
    expectNav(grid, "AETERM row 1");
    act(() => inputOf(grid, "AETERM row 1").blur());
    expect(fake.engine.splices).toHaveLength(0);
  });

  it("7: an IME keystroke on column 0 moves the focus to column 1's input at once; blocked, nothing starts", async () => {
    const { user, grid } = await openGrid();
    act(() => inputOf(grid, "USUBJID row 1").focus());
    await user.keyboard("{ArrowLeft}");
    expect(removeOf(grid, 1)).toHaveFocus();
    // read the focus in the same dispatch, after React's root listener and before act() flushes
    let seen: Element | null = null;
    const listener = () => {
      seen = document.activeElement;
    };
    document.addEventListener("keydown", listener);
    const ime = new KeyboardEvent("keydown", {
      key: "Process",
      keyCode: 229,
      bubbles: true,
      cancelable: true,
    });
    try {
      act(() => {
        removeOf(grid, 1).dispatchEvent(ime);
      });
    } finally {
      document.removeEventListener("keydown", listener);
    }
    expect(seen).toBe(inputOf(grid, "USUBJID row 1"));
    expect(ime.defaultPrevented).toBe(false);
    expectNav(grid, "USUBJID row 1");
    fireEvent.compositionStart(inputOf(grid, "USUBJID row 1"), { data: "" });
    expectEditing(grid, "USUBJID row 1");
    await user.keyboard("{Escape}");
    // blocked: the keystroke moves nothing and starts nothing
    const held = gate();
    fake.engine.holdSplice = held.promise;
    await user.keyboard("{ArrowRight}{Delete}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    act(() => removeOf(grid, 2).focus());
    act(() => {
      removeOf(grid, 2).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Process", keyCode: 229, bubbles: true }),
      );
    });
    expect(removeOf(grid, 2)).toHaveFocus();
    held.release();
    await settled();
    expect(fake.engine.splices).toHaveLength(1);
  });
});

describe("ScenarioEditor — grid keyboard — the O12 ledger: the range selection (PLAN-rule-editor-keyboard-ledger)", () => {
  // -- K2: the range selection model --------------------------------------------------------------

  it("10: Shift+arrows extend a range marked aria-selected; a plain arrow collapses it", async () => {
    const { user, grid } = await openGrid(THREE);
    expect(grid).toHaveAttribute("aria-multiselectable", "true");
    act(() => inputOf(grid, "USUBJID row 1").focus());
    expect(selected(grid)).toEqual(["USUBJID row 1"]);
    await user.keyboard("{Shift>}{ArrowRight}{ArrowDown}{/Shift}");
    expectNav(grid, "AETERM row 2");
    expect(selected(grid)).toEqual([
      "USUBJID row 1",
      "AETERM row 1",
      "USUBJID row 2",
      "AETERM row 2",
    ]);
    expect(grid.querySelectorAll('td[aria-selected="false"]')).toHaveLength(9 - 4);
    for (let r = 1; r <= 3; r++)
      expect(removeOf(grid, r).closest("td")).not.toHaveAttribute("aria-selected");
    await user.keyboard("{ArrowRight}");
    expectNav(grid, "AESEQ row 2");
    expect(selected(grid)).toEqual(["AESEQ row 2"]);
    expect(fake.engine.splices).toHaveLength(0);
  });

  it("11: Shift+← stops at column 1; Ctrl+Shift+End, Ctrl+A and Shift+click select, Shift+click starts no edit", async () => {
    const { user, grid } = await openGrid(THREE);
    act(() => inputOf(grid, "USUBJID row 2").focus());
    await user.keyboard("{Shift>}{ArrowLeft}{ArrowLeft}{/Shift}");
    expectNav(grid, "USUBJID row 2");
    expect(selected(grid)).toEqual(["USUBJID row 2"]);
    await user.keyboard("{Control>}{Shift>}{End}{/Shift}{/Control}");
    expectNav(grid, "AESEQ row 3");
    expect(selected(grid)).toHaveLength(6); // rows 2-3, all three columns
    await user.keyboard("{Control>}{Shift>}{Home}{/Shift}{/Control}");
    expect(selected(grid)).toEqual(["USUBJID row 1", "USUBJID row 2"]); // anchored at row 2
    await user.keyboard("{Shift>}{End}{/Shift}");
    expect(selected(grid)).toEqual(
      ["USUBJID row 1", "AETERM row 1", "AESEQ row 1"].concat([
        "USUBJID row 2",
        "AETERM row 2",
        "AESEQ row 2",
      ]),
    );
    await user.keyboard("{Escape}");
    expect(selected(grid)).toEqual(["AESEQ row 1"]);
    await user.keyboard("{Control>}a{/Control}");
    expect(selected(grid)).toHaveLength(9);
    await user.keyboard("{Home}");
    await user.keyboard("{Meta>}a{/Meta}");
    expect(selected(grid)).toHaveLength(9);
    // Shift+click: the rectangle from the active cell, in navigation mode
    act(() => inputOf(grid, "USUBJID row 1").focus());
    await user.keyboard("{ArrowRight}{ArrowLeft}"); // a plain move collapses
    await user.keyboard("{Shift>}");
    await user.click(inputOf(grid, "AETERM row 3"));
    await user.keyboard("{/Shift}");
    expectNav(grid, "AETERM row 3");
    expect(selected(grid)).toEqual([
      "USUBJID row 1",
      "AETERM row 1",
      "USUBJID row 2",
      "AETERM row 2",
      "USUBJID row 3",
      "AETERM row 3",
    ]);
    // a plain click collapses the range and edits
    await user.click(inputOf(grid, "AESEQ row 1"));
    expectEditing(grid, "AESEQ row 1");
    expect(selected(grid)).toEqual(["AESEQ row 1"]);
    expect(fake.engine.splices).toHaveLength(0);
  });

  it("12: Delete clears a range in one splice; while blocked it clears nothing", async () => {
    const { user, grid } = await openGrid(THREE);
    act(() => inputOf(grid, "AETERM row 2").focus());
    await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}{Delete}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(fake.engine.splices[0].rows).toEqual([
      ["01-701-1015", "HEADACHE", "1"],
      ["01-701-1016", ".", "."],
      ["01-701-1017", ".", "."],
    ]);
    await settled();
    // the range survives the re-parse
    expect(selected(gridAE())).toEqual([
      "AETERM row 2",
      "AESEQ row 2",
      "AETERM row 3",
      "AESEQ row 3",
    ]);
    expectNav(gridAE(), "AESEQ row 3");
    // blocked: a splice in flight
    const held = gate();
    fake.engine.holdSplice = held.promise;
    await user.keyboard("{Control>}a{/Control}{Delete}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(2));
    await user.keyboard("{Delete}{Backspace}");
    held.release();
    await settled();
    expect(fake.engine.splices).toHaveLength(2);
  });
});

describe("ScenarioEditor — grid keyboard — the O12 ledger: TSV copy / paste (PLAN-rule-editor-keyboard-ledger)", () => {
  // -- K2: copy / paste as TSV ---------------------------------------------------------------------

  const COPY = [
    "#!RuleTest",
    "#test X expect=violation",
    "dataset AE",
    "col USUBJID type=Char",
    "col AETERM type=Char",
    "col AESEQ type=Num",
    "---",
    'a | b"c | 1',
    "x\ty | .A | 2",
    "---",
    "",
  ].join("\n");

  function stubClipboard(secure: boolean) {
    const written: string[] = [];
    const clip = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const sec = Object.getOwnPropertyDescriptor(window, "isSecureContext");
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: (t: string) => (written.push(t), Promise.resolve()) },
      configurable: true,
    });
    Object.defineProperty(window, "isSecureContext", { value: secure, configurable: true });
    return {
      written,
      restore: () => {
        if (clip) Object.defineProperty(navigator, "clipboard", clip);
        else delete (navigator as { clipboard?: unknown }).clipboard;
        if (sec) Object.defineProperty(window, "isSecureContext", sec);
        else delete (window as { isSecureContext?: unknown }).isSecureContext;
      },
    };
  }

  it("13: Ctrl+C copies the range as TSV (quoted where needed), one cell as its field, column 0 as the row", async () => {
    const { user, grid } = await openGrid(COPY);
    const clip = stubClipboard(true);
    try {
      act(() => inputOf(grid, "USUBJID row 1").focus());
      await user.keyboard("{Shift>}{ArrowRight}{ArrowDown}{/Shift}");
      const input = inputOf(grid, "AETERM row 2");
      const copy = new KeyboardEvent("keydown", {
        key: "c",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        input.dispatchEvent(copy);
      });
      expect(copy.defaultPrevented).toBe(true);
      expect(clip.written).toEqual(['a\t"b""c"\r\n"x\ty"\t.A\r\n']);
      await user.keyboard("{ArrowRight}{Meta>}c{/Meta}");
      expect(clip.written.at(-1)).toBe("2\r\n");
      await user.keyboard("{Home}{ArrowLeft}{Control>}c{/Control}");
      expect(clip.written.at(-1)).toBe('"x\ty"\t.A\t2\r\n');
    } finally {
      clip.restore();
    }
    // the fallback without a secure context: a hidden textarea, then the focus is given back
    const fallback = stubClipboard(false);
    const exec = Object.getOwnPropertyDescriptor(document, "execCommand");
    let copied: string | null = null;
    Object.defineProperty(document, "execCommand", {
      value: (cmd: string) => {
        // what execCommand copies: the focused textarea's selection
        const ta = document.activeElement;
        if (cmd === "copy" && ta instanceof HTMLTextAreaElement)
          copied = ta.value.slice(ta.selectionStart, ta.selectionEnd);
        return true;
      },
      configurable: true,
    });
    try {
      act(() => inputOf(grid, "AETERM row 1").focus());
      await user.keyboard("{Control>}c{/Control}");
      // one cell is TSV too: quoted when it holds a quote; a textarea's value keeps line breaks as LF
      expect(copied).toBe('"b""c"\n');
      expect(fallback.written).toEqual([]);
      expect(document.querySelector("textarea")).toBeNull();
      expectNav(grid, "AETERM row 1");
    } finally {
      fallback.restore();
      if (exec) Object.defineProperty(document, "execCommand", exec);
      else delete (document as { execCommand?: unknown }).execCommand;
    }
    // the browser's Edit → Copy (the copy event) carries the same text
    const data = new Map<string, string>();
    fireEvent.copy(inputOf(grid, "AETERM row 1"), {
      clipboardData: { setData: (t: string, v: string) => data.set(t, v) },
    });
    expect(data.get("text/plain")).toBe('"b""c"\r\n');
    expect(fake.engine.splices).toHaveLength(0);
  });

  it("14: a TSV paste is one splice from the anchor, and the pasted block becomes the selection", async () => {
    const { grid } = await openGrid(THREE);
    act(() => inputOf(grid, "AETERM row 1").focus());
    paste(inputOf(grid, "AETERM row 1"), "A\tB\r\nC\tD\r\n");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(fake.engine.splices[0].rows).toEqual([
      ["01-701-1015", "A", "B"],
      ["01-701-1016", "C", "D"],
      ["01-701-1017", "NAUSEA", "3"],
    ]);
    await settled();
    const g = gridAE();
    expect(selected(g)).toEqual(["AETERM row 1", "AESEQ row 1", "AETERM row 2", "AESEQ row 2"]);
    expectNav(g, "AETERM row 1");
    // the same block again changes nothing: no splice
    paste(inputOf(g, "AETERM row 1"), "A\tB\nC\tD");
    await settled();
    expect(fake.engine.splices).toHaveLength(1);
    expect(selected(gridAE())).toHaveLength(4);
  });

  it("14b: with a range selected the paste is anchored at its top-left", async () => {
    const { user, grid } = await openGrid(THREE);
    act(() => inputOf(grid, "AESEQ row 3").focus());
    await user.keyboard("{Shift>}{ArrowUp}{ArrowLeft}{/Shift}");
    paste(inputOf(grid, "AETERM row 2"), "P\tQ");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(fake.engine.splices[0].rows![1]).toEqual(["01-701-1016", "P", "Q"]);
    expect(fake.engine.splices[0].rows![2]).toEqual(["01-701-1017", "NAUSEA", "3"]);
  });

  it("15: a paste wider than the grid is refused whole on the alert line; rows past the end are appended", async () => {
    const { grid } = await openGrid();
    act(() => inputOf(grid, "AETERM row 1").focus());
    paste(inputOf(grid, "AETERM row 1"), "a\tb\tc");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not written: the pasted block is 3 columns wide; from AETERM there are 2",
    );
    expect(fake.engine.splices).toHaveLength(0);
    act(() => inputOf(grid, "AESEQ row 2").focus());
    paste(inputOf(grid, "AESEQ row 2"), "7\n8\n");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(fake.engine.splices[0].rows).toEqual([
      ["01-701-1015", "HEADACHE", "1"],
      ["01-701-1016", ".", "7"],
      [".", ".", "8"],
    ]);
  });

  it("16: quoted TSV fields keep their tabs and doubled quotes", async () => {
    const { grid } = await openGrid();
    act(() => inputOf(grid, "USUBJID row 1").focus());
    paste(inputOf(grid, "USUBJID row 1"), '"a\tb"\tc\r\n"x""y"\tz\r\n');
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(fake.engine.splices[0].rows).toEqual([
      ["a\tb", "c", "1"],
      ['x"y', "z", "2"],
    ]);
    // a raw cell starting with a quote but not closed by one is literal (RV-P22 L2)
    await settled();
    paste(inputOf(gridAE(), "USUBJID row 1"), 'x\t"abc\r\ny\tz\r\n');
    await waitFor(() => expect(fake.engine.splices).toHaveLength(2));
    expect(fake.engine.splices[1].rows).toEqual([
      ["x", '"abc', "1"],
      ["y", "z", "2"],
    ]);
  });

  it("17, 19: a ragged block, or a cell holding a line break, is refused whole", async () => {
    const { grid } = await openGrid();
    act(() => inputOf(grid, "USUBJID row 1").focus());
    paste(inputOf(grid, "USUBJID row 1"), "a\tb\r\nc\r\n");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not written: the pasted rows have 2, 1 cells — paste a rectangular block",
    );
    paste(inputOf(grid, "USUBJID row 1"), 'p\tq\r\nr\t"s\nt"\r\n');
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Not written: a cell cannot hold a line break (row 2, column 2)",
      ),
    );
    paste(inputOf(grid, "USUBJID row 1"), '"s\r\nt"');
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Not written: a cell cannot hold a line break (row 1, column 1)",
      ),
    );
    expect(fake.engine.splices).toHaveLength(0);
    // refused whole: nothing started, the cell still navigates
    expect(inputOf(grid, "USUBJID row 1")).toHaveFocus();
    expect(cellOf(grid, "USUBJID row 1").closest("td")).toHaveAttribute("data-editing", "false");
  });

  it("18, 19b, 21: a one-cell clipboard starts an edit with the parsed value; an unclosed quote is literal", async () => {
    const { user, grid } = await openGrid();
    act(() => inputOf(grid, "AETERM row 1").focus());
    paste(inputOf(grid, "AETERM row 1"), "value\r\n"); // Excel's single-cell copy
    expectEditing(grid, "AETERM row 1");
    expect(inputOf(grid, "AETERM row 1")).toHaveValue("value");
    await user.keyboard("{Escape}");
    paste(inputOf(grid, "AETERM row 1"), '"a""b"\r\n'); // a quoted single cell
    expect(inputOf(grid, "AETERM row 1")).toHaveValue('a"b');
    await user.keyboard("{Escape}");
    paste(inputOf(grid, "AETERM row 1"), '"unterminated'); // no closing quote: literal (RV-P22 L2)
    expect(inputOf(grid, "AETERM row 1")).toHaveValue('"unterminated');
    await user.keyboard("{Escape}");
    expect(fake.engine.splices).toHaveLength(0);
    // blocked: a paste starts nothing
    const held = gate();
    fake.engine.holdSplice = held.promise;
    await user.keyboard("{ArrowRight}{Delete}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    paste(inputOf(grid, "AESEQ row 1"), "Z");
    paste(inputOf(grid, "AESEQ row 1"), "Z\tY\r\nX\tW");
    expect(inputOf(grid, "AESEQ row 1").closest("td")).toHaveAttribute("data-editing", "false");
    held.release();
    await settled();
    expect(fake.engine.splices).toHaveLength(1);
  });

  it("20: an accepted clear or paste clears a refusal before its splice; a splice's success clears it too", async () => {
    const { user, grid } = await openGrid();
    act(() => inputOf(grid, "USUBJID row 1").focus());
    paste(inputOf(grid, "USUBJID row 1"), "a\tb\r\nc\r\n");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    const held = gate();
    fake.engine.holdSplice = held.promise;
    await user.keyboard("{Delete}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(screen.queryByRole("alert")).toBeNull(); // cleared before the splice answered
    held.release();
    await settled();
    paste(inputOf(gridAE(), "USUBJID row 1"), "a\tb\tc\td");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    paste(inputOf(gridAE(), "USUBJID row 1"), "k\tl");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(2));
    await settled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("23: Ctrl/Meta+X and the browser's cut copy the selection as TSV and clear it in one splice (RV-P22 L3)", async () => {
    const { user, grid } = await openGrid(COPY);
    const clip = stubClipboard(true);
    try {
      act(() => cellOf(grid, "USUBJID row 1").focus());
      await user.keyboard("{Shift>}{ArrowRight}{/Shift}{Control>}x{/Control}");
      expect(clip.written).toEqual(['a\t"b""c"\r\n']);
      await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
      expect(fake.engine.splices[0].rows![0]).toEqual([".", ".", "1"]);
      await settled();
      // a non-Latin layout: the key is localised, the code is not
      const ev = new KeyboardEvent("keydown", {
        key: "ч",
        code: "KeyX",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      await user.keyboard("{ArrowDown}{ArrowRight}"); // a plain move collapses the range
      expectNav(gridAE(), "AESEQ row 2");
      act(() => {
        inputOf(gridAE(), "AESEQ row 2").dispatchEvent(ev);
      });
      expect(ev.defaultPrevented).toBe(true);
      expect(clip.written.at(-1)).toBe("2\r\n");
      await waitFor(() => expect(fake.engine.splices).toHaveLength(2));
      await settled();
    } finally {
      clip.restore();
    }
    // the Edit menu's / context menu's cut, at the active cell
    await user.keyboard("{Home}");
    expectNav(gridAE(), "USUBJID row 2");
    const data = new Map<string, string>();
    fireEvent.cut(inputOf(gridAE(), "USUBJID row 2"), {
      clipboardData: { setData: (t: string, v: string) => data.set(t, v) },
    });
    expect(data.get("text/plain")).toBe('"x\ty"\r\n');
    await waitFor(() => expect(fake.engine.splices).toHaveLength(3));
    expect(fake.engine.splices[2].rows![1]).toEqual([".", ".A", "."]);
    // blocked: a cut neither copies nor clears
    await settled();
    const held = gate();
    fake.engine.holdSplice = held.promise;
    act(() => cellOf(gridAE(), "AETERM row 2").focus());
    await user.keyboard("{Delete}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(4));
    data.clear();
    fireEvent.cut(inputOf(gridAE(), "AETERM row 2"), {
      clipboardData: { setData: (t: string, v: string) => data.set(t, v) },
    });
    expect(data.size).toBe(0);
    held.release();
    await settled();
    expect(fake.engine.splices).toHaveLength(4);
  });

  it("24: a refused copy is reported, and the focus is given back only by the synchronous fallback (RV-P22 L6)", async () => {
    const { user, grid } = await openGrid(COPY);
    // the async API refuses: reported, no late execCommand outside the user activation
    const clip = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const sec = Object.getOwnPropertyDescriptor(window, "isSecureContext");
    const exec = Object.getOwnPropertyDescriptor(document, "execCommand");
    let execCalls = 0;
    let execAnswer = true;
    Object.defineProperty(document, "execCommand", {
      value: () => (execCalls++, execAnswer),
      configurable: true,
    });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: () => Promise.reject(new Error("NotAllowedError")) },
      configurable: true,
    });
    Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
    try {
      act(() => cellOf(grid, "AETERM row 1").focus());
      await user.keyboard("{Control>}c{/Control}");
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Not written: could not copy — the browser refused the clipboard",
      );
      expect(execCalls).toBe(0);
      expectNav(grid, "AETERM row 1");
      // the synchronous fallback refuses too: reported, the focus back on the active cell
      Object.defineProperty(window, "isSecureContext", { value: false, configurable: true });
      execAnswer = false;
      await user.keyboard("{ArrowDown}{Control>}c{/Control}");
      expect(execCalls).toBe(1);
      expect(screen.getByRole("alert")).toHaveTextContent("could not copy");
      expect(document.querySelector("textarea")).toBeNull();
      expectNav(grid, "AETERM row 2");
    } finally {
      if (clip) Object.defineProperty(navigator, "clipboard", clip);
      else delete (navigator as { clipboard?: unknown }).clipboard;
      if (sec) Object.defineProperty(window, "isSecureContext", sec);
      else delete (window as { isSecureContext?: unknown }).isSecureContext;
      if (exec) Object.defineProperty(document, "execCommand", exec);
      else delete (document as { execCommand?: unknown }).execCommand;
    }
  });
});

describe("ScenarioEditor — grid keyboard — the O12 ledger: one-step undo of a grid splice (RV-P22 M1)", () => {
  it("22: Ctrl/Meta+Z in navigation mode undoes the last grid splice, Ctrl/Meta+Y or Shift+Z redoes it — one step", async () => {
    const { user, grid, onChange } = await openGrid(THREE);
    act(() => cellOf(grid, "AETERM row 1").focus());
    await user.keyboard("{Control>}a{/Control}{Delete}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    await settled();
    const cleared = onChange.mock.calls.at(-1)![0] as string;
    expect(inputOf(gridAE(), "AETERM row 1")).toHaveValue(".");
    await user.keyboard("{Control>}z{/Control}");
    expect(onChange.mock.calls.at(-1)![0]).toBe(THREE); // the text before the splice, byte for byte
    await settled();
    expect(inputOf(gridAE(), "AETERM row 1")).toHaveValue("HEADACHE");
    expect(fake.engine.splices).toHaveLength(1); // an undo writes the text back: no splice
    // one step: a second undo changes nothing
    const calls = onChange.mock.calls.length;
    await user.keyboard("{Control>}z{/Control}");
    expect(onChange.mock.calls).toHaveLength(calls);
    await user.keyboard("{Control>}y{/Control}");
    expect(onChange.mock.calls.at(-1)![0]).toBe(cleared);
    await settled();
    await user.keyboard("{Meta>}z{/Meta}");
    expect(onChange.mock.calls.at(-1)![0]).toBe(THREE);
    await settled();
    await user.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
    expect(onChange.mock.calls.at(-1)![0]).toBe(cleared);
    await settled();
    expect(inputOf(gridAE(), "AETERM row 1")).toHaveValue(".");
    expect(fake.engine.splices).toHaveLength(1);
  });

  it("22b: no undo once the text changed after the grid edit, nor while a splice is in flight", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<PokeHarness initial={tab().content} onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "Grid" }));
    const grid = await screen.findByRole("grid", { name: "grid AE" });
    act(() => cellOf(grid, "AETERM row 1").focus());
    await user.keyboard("{Delete}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    await settled();
    await user.click(screen.getByRole("button", { name: "poke" })); // a write from elsewhere
    await settled();
    const poked = onChange.mock.calls.at(-1)![0] as string;
    act(() => cellOf(gridAE(), "AETERM row 1").focus());
    await user.keyboard("{Control>}z{/Control}");
    expect(onChange.mock.calls.at(-1)![0]).toBe(poked);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Not written: nothing to undo — the text changed after the last grid edit",
    );
    // blocked: a splice in flight takes no undo
    const held = gate();
    fake.engine.holdSplice = held.promise;
    await user.keyboard("{ArrowRight}{Delete}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(2));
    const calls = onChange.mock.calls.length;
    await user.keyboard("{Control>}z{/Control}");
    expect(onChange.mock.calls).toHaveLength(calls);
    held.release();
    await settled();
  });
});

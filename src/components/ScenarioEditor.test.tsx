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
    await user.clear(cell);
    await user.type(cell, "NAUSEA");
    await user.tab(); // commits AETERM, moves to AESEQ
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByText(/Re-reading the text|Writing the grid/)).toBeNull(),
    );
    const next = within(screen.getByRole("grid", { name: "grid AE" })).getByLabelText(
      "AESEQ row 1",
    );
    // RX2: Tab committed and moved the active cell; the focus sits on its gridcell
    expect(next.closest("td")).toHaveFocus();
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
    expect(cell).not.toHaveFocus();
    act(() => cell.blur());
    expect(fake.engine.splices).toHaveLength(0);
    // a fresh edit after Escape starts from the cell's value and commits what is shown
    await user.click(cell);
    await user.keyboard("2{Enter}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(fake.engine.splices[0].rows![0]).toEqual(["01-701-1015", "HEADACHE", "12"]);
  });
});

describe("ScenarioEditor — grid keyboard (PLAN-feature-rule-editor-extras RX2)", () => {
  /** The `<td>` gridcell of the input labelled `label`. */
  function cellOf(grid: HTMLElement, label: string): HTMLElement {
    return within(grid).getByLabelText(label).closest("td") as HTMLElement;
  }

  /** Column 0's focusable element: the row's remove button. */
  function removeOf(grid: HTMLElement, row: number): HTMLElement {
    return within(grid).getByLabelText(`remove row ${row}`);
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

  it("is an ARIA grid: one tab stop among its cells, a named row-header column, unique labels", async () => {
    const { grid } = await openGrid();
    const cells = within(grid).getAllByRole("gridcell");
    expect(cells).toHaveLength(2 * 4); // two rows: the remove cell + three data cells
    const body = grid.querySelector("tbody")!;
    expect(body.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    expect(cellOf(grid, "USUBJID row 1")).toHaveAttribute("tabindex", "0");
    // RV-O12-M-B L6: no selection model, so no aria-selected; the column-0 header is named
    expect(grid.querySelector("[aria-selected]")).toBeNull();
    expect(within(grid).getByRole("columnheader", { name: "row actions" })).toBeInTheDocument();
    // the td repeats no label: the input's label stays unique
    expect(within(grid).getAllByLabelText("AESEQ row 1")).toHaveLength(1);
    for (const input of within(grid).getAllByRole("textbox"))
      expect(input).toHaveAttribute("tabindex", "-1");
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
    expect(cellOf(grid, "USUBJID row 1")).toHaveFocus();
    await user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(cellOf(grid, "AESEQ row 1")).toHaveFocus(); // clamped at the last column
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(cellOf(grid, "AESEQ row 2")).toHaveFocus(); // clamped at the last row
    await user.keyboard("{Home}");
    expect(cellOf(grid, "USUBJID row 2")).toHaveFocus(); // the first DATA cell
    await user.keyboard("{ArrowLeft}");
    expect(removeOf(grid, 2)).toHaveFocus(); // column 0: the focus is on its button
    expect(removeOf(grid, 2)).toHaveAttribute("tabindex", "0");
    await user.keyboard("{End}");
    expect(cellOf(grid, "AESEQ row 2")).toHaveFocus();
    await user.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}");
    expect(cellOf(grid, "AESEQ row 1")).toHaveFocus();
    expect(fake.engine.splices).toHaveLength(0);
  });

  it("walks the data cells with Tab / Shift+Tab, skipping column 0, and leaves past either end", async () => {
    const { user, grid } = await openGrid();
    act(() => cellOf(grid, "AESEQ row 1").focus());
    await user.tab();
    expect(cellOf(grid, "USUBJID row 2")).toHaveFocus(); // wrapped past the remove cell
    await user.tab({ shift: true });
    expect(cellOf(grid, "AESEQ row 1")).toHaveFocus();
    // from the remove cell (reached with ←) Tab goes to the row's first data cell
    act(() => cellOf(grid, "USUBJID row 2").focus());
    await user.keyboard("{ArrowLeft}");
    await user.tab();
    expect(cellOf(grid, "USUBJID row 2")).toHaveFocus();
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
    expect(cellOf(screen.getByRole("grid", { name: "grid AE" }), "AETERM row 2")).toHaveFocus();
    await user.keyboard("X");
    expect(
      within(screen.getByRole("grid", { name: "grid AE" })).getByLabelText("AETERM row 2"),
    ).toHaveValue("X");
    await user.keyboard("{ArrowUp}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(2));
    expect(fake.engine.splices[1].rows![1]).toEqual(["01-701-1016", "X", "2"]);
    await settled();
    const g = screen.getByRole("grid", { name: "grid AE" });
    expect(cellOf(g, "AETERM row 1")).toHaveFocus();
    await user.keyboard("{F2}7{Escape}");
    expect(cellOf(g, "AETERM row 1")).toHaveFocus();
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
    expect(cell).toHaveFocus();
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
    expect(cellOf(screen.getByRole("grid", { name: "grid AE" }), "AESEQ row 1")).toHaveFocus();
  });

  it("refuses to start an edit while a splice is in flight, but still moves (C6)", async () => {
    const { user, grid } = await openGrid();
    const held = gate();
    fake.engine.holdSplice = held.promise;
    act(() => cellOf(grid, "AETERM row 1").focus());
    await user.keyboard("Q{Enter}");
    await waitFor(() => expect(fake.engine.splices).toHaveLength(1));
    expect(await screen.findByText("Writing the grid edit…")).toBeInTheDocument();
    expect(cellOf(grid, "AETERM row 2")).toHaveFocus();
    await user.keyboard("W{Enter}{F2}");
    expect(within(grid).getByLabelText("AETERM row 2")).toHaveValue(".");
    expect(within(grid).getByLabelText("AETERM row 2")).not.toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(cellOf(grid, "AESEQ row 2")).toHaveFocus();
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
    expect(cellOf(grid, "USUBJID row 2")).toHaveFocus();
    expect(fake.engine.splices).toHaveLength(0);
  });
});

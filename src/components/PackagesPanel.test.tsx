import { describe, expect, it, vi, type Mock } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../test/renderWithProviders";
import { fake } from "../test/handlers";
import type { ProblemError } from "../api/client";
import { byFamily, PackagesPanel } from "./PackagesPanel";

// PLAN-feature-rule-editor-packaging P4: the Packages panel beside the Explorer.

function panel(
  canWrite = true,
  onAuthLost: Mock<(p: ProblemError, retry: () => void) => boolean> = vi.fn(() => false),
) {
  const props = {
    reloadKey: 0,
    canWrite,
    onNewRule: vi.fn(),
    onAddRules: vi.fn(),
    onWritten: vi.fn(),
    onAuthLost,
  };
  const view = renderWithProviders(<PackagesPanel {...props} />);
  return { ...props, props, rerender: view.rerender };
}

describe("byFamily", () => {
  it("groups in the server's order", () => {
    expect(
      byFamily([
        { family: "A", file: "1" },
        { family: "B", file: "2" },
        { family: "A", file: "3" },
      ]).map(([f, ps]) => [f, ps.map((p) => p.file)]),
    ).toEqual([
      ["A", ["1", "3"]],
      ["B", ["2"]],
    ]);
  });
});

describe("PackagesPanel", () => {
  it("lists the packages by family with rule counts, declared standards and markers", async () => {
    panel();
    const cdisc = await screen.findByLabelText("package rules-cdisc-sdtmig-3-4.json");
    expect(within(cdisc).getByText("SDTMIG 3.4")).toBeInTheDocument();
    expect(within(cdisc).getByText("12 rules")).toBeInTheDocument();
    expect(within(cdisc).getByText("sdtmig/3-4")).toBeInTheDocument();
    expect(within(cdisc).queryByText("not released")).not.toBeInTheDocument();
    expect(within(cdisc).queryByText("uncommitted")).not.toBeInTheDocument();
    const draft = screen.getByLabelText("package rules-draft-sdtmig-3-4.json");
    expect(within(draft).getByText("not released")).toBeInTheDocument();
    expect(within(draft).getByText("uncommitted")).toBeInTheDocument();
    const fda = screen.getByLabelText("package rules-fda-adamig-1-3.json");
    expect(within(fda).getByText("1 rule")).toBeInTheDocument();
    expect(within(fda).getByText("adam/adamig-1-3, sdtmig/3-4 (companion)")).toBeInTheDocument();
    for (const family of ["CDISC", "DRAFT", "FDA"]) {
      expect(screen.getByText(family)).toBeInTheDocument();
    }
    expect(fake.packageReads).toBe(1);
  });

  it("offers the wizard and the per-package rule actions in edit mode", async () => {
    const user = userEvent.setup();
    const { onNewRule, onAddRules } = panel();
    const wizard = await screen.findByRole("button", { name: "New package" });
    await waitFor(() => expect(wizard).toBeEnabled());
    await user.click(screen.getByLabelText("actions for rules-fda-adamig-1-3.json"));
    await user.click(await screen.findByRole("menuitem", { name: "New rule in this package" }));
    expect(onNewRule).toHaveBeenCalledWith({ family: "FDA", standard: "ADaMIG", version: "1.3" });
    await user.click(screen.getByLabelText("actions for rules-cdisc-sdtmig-3-4.json"));
    await user.click(await screen.findByRole("menuitem", { name: "Add existing rules…" }));
    expect(onAddRules).toHaveBeenCalledWith({
      family: "CDISC",
      standard: "SDTMIG",
      version: "3.4",
    });
  });

  it("read-only: no wizard and no rule actions, but the export stays", async () => {
    const user = userEvent.setup();
    panel(false);
    await screen.findByLabelText("package rules-cdisc-sdtmig-3-4.json");
    expect(screen.queryByRole("button", { name: "New package" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export…" })).toBeEnabled();
    await user.click(screen.getByLabelText("actions for rules-cdisc-sdtmig-3-4.json"));
    expect(await screen.findByRole("menuitem", { name: "Export…" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /New rule/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Add existing/ })).not.toBeInTheDocument();
    // the row's Export opens the dialog with that package selected
    await user.click(screen.getByRole("menuitem", { name: "Export…" }));
    const dialog = await screen.findByRole("dialog", { name: "Export packages" });
    expect(within(dialog).getByLabelText("rules-cdisc-sdtmig-3-4.json (12 rules)")).toBeChecked();
    expect(within(dialog).getByText("1 of 3 selected")).toBeInTheDocument();
  });

  it("an empty view says so, and the export is disabled", async () => {
    fake.packages = [];
    panel();
    expect(await screen.findByText(/no rule of this view names a standard/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export…" })).toBeDisabled();
  });

  it("shows why package-standards.json cannot be read", async () => {
    fake.standardsProblem = "line 3: unexpected token";
    panel();
    expect(await screen.findByText("line 3: unexpected token")).toBeInTheDocument();
  });

  it("a failed read is worded by its code; the reload reads again", async () => {
    const user = userEvent.setup();
    fake.nextPackagesProblem = { status: 503, code: "WORKSPACE_BUSY" };
    panel();
    expect(await screen.findByText(/The workspace is busy/)).toBeInTheDocument();
    await user.click(screen.getByLabelText("Reload the packages"));
    expect(await screen.findByLabelText("package rules-cdisc-sdtmig-3-4.json")).toBeInTheDocument();
    expect(screen.queryByText(/The workspace is busy/)).not.toBeInTheDocument();
    expect(fake.packageReads).toBe(2);
  });

  it("a lost session goes to the shell, whose retry reads again", async () => {
    fake.nextPackagesProblem = { status: 401, code: "SESSION_EVICTED" };
    let retry: (() => void) | null = null;
    const onAuthLost = vi.fn((_p: ProblemError, r: () => void) => {
      retry = r;
      return true;
    });
    panel(true, onAuthLost);
    await waitFor(() => expect(onAuthLost).toHaveBeenCalledTimes(1));
    expect(onAuthLost.mock.calls[0][0]).toMatchObject({ code: "SESSION_EVICTED" });
    // the shell took it: the panel says nothing of its own
    expect(screen.queryByText(/session ended/i)).not.toBeInTheDocument();
    retry!();
    expect(await screen.findByLabelText("package rules-cdisc-sdtmig-3-4.json")).toBeInTheDocument();
  });

  it("reloads when its key changes", async () => {
    const { rerender, props } = panel();
    await screen.findByLabelText("package rules-cdisc-sdtmig-3-4.json");
    fake.packages = fake.packages.slice(1);
    rerender(<PackagesPanel {...props} reloadKey={1} />);
    await waitFor(() =>
      expect(screen.queryByLabelText("package rules-cdisc-sdtmig-3-4.json")).toBeNull(),
    );
    expect(fake.packageReads).toBe(2);
  });
});

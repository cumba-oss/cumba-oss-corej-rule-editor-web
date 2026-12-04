import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../test/renderWithProviders";
import { fake } from "../test/handlers";
import type { ProblemError } from "../api/client";
import { ExportDialog } from "./ExportDialog";

// PLAN-feature-rule-editor-packaging P4: the Export dialog — selection, the DRAFT switch, the
// zip downloaded beside its report, the refusals worded by their code.

const created: Blob[] = [];
const createObjectURL = vi.fn((b: Blob) => {
  created.push(b);
  return `blob:zip-${created.length}`;
});
const revokeObjectURL = vi.fn();
const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };

beforeEach(() => {
  created.length = 0;
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  // jsdom has no object URLs
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
});
afterEach(() => {
  URL.createObjectURL = original.create;
  URL.revokeObjectURL = original.revoke;
});

function dialog(
  selected: string[] = [],
  onAuthLost: (p: ProblemError, retry: () => void) => boolean = () => false,
) {
  const props = {
    selected,
    packages: fake.packages,
    onClose: vi.fn(),
    onAuthLost: vi.fn(onAuthLost),
  };
  const view = renderWithProviders(<ExportDialog {...props} />);
  return { props, view };
}

const CDISC = "rules-cdisc-sdtmig-3-4.json (12 rules)";
const DRAFT = "rules-draft-sdtmig-3-4.json (2 rules) · not released";

describe("ExportDialog", () => {
  it("exports the selection, shows the report header and downloads the blob", async () => {
    const user = userEvent.setup();
    dialog();
    expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
    await user.click(screen.getByLabelText(CDISC));
    await user.click(screen.getByLabelText(DRAFT));
    expect(screen.getByText("2 of 3 selected")).toBeInTheDocument();
    // the release shape leaves the DRAFT package out, and says so before the export
    expect(screen.getByText(/1 selected package is not released/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Export" }));
    expect(await screen.findByText("Export ready")).toBeInTheDocument();
    expect(screen.getByText("1 package, 12 rules in rules-feature-x-aaaa111.zip.")).toBeVisible();
    expect(
      screen.getByText("Left out (not released): rules-draft-sdtmig-3-4.json"),
    ).toBeInTheDocument();
    const download = screen.getByRole("link", { name: "Download rules-feature-x-aaaa111.zip" });
    expect(download).toHaveAttribute("href", "blob:zip-1");
    expect(download).toHaveAttribute("download", "rules-feature-x-aaaa111.zip");
    expect(created).toHaveLength(1);
    expect(created[0].size).toBe(4);
    expect(fake.exports).toEqual([
      {
        packages: [
          { family: "CDISC", standard: "SDTMIG", version: "3.4" },
          { family: "DRAFT", standard: "SDTMIG", version: "3.4" },
        ],
        includeDraft: false,
      },
    ]);
  });

  it("the DRAFT switch sends includeDraft; a new export frees the previous zip", async () => {
    const user = userEvent.setup();
    const { view } = dialog(["rules-draft-sdtmig-3-4.json"]);
    expect(screen.getByLabelText(DRAFT)).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Export" }));
    await screen.findByText("Export ready");
    await user.click(screen.getByRole("switch", { name: /Include DRAFT packages/ }));
    expect(screen.queryByText(/not released: the release shape/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Export" }));
    await waitFor(() =>
      expect(screen.getByRole("link", { name: /Download/ })).toHaveAttribute("href", "blob:zip-2"),
    );
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:zip-1");
    expect(fake.exports.map((e) => e.includeDraft)).toEqual([false, true]);
    expect(screen.getByText("1 package, 2 rules in rules-feature-x-aaaa111.zip.")).toBeVisible();
    view.unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:zip-2");
  });

  it("names the parked rules and the load errors of the report, with the counts beyond the list", async () => {
    const user = userEvent.setup();
    fake.exportReport = {
      packages: 1,
      rules: 12,
      excluded: [],
      excludedCount: 0,
      parked: ["CDISC-P1", "CDISC-P2"],
      parkedCount: 52,
      loadErrors: ["CDISC-L1"],
      loadErrorCount: 1,
    };
    dialog(["rules-cdisc-sdtmig-3-4.json"]);
    await user.click(screen.getByRole("button", { name: "Export" }));
    expect(
      await screen.findByText(
        "Parked rules (not executable, in no package): CDISC-P1, CDISC-P2 … and 50 more",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/load error of their own .*: CDISC-L1$/)).toBeInTheDocument();
  });

  it("names the left-out packages with their exact count beyond the capped list", async () => {
    const user = userEvent.setup();
    fake.exportReport = {
      packages: 1,
      rules: 12,
      excluded: ["rules-draft-a-1.json", "rules-draft-b-1.json"],
      excludedCount: 7,
      parked: [],
      parkedCount: 0,
      loadErrors: [],
      loadErrorCount: 0,
    };
    dialog(["rules-cdisc-sdtmig-3-4.json"]);
    await user.click(screen.getByRole("button", { name: "Export" }));
    expect(
      await screen.findByText(
        "Left out (not released): rules-draft-a-1.json, rules-draft-b-1.json … and 5 more",
      ),
    ).toBeInTheDocument();
  });

  it("a rule filed under another family's directory is refused with what to do", async () => {
    const user = userEvent.setup();
    fake.nextPackagesProblem = {
      status: 400,
      code: "PACKAGE_INVALID",
      detail: "the export is refused: 1 problem the corpus build would fail on",
      extra: {
        problems: [
          {
            code: "FAMILY_DIRECTORY",
            ruleId: "FDA-X1",
            file: "rules-src/checks/CDISC/FDA-X1.yaml",
            message: "moved",
          },
        ],
      },
    };
    dialog(["rules-cdisc-sdtmig-3-4.json"]);
    await user.click(screen.getByRole("button", { name: "Export" }));
    const list = await screen.findByRole("list", { name: "export problems" });
    expect(within(list).getByRole("listitem").textContent).toBe(
      "[FAMILY_DIRECTORY] FDA-X1 · rules-src/checks/CDISC/FDA-X1.yaml: moved " +
        "The export copies only the selected families' directories, so a rule is exported only from its own family's directory.",
    );
  });

  it("Select all and Clear", async () => {
    const user = userEvent.setup();
    dialog();
    await user.click(screen.getByRole("button", { name: "Select all" }));
    expect(screen.getByText("3 of 3 selected")).toBeInTheDocument();
    await user.click(screen.getByLabelText(CDISC));
    expect(screen.getByText("2 of 3 selected")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByText("0 of 3 selected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
  });

  it("a refused export lists every problem and offers no download", async () => {
    const user = userEvent.setup();
    fake.nextPackagesProblem = {
      status: 400,
      code: "PACKAGE_INVALID",
      detail: "the export is refused: 2 problems the corpus build would fail on",
      extra: {
        problems: [
          {
            code: "INCOMPLETE_STANDARDS",
            ruleId: "CDISC-CG0270",
            file: null,
            message: "a Standards entry names no version",
          },
          {
            code: "LOAD_FAILED",
            ruleId: null,
            file: "rules-cdisc-sdtmig-3-4.json",
            message: "the engine cannot load the package",
          },
        ],
        excluded: ["rules-draft-sdtmig-3-4.json"],
        parked: { "CDISC-P9": ["rules-cdisc-sdtmig-3-4.json"] },
        loadErrors: [{ code: "LOAD", ruleId: "CDISC-L2", file: null, message: "bad expr" }],
      },
    };
    dialog(["rules-cdisc-sdtmig-3-4.json"]);
    await user.click(screen.getByRole("button", { name: "Export" }));
    expect(await screen.findByText("The export is refused")).toBeInTheDocument();
    expect(screen.getByText(/2 problems the corpus build would fail on/)).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "export problems" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((i) => i.textContent),
    ).toEqual([
      "[INCOMPLETE_STANDARDS] CDISC-CG0270: a Standards entry names no version",
      "[LOAD_FAILED] rules-cdisc-sdtmig-3-4.json: the engine cannot load the package",
    ]);
    expect(screen.getByText("Left out (not released): rules-draft-sdtmig-3-4.json")).toBeVisible();
    expect(
      screen.getByText("Parked rules (not executable, in no package): CDISC-P9"),
    ).toBeInTheDocument();
    expect(screen.getByText("Rules with a load error of their own: CDISC-L2")).toBeVisible();
    expect(screen.queryByRole("link", { name: /Download/ })).not.toBeInTheDocument();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("words RUN_BUSY, EXPORT_ABORTED, RUN_IN_PROGRESS and RATE_LIMITED by their code", async () => {
    const user = userEvent.setup();
    dialog(["rules-cdisc-sdtmig-3-4.json"]);
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ status: 503, code: "RUN_BUSY" }, /Every run slot of the server is busy/],
      [
        { status: 503, code: "EXPORT_ABORTED", extra: { reason: "TIMEOUT" } },
        /did not finish: it ran past the server's run time limit/,
      ],
      [
        { status: 503, code: "EXPORT_ABORTED", extra: { reason: "TOO_LARGE" } },
        /past the server's size limit/,
      ],
      [{ status: 409, code: "RUN_IN_PROGRESS" }, /A run or an export of yours is still/],
      [{ status: 429, code: "RATE_LIMITED" }, /Wait a minute, or log in/],
    ];
    for (const [p, text] of cases) {
      fake.nextPackagesProblem = p as typeof fake.nextPackagesProblem;
      await user.click(screen.getByRole("button", { name: "Export" }));
      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(screen.getByText("The export did not run")).toBeInTheDocument();
    }
    expect(screen.queryByRole("link", { name: /Download/ })).not.toBeInTheDocument();
  });

  it("a lost session goes to the shell, and its retry exports", async () => {
    const user = userEvent.setup();
    let retry: (() => void) | null = null;
    dialog(["rules-cdisc-sdtmig-3-4.json"], (p, r) => {
      retry = r;
      return p.status === 401;
    });
    fake.nextPackagesProblem = { status: 401, code: "SESSION_EVICTED" };
    await user.click(screen.getByRole("button", { name: "Export" }));
    await waitFor(() => expect(retry).not.toBeNull());
    expect(screen.queryByText("The export did not run")).not.toBeInTheDocument();
    retry!();
    expect(await screen.findByText("Export ready")).toBeInTheDocument();
  });

  it("is closed without a selection, and Close closes", async () => {
    const user = userEvent.setup();
    const { props, view } = dialog();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(props.onClose).toHaveBeenCalled();
    view.rerender(<ExportDialog {...props} selected={null} />);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Export packages" })).toBeNull(),
    );
  });
});

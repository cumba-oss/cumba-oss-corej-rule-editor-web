import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../test/renderWithProviders";
import { fake } from "../test/handlers";
import * as editor from "../api/editor";
import type { ProblemError } from "../api/client";
import {
  declaration,
  declares,
  NewPackageDialog,
  packageFileName,
  tokens,
} from "./NewPackageDialog";

// PLAN-feature-rule-editor-packaging P4: the New package wizard — the affected packages shown
// BEFORE the standards write (PK-C4), the family from the existing ones (PK-Q7), the refusals.

async function wizard(onAuthLost: (p: ProblemError, retry: () => void) => boolean = () => false) {
  const listing = (await editor.packages()).data!;
  const props = {
    opened: true,
    listing,
    onClose: vi.fn(),
    onReload: vi.fn(),
    onWritten: vi.fn(),
    onNewRule: vi.fn(),
    onAddRules: vi.fn(),
    onAuthLost: vi.fn(onAuthLost),
  };
  renderWithProviders(<NewPackageDialog {...props} />);
  return props;
}

function input(label: string): HTMLInputElement {
  return screen.getAllByLabelText(label).find((e) => e.tagName === "INPUT") as HTMLInputElement;
}

function set(label: string, value: string) {
  fireEvent.change(input(label), { target: { value } });
}

async function fill(
  user: ReturnType<typeof userEvent.setup>,
  family: string,
  standard: string,
  version: string,
) {
  await user.click(input("Family"));
  await user.click(await screen.findByRole("option", { name: family }));
  set("Standard", standard);
  set("Version", version);
}

function puts() {
  return fake.mutations.filter((m) => m.method === "PUT");
}

function rows(): string[][] {
  const table = screen.getByRole("table", { name: "affected packages" });
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((r) =>
      within(r)
        .getAllByRole("cell")
        .map((c) => c.textContent ?? ""),
    );
}

describe("the wizard's helpers", () => {
  it("name the file, split tokens, look entries up and expand them as the server does", () => {
    expect(packageFileName("CDISC", "SENDIG-DART", "1.1")).toBe("rules-cdisc-sendig-dart-1-1.json");
    expect(tokens(" a/b, c/d  e/f,")).toEqual(["a/b", "c/d", "e/f"]);
    expect(declares("SDTMIG", "SDTMIG", ["SDTMIG", "sdtmig"])).toBe(true);
    expect(declares("SDTMIG", "sdtmig", ["SDTMIG", "sdtmig"])).toBe(false);
    expect(declares("SDTMIG", "sdtmig", ["SDTMIG"])).toBe(true);
    expect(declares("ADaMIG", "SDTMIG", ["SDTMIG", "ADaMIG"])).toBe(false);
    expect(declaration(["Sdtmig/{version}"], { "3-4": ["x/{version}"] }, "3.4")).toEqual([
      "sdtmig/3-4",
      "x/3-4 (companion)",
    ]);
  });
});

describe("NewPackageDialog", () => {
  it("offers only the existing families", async () => {
    const user = userEvent.setup();
    await wizard();
    await user.click(input("Family"));
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
      "CDISC",
      "DRAFT",
      "FDA",
    ]);
  });

  it("lists the packages the entry affects BEFORE saving, then saves and offers the rules", async () => {
    const user = userEvent.setup();
    const props = await wizard();
    await fill(user, "CDISC", "SDTMIG", "3.3");
    // the existing entry is shown, and is what the write sends unless edited
    expect(screen.getByText(/SDTMIG has an entry in package-standards.json/)).toBeInTheDocument();
    expect(input("Primary library products")).toHaveValue("sdtmig/{version}");
    await user.click(screen.getByRole("button", { name: "Review the affected packages" }));
    expect(rows()).toEqual([
      ["rules-cdisc-sdtmig-3-3.json (new)", "0", "—", "sdtmig/3-3"],
      ["rules-cdisc-sdtmig-3-4.json", "12", "sdtmig/3-4", "sdtmig/3-4"],
      ["rules-draft-sdtmig-3-4.json", "2", "sdtmig/3-4", "sdtmig/3-4"],
    ]);
    expect(screen.getByText(/every/)).toBeInTheDocument();
    // nothing is written before Save
    expect(puts()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Save and create" }));
    expect(await screen.findByText("Package rules-cdisc-sdtmig-3-3.json declared")).toBeVisible();
    expect(screen.getByText(/already held this entry: nothing was written/)).toBeInTheDocument();
    expect(
      screen.getByText(/appears in the Packages list as soon as a rule names it/),
    ).toBeVisible();
    expect(puts()).toHaveLength(1);
    expect(puts()[0].body).toEqual({
      standard: "SDTMIG",
      primary: ["sdtmig/{version}"],
      companionByVersion: {},
      create: { family: "CDISC", version: "3.3" },
      blob: "ps1",
      branch: "feature/x",
      head: "aaaa111",
    });
    expect(props.onWritten).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "New rule in this package" }));
    expect(props.onNewRule).toHaveBeenCalledWith({
      family: "CDISC",
      standard: "SDTMIG",
      version: "3.3",
    });
    await user.click(screen.getByRole("button", { name: "Add existing rules…" }));
    expect(props.onAddRules).toHaveBeenCalledWith({
      family: "CDISC",
      standard: "SDTMIG",
      version: "3.3",
    });
  });

  it("a new standard: the entry with a companion, written and uncommitted", async () => {
    const user = userEvent.setup();
    await wizard();
    await fill(user, "FDA", "SENDIG", "3.1.1");
    expect(screen.getByText(/SENDIG has no entry yet/)).toBeInTheDocument();
    expect(input("Primary library products")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Review the affected packages" })).toBeDisabled();
    set("Primary library products", "sendig/{version}");
    set("Companion products for version 3.1.1", "sdtmig/3-4");
    await user.click(screen.getByRole("button", { name: "Review the affected packages" }));
    expect(rows()).toEqual([
      ["rules-fda-sendig-3-1-1.json (new)", "0", "—", "sendig/3-1-1, sdtmig/3-4 (companion)"],
    ]);
    await user.click(screen.getByRole("button", { name: "Save and create" }));
    expect(await screen.findByText(/it is uncommitted — commit it with/)).toBeInTheDocument();
    expect(puts()[0].body).toMatchObject({
      standard: "SENDIG",
      primary: ["sendig/{version}"],
      companionByVersion: { "3-1-1": ["sdtmig/3-4"] },
    });
    expect(fake.standards.SENDIG).toBeDefined();
    expect(fake.uncommitted.map((c) => c.path)).toContain("rules-src/package-standards.json");
  });

  it("a standard typed in another case is the existing entry, its companions kept", async () => {
    const user = userEvent.setup();
    await wizard();
    await fill(user, "CDISC", "adamig", "1.3");
    expect(screen.getByText(/ADaMIG has an entry/)).toBeInTheDocument();
    expect(input("Primary library products")).toHaveValue("adam/adamig-{version}");
    expect(input("Companion products for version 1.3")).toHaveValue("sdtmig/3-4");
    await user.click(screen.getByRole("button", { name: "Review the affected packages" }));
    expect(rows().map((r) => r[0])).toEqual([
      "rules-cdisc-adamig-1-3.json (new)",
      "rules-fda-adamig-1-3.json",
    ]);
    // Back keeps the form; a cleared companion removes its version key from the entry
    await user.click(screen.getByRole("button", { name: "Back" }));
    set("Companion products for version 1.3", "");
    await user.click(screen.getByRole("button", { name: "Review the affected packages" }));
    await user.click(screen.getByRole("button", { name: "Save and create" }));
    await screen.findByText(/declared/);
    expect(puts()[0].body).toMatchObject({ standard: "ADaMIG", companionByVersion: {} });
  });

  it("checks the form before the review", async () => {
    const user = userEvent.setup();
    await wizard();
    await fill(user, "CDISC", "SDTMIG", "3..4");
    expect(screen.getByText(/Letters and digits, '.' or '-' between them/)).toBeInTheDocument();
    expect(input("Companion products for version …")).toBeDisabled();
    set("Version", "3.2");
    set("Primary library products", "sdtmig");
    expect(screen.getByText(/in the slash form: sdtmig\/\{version\}/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review the affected packages" })).toBeDisabled();
    set("Primary library products", "sdtmig/{version}");
    set("Standard", "_bad");
    expect(screen.getByText(/at most 64 characters/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review the affected packages" })).toBeDisabled();
  });

  it("an existing package is caught before the review, with a way to add rules to it", async () => {
    const user = userEvent.setup();
    const props = await wizard();
    await fill(user, "CDISC", "SDTMIG", "3.4");
    expect(
      screen.getByText(/rules-cdisc-sdtmig-3-4.json exists already \(12 rules\)/),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Review the affected packages" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Add existing rules to it…" }));
    expect(props.onAddRules).toHaveBeenCalledWith({
      family: "CDISC",
      standard: "SDTMIG",
      version: "3.4",
    });
  });

  async function review(user: ReturnType<typeof userEvent.setup>) {
    await fill(user, "CDISC", "SDTMIG", "3.2");
    await user.click(screen.getByRole("button", { name: "Review the affected packages" }));
    await user.click(screen.getByRole("button", { name: "Save and create" }));
  }

  it("PACKAGE_EXISTS from the server: worded, and the rules offered", async () => {
    const user = userEvent.setup();
    const props = await wizard();
    fake.nextPackagesProblem = {
      status: 409,
      code: "PACKAGE_EXISTS",
      extra: { file: "rules-cdisc-sdtmig-3-2.json" },
    };
    await review(user);
    expect(
      await screen.findByText(
        "rules-cdisc-sdtmig-3-2.json exists already: a rule names it. Add rules to it instead.",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add existing rules to it…" }));
    expect(props.onAddRules).toHaveBeenCalledWith({
      family: "CDISC",
      standard: "SDTMIG",
      version: "3.2",
    });
    expect(props.onWritten).not.toHaveBeenCalled();
  });

  it("STALE: the listing is read again and the review stays", async () => {
    const user = userEvent.setup();
    const props = await wizard();
    // another tab saved the file after the wizard's listing was read
    fake.standardsBlob = "ps-other";
    await review(user);
    expect(await screen.findByText(/changed since the list was read/)).toBeInTheDocument();
    expect(props.onReload).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Save and create" })).toBeEnabled();
    expect(fake.standards.SDTMIG.primary).toEqual(["sdtmig/{version}"]);
  });

  it("PACKAGE_INVALID: every problem listed", async () => {
    const user = userEvent.setup();
    await wizard();
    fake.nextPackagesProblem = {
      status: 400,
      code: "PACKAGE_INVALID",
      detail: "the entry is refused: no product",
      extra: {
        problems: [
          {
            code: "STANDARDS_ENTRY",
            ruleId: null,
            file: "rules-src/package-standards.json",
            message: "the entry names no primary product",
          },
          { code: "UNKNOWN_FAMILY", ruleId: null, file: null, message: "the families are [A]" },
        ],
      },
    };
    await review(user);
    expect(await screen.findByText("the entry is refused: no product")).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "problems" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((i) => i.textContent),
    ).toEqual([
      "rules-src/package-standards.json: the entry names no primary product",
      "the families are [A]",
    ]);
  });

  it("READ_ONLY is worded by its code", async () => {
    const user = userEvent.setup();
    await wizard();
    fake.mode = "READ_ONLY";
    await review(user);
    expect(await screen.findByText(/not saved in read-only mode/)).toBeInTheDocument();
  });

  it("a lost session goes to the shell, and its retry saves", async () => {
    const user = userEvent.setup();
    let retry: (() => void) | null = null;
    const props = await wizard((p, r) => {
      if (p.status !== 401) return false;
      retry = r;
      return true;
    });
    fake.nextPackagesProblem = { status: 401, code: "UNAUTHENTICATED" };
    await review(user);
    await waitFor(() => expect(retry).not.toBeNull());
    expect(screen.queryByText("Not saved")).not.toBeInTheDocument();
    retry!();
    expect(await screen.findByText(/declared/)).toBeInTheDocument();
    expect(props.onWritten).toHaveBeenCalledTimes(1);
  });

  it("an unreadable package-standards.json blocks the wizard", async () => {
    const user = userEvent.setup();
    fake.standardsProblem = "line 3: unexpected token";
    await wizard();
    expect(screen.getByText(/Fix the file first/)).toBeInTheDocument();
    await fill(user, "CDISC", "SDTMIG", "3.2");
    expect(screen.getByRole("button", { name: "Review the affected packages" })).toBeDisabled();
  });

  it("Cancel closes", async () => {
    const user = userEvent.setup();
    const props = await wizard();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onClose).toHaveBeenCalled();
  });
});

import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import { renderWithProviders } from "../test/renderWithProviders";
import { fake } from "../test/handlers";
import { server } from "../test/server";
import { http } from "msw";
import type { SessionInfoT } from "../api/types";
import { EditorShell } from "./EditorShell";

// PLAN-feature-rule-editor-packaging P4 in the shell: the Packages panel beside the Explorer,
// "new rule in this package", "add existing rules" as unsaved buffers, read-only and the
// session's end on a packages request.
vi.setConfig({ testTimeout: 20_000 });

// jsdom has no object URLs (this file's worker only)
URL.createObjectURL = vi.fn(() => "blob:zip");
URL.revokeObjectURL = vi.fn();

const RULE = "rules-src/checks/CDISC/CDISC-CG0270.yaml";
const WITH_STANDARDS = [
  "Core:",
  '  Id: "CDISC-CG0270"',
  "Standards:",
  '- Organization: "CDISC"',
  "  Standards:",
  '  - Name: "SDTMIG"',
  '    Version: "3.3"',
  'Description: "x"',
  "",
].join("\n");

function renderShell(mode: SessionInfoT["mode"] = "EDIT") {
  const onSession = vi.fn();
  const onLoggedOut = vi.fn();
  const utils = renderWithProviders(
    <EditorShell
      info={{
        service: "s",
        repository: { url: "u", owner: "cumba", name: "rules", forge: "gitea" },
      }}
      viewer={{ kind: "session", session: { ...fake.user, mode } }}
      onSession={onSession}
      onLoggedOut={onLoggedOut}
    />,
  );
  return { ...utils, onSession, onLoggedOut };
}

async function openPackages(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("tab", { name: "Packages" }));
  return screen.findByLabelText("package rules-cdisc-sdtmig-3-4.json");
}

async function rowAction(user: ReturnType<typeof userEvent.setup>, file: string, item: string) {
  await user.click(screen.getByLabelText(`actions for ${file}`));
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

function bufferText(container: HTMLElement): string {
  const dom = container.querySelector(".cm-editor") as HTMLElement;
  return EditorView.findFromDOM(dom)!.state.doc.toString();
}

describe("EditorShell — packages", () => {
  it("the Packages tab sits beside the Explorer and lists the view's packages", async () => {
    const user = userEvent.setup();
    renderShell();
    expect(await screen.findByLabelText("family CDISC")).toBeInTheDocument();
    // read only when shown
    expect(fake.packageReads).toBe(0);
    await openPackages(user);
    expect(fake.packageReads).toBe(1);
    expect(screen.getByRole("button", { name: "New package" })).toBeInTheDocument();
    // back to the rules: the Explorer kept its state
    await user.click(screen.getByRole("tab", { name: "Rules" }));
    expect(screen.getByLabelText("family CDISC")).toBeVisible();
  });

  it("read-only: the panel and the export, no wizard and no rule actions", async () => {
    const user = userEvent.setup();
    fake.mode = "READ_ONLY";
    renderShell("READ_ONLY");
    await openPackages(user);
    expect(screen.queryByRole("button", { name: "New package" })).not.toBeInTheDocument();
    await rowAction(user, "rules-cdisc-sdtmig-3-4.json", "Export…");
    const dialog = await screen.findByRole("dialog", { name: "Export packages" });
    await user.click(within(dialog).getByRole("button", { name: "Export" }));
    expect(await within(dialog).findByText("Export ready")).toBeInTheDocument();
    expect(fake.exports).toHaveLength(1);
  });

  it("a tag view hides the wizard too", async () => {
    const user = userEvent.setup();
    fake.refKind = "TAG";
    renderShell();
    await openPackages(user);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "New package" })).not.toBeInTheDocument(),
    );
  });

  it("new rule in a package: the template names the package in its Standards", async () => {
    const user = userEvent.setup();
    const { container } = renderShell();
    await openPackages(user);
    await rowAction(user, "rules-fda-adamig-1-3.json", "New rule in this package");
    expect(await screen.findByText("New rule in FDA · ADaMIG 1.3")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Rule id"), "AD0001");
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findAllByRole("tab", { name: /FDA-AD0001\.yaml/ })).toHaveLength(2);
    expect(fake.templateRequests).toEqual([
      { id: "FDA-AD0001", openIds: [], standard: "ADaMIG", version: "1.3" },
    ]);
    await waitFor(() => expect(bufferText(container)).toContain('  - Name: "ADaMIG"'));
    // the Explorer's own New rule asks without a prefill afterwards
    await user.click(screen.getByRole("tab", { name: "Rules" }));
    await user.click(await screen.findByLabelText("New rule in CDISC"));
    expect(await screen.findByRole("dialog", { name: "New rule in CDISC" })).toBeInTheDocument();
  });

  it("the wizard end to end: declared, the status reloaded, then a new rule in the package", async () => {
    const user = userEvent.setup();
    renderShell();
    await openPackages(user);
    await user.click(screen.getByRole("button", { name: "New package" }));
    const dialog = await screen.findByRole("dialog", { name: "New package" });
    await user.click(
      within(dialog)
        .getAllByLabelText("Family")
        .find((e) => e.tagName === "INPUT")!,
    );
    await user.click(await screen.findByRole("option", { name: "CDISC" }));
    const field = (label: string) =>
      within(dialog)
        .getAllByLabelText(label)
        .find((e) => e.tagName === "INPUT")!;
    fireEvent.change(field("Standard"), { target: { value: "SENDIG" } });
    fireEvent.change(field("Version"), { target: { value: "3.1.1" } });
    fireEvent.change(field("Primary library products"), {
      target: { value: "sendig/{version}" },
    });
    await user.click(within(dialog).getByRole("button", { name: "Review the affected packages" }));
    await user.click(within(dialog).getByRole("button", { name: "Save and create" }));
    expect(await within(dialog).findByText(/it is uncommitted/)).toBeInTheDocument();
    // the shell read the status again: the standards file now waits for Commit + Push
    expect(await screen.findByRole("button", { name: "Commit + Push (1)" })).toBeEnabled();
    await user.click(within(dialog).getByRole("button", { name: "New rule in this package" }));
    expect(await screen.findByText("New rule in CDISC · SENDIG 3.1.1")).toBeInTheDocument();
  });

  it("add existing rules: each opens with the entry as an unsaved buffer, nothing written", async () => {
    const user = userEvent.setup();
    fake.files.set(RULE, { content: WITH_STANDARDS, blob: "b270" });
    fake.files.set("rules-src/checks/CDISC/CDISC-CG0300.yaml", {
      content: WITH_STANDARDS.replace("3.3", "3.4").replace("CG0270", "CG0300"),
      blob: "b300",
    });
    fake.files.set("rules-src/checks/CDISC/CDISC-CG0400.yaml", {
      content: 'Core:\n  Id: "CDISC-CG0400"\n',
      blob: "b400",
    });
    const { container } = renderShell();
    await openPackages(user);
    await rowAction(user, "rules-cdisc-sdtmig-3-4.json", "Add existing rules…");
    const dialog = await screen.findByRole("dialog", { name: "Add rules to SDTMIG 3.4 (CDISC)" });
    // the family's rules only
    expect(within(dialog).queryByLabelText("FDA-SD1142")).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Filter rules by name"), "CG0");
    for (const id of ["CDISC-CG0270", "CDISC-CG0300", "CDISC-CG0400"]) {
      await user.click(within(dialog).getByLabelText(id));
    }
    await user.click(within(dialog).getByRole("button", { name: "Open 3 with the entry" }));
    expect(await screen.findByText(/Added to CDISC-CG0270: unsaved/)).toBeInTheDocument();
    expect(screen.getByText(/Already in the package: CDISC-CG0300/)).toBeInTheDocument();
    expect(
      screen.getByText(/add it by hand: CDISC-CG0400 \(it has no Standards list\)/),
    ).toBeInTheDocument();
    // CG0270 is dirty with the entry; CG0400 opened unchanged; CG0300 not opened
    expect(await screen.findByText("● CDISC-CG0270.yaml")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "CDISC-CG0400.yaml" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /CDISC-CG0300/ })).not.toBeInTheDocument();
    await user.click(
      screen
        .getAllByRole("tab", { name: /CDISC-CG0270\.yaml/ })
        .find((t) => t.closest('[aria-label="open files"]'))!,
    );
    await waitFor(() =>
      expect(bufferText(container)).toBe(
        WITH_STANDARDS.replace(
          '    Version: "3.3"\n',
          '    Version: "3.3"\n  - Name: "SDTMIG"\n    Version: "3.4"\n',
        ),
      ),
    );
    expect(fake.mutations.filter((m) => m.method === "PUT")).toHaveLength(0);
  });

  it("add existing rules to an open buffer keeps its unsaved edits", async () => {
    const user = userEvent.setup();
    fake.files.set(RULE, { content: WITH_STANDARDS, blob: "b270" });
    const { container } = renderShell();
    await user.click(await screen.findByLabelText("family CDISC"));
    await user.click(screen.getByLabelText("rule CDISC-CG0270"));
    await screen.findByRole("tab", { name: "CDISC-CG0270.yaml" });
    const view = EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement)!;
    act(() => {
      view.dispatch({ changes: { from: 0, insert: "# mine\n" } });
    });
    await openPackages(user);
    await rowAction(user, "rules-cdisc-sdtmig-3-4.json", "Add existing rules…");
    const dialog = await screen.findByRole("dialog", { name: /Add rules to/ });
    await user.click(within(dialog).getByLabelText("CDISC-CG0270"));
    await user.click(within(dialog).getByRole("button", { name: "Open 1 with the entry" }));
    await waitFor(() => expect(bufferText(container)).toContain('    Version: "3.4"\n'));
    expect(bufferText(container)).toMatch(/^# mine\n/);
  });

  it("a rule the author opens while it is read gets the entry in that buffer", async () => {
    const user = userEvent.setup();
    fake.files.set(RULE, { content: WITH_STANDARDS, blob: "b270" });
    const { container } = renderShell();
    await openPackages(user);
    await rowAction(user, "rules-cdisc-sdtmig-3-4.json", "Add existing rules…");
    const dialog = await screen.findByRole("dialog", { name: /Add rules to/ });
    await user.click(within(dialog).getByLabelText("CDISC-CG0270"));
    // the add's read waits; the author opens the same rule from the Explorer meanwhile
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let reached!: () => void;
    const reading = new Promise<void>((r) => (reached = r));
    server.use(
      http.get(
        "/api/files/content",
        async () => {
          reached();
          await held;
          return undefined; // on to the fake's own answer
        },
        { once: true },
      ),
    );
    await user.click(within(dialog).getByRole("button", { name: "Open 1 with the entry" }));
    await reading;
    await user.click(screen.getByRole("tab", { name: "Rules" }));
    await user.click(await screen.findByLabelText("family CDISC"));
    await user.click(screen.getByLabelText("rule CDISC-CG0270"));
    await screen.findByRole("tab", { name: "CDISC-CG0270.yaml" });
    const view = EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement)!;
    act(() => {
      view.dispatch({ changes: { from: 0, insert: "# mine\n" } });
    });
    release();
    expect(await screen.findByText(/Added to CDISC-CG0270: unsaved/)).toBeInTheDocument();
    await waitFor(() => expect(bufferText(container)).toContain('    Version: "3.4"\n'));
    expect(bufferText(container)).toMatch(/^# mine\n/);
  });

  it("a rule that cannot be read is named, and the others still open", async () => {
    const user = userEvent.setup();
    fake.files.set(RULE, { content: WITH_STANDARDS, blob: "b270" });
    fake.files.set("rules-src/checks/CDISC/CDISC-CG0500.yaml", { content: "x", blob: "b5" });
    renderShell();
    await openPackages(user);
    await rowAction(user, "rules-cdisc-sdtmig-3-4.json", "Add existing rules…");
    const dialog = await screen.findByRole("dialog", { name: /Add rules to/ });
    await user.click(within(dialog).getByLabelText("CDISC-CG0500"));
    await user.click(within(dialog).getByLabelText("CDISC-CG0270"));
    fake.files.delete("rules-src/checks/CDISC/CDISC-CG0500.yaml");
    await user.click(within(dialog).getByRole("button", { name: "Open 2 with the entry" }));
    expect(await screen.findByText(/Not opened: CDISC-CG0500/)).toBeInTheDocument();
    expect(await screen.findByText("● CDISC-CG0270.yaml")).toBeInTheDocument();
  });

  it("SESSION_EVICTED on the packages list opens the session-limit dialog; the login reloads", async () => {
    const user = userEvent.setup();
    const { onLoggedOut } = renderShell();
    await screen.findByLabelText("family CDISC");
    fake.nextPackagesProblem = {
      status: 401,
      code: "SESSION_EVICTED",
      extra: { mode: "EDIT", reason: "EDIT_LIMIT" },
    };
    await user.click(screen.getByRole("tab", { name: "Packages" }));
    expect(await screen.findByText("Session ended by the session limit")).toBeInTheDocument();
    expect(onLoggedOut).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText("Personal access token"), "tok");
    await user.click(screen.getByRole("button", { name: "Log in and retry" }));
    expect(await screen.findByLabelText("package rules-cdisc-sdtmig-3-4.json")).toBeInTheDocument();
  });

  it("FORGE_REFUSED on a packages request logs out", async () => {
    const user = userEvent.setup();
    const { onLoggedOut } = renderShell();
    await screen.findByLabelText("family CDISC");
    fake.nextPackagesProblem = { status: 401, code: "FORGE_REFUSED" };
    await user.click(screen.getByRole("tab", { name: "Packages" }));
    await waitFor(() => expect(onLoggedOut).toHaveBeenCalled());
  });
});

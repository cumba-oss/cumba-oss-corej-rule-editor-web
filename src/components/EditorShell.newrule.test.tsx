import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import { renderWithProviders } from "../test/renderWithProviders";
import { fake } from "../test/handlers";
import type { SessionInfoT } from "../api/types";
import { EditorShell } from "./EditorShell";

// PLAN-feature-rule-editor-add-rule-action test 4: the add-rule action on every family, the three
// unsaved tabs from the server's template, and the save check (ask once, never refuse).
vi.setConfig({ testTimeout: 20_000 });

const RULE = "rules-src/checks/CDISC/CDISC-CG0270.yaml";

function renderShell(mode: SessionInfoT["mode"] = "EDIT") {
  return renderWithProviders(
    <EditorShell
      info={{
        service: "s",
        repository: { url: "u", owner: "cumba", name: "rules", forge: "gitea" },
      }}
      viewer={{ kind: "session", session: { ...fake.user, mode } }}
      onSession={vi.fn()}
      onLoggedOut={vi.fn()}
    />,
  );
}

function fileTabs(): HTMLElement[] {
  return screen.queryAllByRole("tab").filter((t) => t.closest('[aria-label="open files"]'));
}

function appendToBuffer(container: HTMLElement, insert: string) {
  const dom = container.querySelector(".cm-editor") as HTMLElement;
  const view = EditorView.findFromDOM(dom)!;
  act(() => {
    view.dispatch({ changes: { from: view.state.doc.length, insert } });
  });
}

async function saveActive(user: ReturnType<typeof userEvent.setup>) {
  const button = screen.getByRole("button", { name: "Save (Ctrl+S)" });
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
}

async function newRule(user: ReturnType<typeof userEvent.setup>, family: string, code: string) {
  await user.click(await screen.findByLabelText(`New rule in ${family}`));
  await user.type(screen.getByLabelText("Rule id"), code);
  await user.click(screen.getByRole("button", { name: "Create" }));
}

function puts() {
  return fake.mutations.filter((m) => m.method === "PUT");
}

describe("EditorShell — the add-rule action", () => {
  it("is offered on every family, DRAFT and COREJ included", async () => {
    fake.files.set("rules-src/checks/DRAFT/DRAFT-000001.yaml", { content: "Core:\n", blob: "d1" });
    fake.files.set("rules-src/checks/COREJ/COREJ-SDTM-0001.yaml", {
      content: "Core:\n",
      blob: "c1",
    });
    renderShell();
    for (const family of ["CDISC", "COREJ", "DRAFT", "FDA"]) {
      expect(await screen.findByLabelText(`New rule in ${family}`)).toBeInTheDocument();
    }
  });

  it("is absent in a tag view", async () => {
    fake.refKind = "TAG";
    renderShell();
    await screen.findByLabelText("family CDISC");
    await waitFor(() => expect(screen.queryByLabelText("New rule in CDISC")).toBeNull());
  });

  it("opens the check, the docs and a scenario as unsaved tabs from the server's texts", async () => {
    const user = userEvent.setup();
    renderShell();
    await newRule(user, "FDA", "SD9999");
    expect(await screen.findAllByRole("tab", { name: /FDA-SD9999\.yaml/ })).toHaveLength(2);
    const names = fileTabs().map((t) => t.textContent ?? "");
    expect(names.filter((n) => n.includes("FDA-SD9999.yaml"))).toHaveLength(2);
    expect(names.some((n) => n.includes("FDA-SD9999-invalid.cdt"))).toBe(true);
    expect(names.every((n) => n.includes("●"))).toBe(true);
    expect(fake.templateRequests.map((r) => r.id)).toEqual(["FDA-SD9999"]);
    // the unsaved docs tab rides along with the analysis of the new check
    await waitFor(() =>
      expect(fake.engine.analyses.at(-1)).toMatchObject({
        path: "rules-src/checks/FDA/FDA-SD9999.yaml",
        docs: 'Core: "FDA-SD9999"\nCitations:\n',
      }),
    );
  });

  it("a failed template request opens nothing", async () => {
    const user = userEvent.setup();
    fake.nextTemplateProblem = {
      status: 409,
      code: "RULE_EXISTS",
      detail: "A rule FDA-SD9999 exists.",
    };
    renderShell();
    await newRule(user, "FDA", "SD9999");
    expect(await screen.findByText("A rule FDA-SD9999 exists.")).toBeInTheDocument();
    expect(fileTabs()).toHaveLength(0);
  });
});

describe("EditorShell — the save check", () => {
  it("offers to remove the empty fields; the default strips and saves", async () => {
    const user = userEvent.setup();
    renderShell();
    await newRule(user, "FDA", "SD9999");
    await screen.findAllByRole("tab", { name: /FDA-SD9999\.yaml/ });
    await saveActive(user);
    expect(await screen.findByText("2 fields are still empty.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove the empty fields and save" }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0].body).toMatchObject({
      path: "rules-src/checks/FDA/FDA-SD9999.yaml",
      content: 'Core:\n  Id: "FDA-SD9999"\n',
    });
    expect(fake.strips).toHaveLength(1);
  });

  it("saves as is, or saves nothing on Cancel", async () => {
    const user = userEvent.setup();
    renderShell();
    await newRule(user, "FDA", "SD9999");
    await screen.findAllByRole("tab", { name: /FDA-SD9999\.yaml/ });
    await saveActive(user);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(puts()).toHaveLength(0);
    await saveActive(user);
    await user.click(await screen.findByRole("button", { name: "Save as is" }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect((puts()[0].body as { content: string }).content).toContain("  Status:\n");
  });

  it("asks once about the analysis's problems, counted by distinct path", async () => {
    const user = userEvent.setup();
    const { container } = renderShell();
    await user.click(await screen.findByLabelText("family CDISC"));
    await user.click(screen.getByLabelText("rule CDISC-CG0270"));
    await screen.findByRole("tab", { name: "CDISC-CG0270.yaml" });
    appendToBuffer(container, "Check:\n  expression: a BAD\n");
    await waitFor(() =>
      expect(fake.engine.analyses.at(-1)?.content).toContain("expression: a BAD"),
    );
    await saveActive(user);
    expect(
      await screen.findByText(
        "This rule still has 1 problem (first: unexpected token BAD). Save anyway?",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(puts()).toHaveLength(0);
    await saveActive(user);
    await user.click(await screen.findByRole("button", { name: "Save anyway" }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0].body).toMatchObject({ path: RULE });
  });

  it("a failed analysis is named, and the save still goes through on Save anyway", async () => {
    const user = userEvent.setup();
    const { container } = renderShell();
    await user.click(await screen.findByLabelText("family CDISC"));
    await user.click(screen.getByLabelText("rule CDISC-CG0270"));
    await screen.findByRole("tab", { name: "CDISC-CG0270.yaml" });
    fake.engine.nextAnalyseProblem = { status: 500, code: "ENGINE_FAILED" };
    appendToBuffer(container, "# edit\n");
    await saveActive(user);
    expect(
      await screen.findByText(
        /^The rule could not be analysed \(.*ENGINE_FAILED.*\)\. Save anyway\?$/,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save anyway" }));
    await waitFor(() => expect(puts()).toHaveLength(1));
  });

  it("waits for a running analysis, then says it is still running", async () => {
    const user = userEvent.setup();
    const { container } = renderShell();
    await user.click(await screen.findByLabelText("family CDISC"));
    await user.click(screen.getByLabelText("rule CDISC-CG0270"));
    await screen.findByRole("tab", { name: "CDISC-CG0270.yaml" });
    fake.engine.holdAnalyse = new Promise<void>(() => {});
    appendToBuffer(container, "# edit\n");
    await saveActive(user);
    expect(
      await screen.findByText(
        "The analysis is still running. Save anyway?",
        {},
        { timeout: 8_000 },
      ),
    ).toBeInTheDocument();
    expect(puts()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Save anyway" }));
    await waitFor(() => expect(puts()).toHaveLength(1));
  });
});

// RV-P31 H1, M1, L1, L2, L6: the save check writes the text it checked, and a buffer that moved on
// during the check stays dirty; the strip applies only to the text it was computed from.
describe("EditorShell — the save check against a moving buffer (RV-P31)", () => {
  async function openCg0270(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByLabelText("family CDISC"));
    await user.click(screen.getByLabelText("rule CDISC-CG0270"));
    await screen.findByRole("tab", { name: "CDISC-CG0270.yaml" });
  }

  it("keystrokes typed during the analysis wait stay unsaved after Save anyway", async () => {
    const user = userEvent.setup();
    const { container } = renderShell();
    await openCg0270(user);
    fake.engine.holdAnalyse = new Promise<void>(() => {});
    appendToBuffer(container, "# a\n");
    await saveActive(user);
    // the user keeps typing while the save waits for the analysis
    appendToBuffer(container, "# b\n");
    await user.click(
      await screen.findByRole("button", { name: "Save anyway" }, { timeout: 8_000 }),
    );
    await waitFor(() => expect(puts()).toHaveLength(1));
    const written = (puts()[0].body as { content: string }).content;
    expect(written).toContain("# a");
    expect(written).not.toContain("# b");
    // the disk holds the checked text; the buffer moved on, so the tab is still dirty
    await waitFor(() => expect(fake.files.get(RULE)!.content).toBe(written));
    await waitFor(() => expect(screen.getByText("Saved — push now?")).toBeInTheDocument());
    expect(screen.getByText("● CDISC-CG0270.yaml")).toBeInTheDocument();
  });

  it("keystrokes typed during the strip round trip are kept: the strip is asked again", async () => {
    const user = userEvent.setup();
    const { container } = renderShell();
    await newRule(user, "FDA", "SD9999");
    await screen.findAllByRole("tab", { name: /FDA-SD9999\.yaml/ });
    let release: () => void = () => {};
    fake.holdStrip = new Promise<void>((r) => (release = r));
    await saveActive(user);
    await waitFor(() => expect(fake.strips).toHaveLength(1));
    appendToBuffer(container, "# typed\n");
    fake.holdStrip = null;
    release();
    // the first answer was computed from a text the buffer no longer holds: it is not applied
    await user.click(
      await screen.findByRole("button", { name: "Remove the empty fields and save" }),
    );
    await waitFor(() => expect(fake.strips).toHaveLength(2));
    expect(fake.strips[1]).toContain("# typed");
    await user.click(
      await screen.findByRole("button", { name: "Remove the empty fields and save" }),
    );
    await waitFor(() => expect(puts()).toHaveLength(1));
    const written = (puts()[0].body as { content: string }).content;
    expect(written).toContain("# typed");
    expect(written).not.toContain("  Status:\n");
  });

  it("an existing rule's explicit empties are never offered for removal", async () => {
    const user = userEvent.setup();
    fake.files.set(RULE, {
      content: 'Core:\n  Id: "CDISC-CG0270"\nDescription: "x"\nOutputs:\n',
      blob: "b270",
    });
    const { container } = renderShell();
    await openCg0270(user);
    appendToBuffer(container, "# edit\n");
    await saveActive(user);
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(fake.strips).toHaveLength(0);
    expect((puts()[0].body as { content: string }).content).toContain("Outputs:\n");
  });

  it("counts a check problem and a docs problem at the same path as two", async () => {
    const user = userEvent.setup();
    const { container } = renderShell();
    await openCg0270(user);
    appendToBuffer(container, "# SAMEPATH\n");
    await waitFor(() => expect(fake.engine.analyses.at(-1)?.content).toContain("SAMEPATH"));
    await saveActive(user);
    expect(
      await screen.findByText(
        "This rule still has 2 problems (first: same path in CHECK). Save anyway?",
      ),
    ).toBeInTheDocument();
  });

  it("a second save while the first waits joins it: one check, one question, one write", async () => {
    const user = userEvent.setup();
    renderShell();
    await newRule(user, "FDA", "SD9999");
    await screen.findAllByRole("tab", { name: /FDA-SD9999\.yaml/ });
    let release: () => void = () => {};
    fake.holdStrip = new Promise<void>((r) => (release = r));
    await saveActive(user);
    await waitFor(() => expect(fake.strips).toHaveLength(1));
    await saveActive(user);
    fake.holdStrip = null;
    release();
    await user.click(await screen.findByRole("button", { name: "Save as is" }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(fake.strips).toHaveLength(1);
    expect(screen.queryByText("2 fields are still empty.")).toBeNull();
  });

  it("Ctrl+S in the editor goes through the check", async () => {
    const user = userEvent.setup();
    const { container } = renderShell();
    await openCg0270(user);
    appendToBuffer(container, "Check:\n  expression: a BAD\n");
    await waitFor(() =>
      expect(fake.engine.analyses.at(-1)?.content).toContain("expression: a BAD"),
    );
    const content = container.querySelector(".cm-content") as HTMLElement;
    fireEvent(
      content,
      new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(
      await screen.findByText(
        "This rule still has 1 problem (first: unexpected token BAD). Save anyway?",
      ),
    ).toBeInTheDocument();
    expect(puts()).toHaveLength(0);
  });

  it("the re-authentication retry saves the latest buffer and checks it again", async () => {
    const user = userEvent.setup();
    const { container } = renderShell();
    await openCg0270(user);
    appendToBuffer(container, "# a\n");
    await waitFor(() => expect(fake.engine.analyses.at(-1)?.content).toContain("# a"));
    fake.sessionOpen = false;
    await saveActive(user);
    expect(await screen.findByText("Session expired")).toBeInTheDocument();
    // typed after the expired save, before the login
    appendToBuffer(container, "Check:\n  expression: a BAD\n");
    await user.type(screen.getByLabelText("Personal access token"), "tok");
    await user.click(screen.getByRole("button", { name: "Log in and retry" }));
    // the retry checks what it now writes
    await user.click(
      await screen.findByRole("button", { name: "Save anyway" }, { timeout: 8_000 }),
    );
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect((puts()[0].body as { content: string }).content).toContain("expression: a BAD");
  });
});

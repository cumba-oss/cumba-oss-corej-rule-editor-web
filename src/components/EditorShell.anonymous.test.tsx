import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import { http, HttpResponse } from "msw";
import { renderWithProviders } from "../test/renderWithProviders";
import { fake } from "../test/handlers";
import { server } from "../test/server";
import App from "../App";
import { EditorShell } from "./EditorShell";

// PLAN-feature-rule-editor-anonymous-read-ui.md, phases 2–3: the anonymous view, the login from
// it, anonymous read going off, the session lost behind an anonymous answer, a moved head.
vi.setConfig({ testTimeout: 20_000 });

const RULE = "rules-src/checks/CDISC/CDISC-CG0270.yaml";
const ANONYMOUS_TOOLTIP =
  "You are not logged in. Log in with a personal access token to save, commit or switch branches.";

type User = ReturnType<typeof userEvent.setup>;

/** A visitor without a session on an instance that serves anonymous read. */
function anonymousVisitor() {
  fake.sessionOpen = false;
  fake.anonymousRead = true;
}

/** The app, landed on the anonymous view of the default branch with the tree read. */
async function renderAnonymous() {
  const utils = renderWithProviders(<App />);
  await waitFor(() =>
    expect(screen.getByLabelText("mode")).toHaveTextContent("anonymous · read-only · main"),
  );
  await screen.findByLabelText("family CDISC");
  return utils;
}

/** A session shell the gate showed, whatever the server answers from now on. */
function renderSessionShell() {
  const onSession = vi.fn();
  const onLoggedOut = vi.fn();
  const utils = renderWithProviders(
    <EditorShell
      info={{ service: "s", repository: { url: "u", owner: "cumba", name: "rules", forge: "x" } }}
      viewer={{ kind: "session", session: { ...fake.user, mode: "EDIT" } }}
      onSession={onSession}
      onLoggedOut={onLoggedOut}
    />,
  );
  return { ...utils, onSession, onLoggedOut };
}

async function openRule(user: User, id = "CDISC-CG0270") {
  await user.click(await screen.findByLabelText("family CDISC"));
  await user.click(screen.getByLabelText(`rule ${id}`));
  return screen.findByRole("tab", { name: `${id}.yaml` });
}

function view(container: HTMLElement): EditorView {
  return EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement)!;
}

function editBuffer(container: HTMLElement, insert: string) {
  const v = view(container);
  act(() => {
    v.dispatch({ changes: { from: v.state.doc.length, insert } });
  });
}

async function saveActive(user: User) {
  const button = screen.getByRole("button", { name: "Save (Ctrl+S)" });
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
}

/** Log in through the open login dialog. */
async function logIn(user: User, button: string, login = "alice") {
  const name = screen.getByLabelText("Login name");
  await user.clear(name);
  await user.type(name, login);
  await user.type(screen.getByLabelText("Personal access token"), "tok");
  // the dialog's own button: the header has a Log in too
  await user.click(
    within(screen.getByRole("form", { name: "login" })).getByRole("button", { name: button }),
  );
}

async function scenarioRow(name: string): Promise<HTMLElement> {
  const table = await screen.findByRole("table", { name: "scenarios" });
  return (await within(table).findByText(name)).closest("tr")!;
}

function puts() {
  return fake.mutations.filter((m) => m.method === "PUT");
}

/** Let pending answers land before asserting a non-event. */
function settle(ms = 150): Promise<void> {
  return act(() => new Promise<void>((r) => setTimeout(r, ms)));
}

describe("the anonymous view (ANR-Q1, ANR-C5)", () => {
  it("reads the default branch: no New rule, no Commit + Push, no logout, no branch picker", async () => {
    const user = userEvent.setup();
    anonymousVisitor();
    fake.branch = "feature/x"; // a session's branch: the visitor never sees it
    await renderAnonymous();
    expect(screen.getByRole("button", { name: "branch" })).toHaveTextContent("main");
    expect(screen.getByRole("button", { name: "branch" })).toBeDisabled();
    expect(screen.queryByLabelText("New rule in CDISC")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Commit \+ Push/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Log out" })).not.toBeInTheDocument();
    await openRule(user);
    expect(view(document.body).state.doc.toString()).toContain("CDISC-CG0270");
    await user.click(screen.getByRole("tab", { name: "Packages" }));
    expect(await screen.findByLabelText("package rules-cdisc-sdtmig-3-4.json")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New package" })).not.toBeInTheDocument();
    // no anonymous request reached a session-only endpoint
    expect(screen.queryByText("Not available without a login")).not.toBeInTheDocument();
  });

  it("an anonymous run shows its report: the view's epoch is the snapshot's branch (H3)", async () => {
    const user = userEvent.setup();
    anonymousVisitor();
    await renderAnonymous();
    await openRule(user);
    await scenarioRow("CDISC-CG0270-invalid-AE.cdt");
    fireEvent.keyDown(window, { key: "F5" });
    await waitFor(() => expect(fake.engine.runs).toHaveLength(1));
    expect(await screen.findByRole("tab", { name: "Results (PASS)" })).toBeInTheDocument();
    expect(await scenarioRow("CDISC-CG0270-invalid-AE.cdt")).toHaveTextContent("PASS");
  });

  it("a save asks to log in, and nothing is written (ANR-C6)", async () => {
    const user = userEvent.setup();
    anonymousVisitor();
    const { container } = await renderAnonymous();
    await openRule(user);
    editBuffer(container, "# anonymous\n");
    await saveActive(user);
    expect(await screen.findByRole("dialog", { name: "Log in to save" })).toBeInTheDocument();
    expect(puts()).toHaveLength(0);
    // the save check never ran for a visitor: no strip, no question
    expect(fake.strips).toHaveLength(0);
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Log in to save" })).not.toBeInTheDocument(),
    );
    expect(screen.getByText("● CDISC-CG0270.yaml")).toBeInTheDocument();
  });
});

describe("login from the anonymous view (ANR-Q2 (a), RV-ANR H2 / H4 / M1)", () => {
  it("keeps the shell and the dirty buffer; the retried save goes DEFAULT_BRANCH → branch create → PUT", async () => {
    const user = userEvent.setup();
    anonymousVisitor();
    // the user's own session starts on the default branch, without a workspace
    fake.branch = "main";
    fake.head = "0000main";
    fake.workspace = false;
    fake.branches = fake.branches.map((b) => ({ ...b, current: b.name === "main" }));
    const { container } = await renderAnonymous();
    await openRule(user);
    editBuffer(container, "# anonymous edit\n");
    await saveActive(user);
    await screen.findByRole("dialog", { name: "Log in to save" });
    await logIn(user, "Log in and retry");
    // the retry ran with the session's save (H4): it reached the server, which refused the
    // default branch, and the branch dialog opened (ANR-F12)
    expect(await screen.findByText("Default branch is read-only")).toBeInTheDocument();
    expect(puts()).toHaveLength(1);
    expect(puts()[0].body).toMatchObject({ path: RULE, branch: "main" });
    // the shell did not remount: the tab and its edit are still here (H2)
    expect(screen.getByText("● CDISC-CG0270.yaml")).toBeInTheDocument();
    expect(view(container).state.doc.toString()).toContain("# anonymous edit");
    await user.type(await screen.findByLabelText("New branch from main"), "feature/anon");
    await user.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(fake.branch).toBe("feature/anon"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "branch" })).toHaveTextContent("feature/anon"),
    );
    await saveActive(user);
    expect(await screen.findByText("Saved — push now?")).toBeInTheDocument();
    expect(puts()).toHaveLength(2);
    expect(puts()[1].body).toMatchObject({ path: RULE, branch: "feature/anon" });
    expect(fake.files.get(RULE)!.content).toContain("# anonymous edit");
  });

  it("after the login the view reloads to the session's branch and workspace (M1)", async () => {
    const user = userEvent.setup();
    anonymousVisitor();
    fake.branch = "feature/x"; // the user's workspace
    await renderAnonymous();
    expect(fake.explorerReads).toBe(1);
    await user.click(screen.getByRole("button", { name: "Log in" }));
    expect(await screen.findByRole("dialog", { name: "Log in" })).toBeInTheDocument();
    await logIn(user, "Log in");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "branch" })).toHaveTextContent("feature/x"),
    );
    expect(screen.getByLabelText("mode")).toHaveTextContent("edit");
    expect(screen.getByRole("button", { name: "branch" })).toBeEnabled();
    expect(screen.getByText("Alice Author")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Log out" })).toBeInTheDocument();
    await waitFor(() => expect(fake.explorerReads).toBe(2));
    // a session's view is not a moved head of the snapshot
    expect(screen.queryByText(/The default branch moved on/)).not.toBeInTheDocument();
  });

  it("a same-user re-login after a session expiry still retries the save (RV-ANR-CL M1)", async () => {
    const user = userEvent.setup();
    const { container } = renderWithProviders(<App />);
    await openRule(user);
    editBuffer(container, "# relogin\n");
    fake.sessionOpen = false;
    await saveActive(user);
    expect(await screen.findByRole("dialog", { name: "Session expired" })).toBeInTheDocument();
    expect(screen.getByLabelText("Login name")).toHaveValue("alice");
    await user.type(screen.getByLabelText("Personal access token"), "tok");
    await user.click(screen.getByRole("button", { name: "Log in and retry" }));
    expect(await screen.findByText("Saved — push now?")).toBeInTheDocument();
    expect(puts()).toHaveLength(1);
    expect(puts()[0].csrf).toBe(fake.csrfToken);
    expect(fake.files.get(RULE)!.content).toContain("# relogin");
  });
});

describe("a session lost behind an anonymous answer (ANR-C10)", () => {
  it("status and explorer answering anonymously at mount: the Session expired dialog, nothing shown", async () => {
    fake.sessionOpen = false; // the cookie expired between the gate and the shell
    fake.anonymousRead = true;
    renderSessionShell();
    expect(await screen.findByRole("dialog", { name: "Session expired" })).toBeInTheDocument();
    await settle();
    // the snapshot never reached the view
    expect(screen.getByRole("button", { name: "branch" })).toHaveTextContent("…");
    expect(screen.queryByLabelText("family CDISC")).not.toBeInTheDocument();
    // a login reloads the view
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Personal access token"), "tok");
    await user.click(screen.getByRole("button", { name: "Log in and retry" }));
    expect(await screen.findByLabelText("family CDISC")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "branch" })).toHaveTextContent("feature/x"),
    );
  });

  it("mid-session: the tree, the epoch and the run report stay; the save waits for the login", async () => {
    const user = userEvent.setup();
    const { container, onLoggedOut } = renderSessionShell();
    await openRule(user);
    await scenarioRow("CDISC-CG0270-invalid-AE.cdt");
    fireEvent.keyDown(window, { key: "F5" });
    expect(await screen.findByRole("tab", { name: "Results (PASS)" })).toBeInTheDocument();
    editBuffer(container, "# expired\n");
    fake.sessionOpen = false;
    fake.anonymousRead = true;
    await saveActive(user);
    expect(await screen.findByRole("dialog", { name: "Session expired" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "branch" })).toHaveTextContent("feature/x");
    expect(screen.getByRole("tab", { name: "Results (PASS)" })).toBeInTheDocument();
    expect(screen.getByLabelText("family CDISC")).toBeInTheDocument();
    expect(puts()).toHaveLength(0);
    expect(onLoggedOut).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText("Personal access token"), "tok");
    await user.click(screen.getByRole("button", { name: "Log in and retry" }));
    expect(await screen.findByText("Saved — push now?")).toBeInTheDocument();
    expect(puts()).toHaveLength(1);
    expect(puts()[0].body).toMatchObject({ branch: "feature/x" });
  });

  it("ANONYMOUS_READ_OFF in a session view is session loss, worded as an expiry", async () => {
    const user = userEvent.setup();
    const { container } = renderSessionShell();
    await openRule(user);
    editBuffer(container, "# off\n");
    fake.sessionOpen = false;
    fake.anonymousRead = true;
    fake.anonymousOff = true;
    await saveActive(user);
    expect(await screen.findByRole("dialog", { name: "Session expired" })).toBeInTheDocument();
    expect(screen.queryByText(/no longer serves anonymous reading/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("anonymous read off")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Personal access token"), "tok");
    await user.click(screen.getByRole("button", { name: "Log in and retry" }));
    expect(await screen.findByText("Saved — push now?")).toBeInTheDocument();
    expect(fake.files.get(RULE)!.content).toContain("# off");
  });

  it("a 403 CSRF of a timed-out session opens the re-login dialog, never an anonymous retry (ANR-C1, M2)", async () => {
    const user = userEvent.setup();
    const { container } = renderSessionShell();
    await openRule(user);
    editBuffer(container, "# csrf\n");
    // the session times out between the stamp read and the write: no session, no token
    server.use(
      http.put(
        "/api/files/content",
        () => {
          fake.sessionOpen = false;
          fake.csrfToken = "pre-login";
          return HttpResponse.json(
            { status: 403, code: "CSRF", detail: "missing or invalid CSRF token" },
            { status: 403, headers: { "content-type": "application/problem+json" } },
          );
        },
        { once: true },
      ),
    );
    await saveActive(user);
    expect(await screen.findByRole("dialog", { name: "Session expired" })).toBeInTheDocument();
    expect(fake.files.get(RULE)!.content).not.toContain("# csrf");
    await user.type(screen.getByLabelText("Personal access token"), "tok");
    await user.click(screen.getByRole("button", { name: "Log in and retry" }));
    expect(await screen.findByText("Saved — push now?")).toBeInTheDocument();
    expect(fake.files.get(RULE)!.content).toContain("# csrf");
  });
});

describe("anonymous read going off, and other 401s of the anonymous view (ANR-C2)", () => {
  it("ANONYMOUS_READ_OFF keeps the shell and the buffers: the login dialog, then on Cancel a banner", async () => {
    const user = userEvent.setup();
    anonymousVisitor();
    const { container } = await renderAnonymous();
    await openRule(user);
    editBuffer(container, "# kept\n");
    fake.anonymousOff = true;
    fireEvent.focus(window);
    const dialog = await screen.findByRole("dialog", { name: "Log in" });
    expect(
      within(dialog).getByText(/^This instance no longer serves anonymous reading\./),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    const banner = await screen.findByLabelText("anonymous read off");
    expect(banner).toHaveTextContent(
      "This instance no longer serves anonymous reading. Log in to continue.",
    );
    expect(screen.getByText("● CDISC-CG0270.yaml")).toBeInTheDocument();
    expect(view(container).state.doc.toString()).toContain("# kept");
    // every later read answers the same code: no second dialog
    await user.click(screen.getByLabelText("family FDA"));
    await user.click(screen.getByLabelText("rule FDA-SD1142"));
    fireEvent.focus(window);
    await settle();
    expect(screen.queryByRole("dialog", { name: "Log in" })).not.toBeInTheDocument();
    await user.click(within(banner).getByRole("button", { name: "Log in" }));
    await screen.findByRole("dialog", { name: "Log in" });
    await logIn(user, "Log in");
    await waitFor(() => expect(screen.getByLabelText("mode")).toHaveTextContent("edit"));
    expect(screen.queryByLabelText("anonymous read off")).not.toBeInTheDocument();
    expect(screen.getByText("● CDISC-CG0270.yaml")).toBeInTheDocument();
    expect(view(container).state.doc.toString()).toContain("# kept");
  });

  it("another 401 is an SPA defect: shown, no login dialog, no retry", async () => {
    const user = userEvent.setup();
    anonymousVisitor();
    await renderAnonymous();
    let searches = 0;
    server.use(
      http.get("/api/search", () => {
        searches += 1;
        return HttpResponse.json(
          { status: 401, code: "UNAUTHENTICATED", detail: "log in first" },
          { status: 401, headers: { "content-type": "application/problem+json" } },
        );
      }),
    );
    await user.click(screen.getByLabelText("Search rules"));
    await user.type(await screen.findByLabelText("Search text"), "CG0270");
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("Not available without a login")).toBeInTheDocument();
    expect(screen.getByText("log in first (UNAUTHENTICATED)")).toBeInTheDocument();
    await settle();
    expect(searches).toBe(1);
    expect(screen.queryByRole("dialog", { name: "Log in" })).not.toBeInTheDocument();
    expect(screen.queryByText(/session ended|Session expired/i)).not.toBeInTheDocument();
  });

  it("a packages 401 reaches the single handler; the panel never says a session ended (M4)", async () => {
    const user = userEvent.setup();
    anonymousVisitor();
    await renderAnonymous();
    fake.nextPackagesProblem = { status: 401, code: "UNAUTHENTICATED" };
    await user.click(screen.getByRole("tab", { name: "Packages" }));
    expect(await screen.findByText("This needs a login. Log in to continue.")).toBeInTheDocument();
    expect(await screen.findByText("Not available without a login")).toBeInTheDocument();
    expect(screen.queryByText(/session ended/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: /Log in|Session/ })).not.toBeInTheDocument();
  });

  it("an export answering ANONYMOUS_READ_OFF opens the login dialog and words the export's problem", async () => {
    const user = userEvent.setup();
    anonymousVisitor();
    await renderAnonymous();
    await user.click(screen.getByRole("tab", { name: "Packages" }));
    await screen.findByLabelText("package rules-cdisc-sdtmig-3-4.json");
    await user.click(screen.getByLabelText("actions for rules-cdisc-sdtmig-3-4.json"));
    await user.click(await screen.findByRole("menuitem", { name: "Export…" }));
    const exportDialog = await screen.findByRole("dialog", { name: "Export packages" });
    fake.nextPackagesProblem = { status: 401, code: "ANONYMOUS_READ_OFF" };
    await user.click(within(exportDialog).getByRole("button", { name: "Export" }));
    expect(await screen.findByRole("dialog", { name: "Log in" })).toBeInTheDocument();
    expect(
      await within(exportDialog).findByText(
        "This instance no longer serves anonymous reading. Log in to continue.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/session ended/i)).not.toBeInTheDocument();
  });
});

describe("the snapshot moving on (ANR-C3)", () => {
  it("a focus re-reads the status: a moved head reloads the view and says so", async () => {
    anonymousVisitor();
    await renderAnonymous();
    expect(fake.explorerReads).toBe(1);
    // nothing moved: a focus changes nothing
    fireEvent.focus(window);
    await settle();
    expect(fake.explorerReads).toBe(1);
    fake.anonymousHead = "1234567890abcdef";
    fireEvent.focus(window);
    expect(
      await screen.findByText("The default branch moved on — the view now shows 1234567."),
    ).toBeInTheDocument();
    await waitFor(() => expect(fake.explorerReads).toBe(2));
  });

  it("a run that read another head than the view's reloads the view and says so", async () => {
    const user = userEvent.setup();
    anonymousVisitor();
    await renderAnonymous();
    await openRule(user);
    await scenarioRow("CDISC-CG0270-invalid-AE.cdt");
    fake.anonymousHead = "abcdef0123456";
    fireEvent.keyDown(window, { key: "F5" });
    expect(
      await screen.findByText("The default branch moved on — the view now shows abcdef0."),
    ).toBeInTheDocument();
    await waitFor(() => expect(fake.explorerReads).toBe(2));
    // the run's report stays: the branch is the same
    expect(screen.getByRole("tab", { name: "Results (PASS)" })).toBeInTheDocument();
  });

  it("the tooltip of the disabled branch button says why", async () => {
    const user = userEvent.setup();
    anonymousVisitor();
    await renderAnonymous();
    await user.hover(screen.getByRole("button", { name: "branch" }).parentElement!);
    expect((await screen.findAllByText(ANONYMOUS_TOOLTIP)).length).toBeGreaterThan(0);
  });
});

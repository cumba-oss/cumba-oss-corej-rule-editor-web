import { afterEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import { notifications } from "@mantine/notifications";
import { renderWithProviders } from "../test/renderWithProviders";
import { fake } from "../test/handlers";
import type { SessionInfoT, WorkspaceNoticeT } from "../api/types";
import { EditorShell } from "./EditorShell";

// PLAN-bugfix-rule-editor-no-storage-for-readonly, the SPA half (test 11): a session without a
// workspace of its own views the shared repository and follows its head; an author's first save
// makes the workspace; the server's refusals around it keep the edits in the tab and say why.

vi.setConfig({ testTimeout: 20_000 });

const RULE = "rules-src/checks/CDISC/CDISC-CG0270.yaml";

const CAPACITY =
  "The server holds the most author workspaces it allows (50), and every one holds unsaved or " +
  "unpushed work or is in use. Your edits are kept in this tab; try again later or ask the " +
  "administrator.";

function renderShell(session: Partial<SessionInfoT> = {}, withWork?: string) {
  const onSession = vi.fn();
  const onLoggedOut = vi.fn();
  const utils = renderWithProviders(
    <EditorShell
      info={{
        service: "s",
        repository: { url: "u", owner: "cumba", name: "rules", forge: "gitea" },
        workspaceRetention: withWork === undefined ? undefined : { clean: "1 day", withWork },
      }}
      viewer={{ kind: "session", session: { ...fake.user, mode: "EDIT", ...session } }}
      onSession={onSession}
      onLoggedOut={onLoggedOut}
    />,
  );
  return { ...utils, onSession, onLoggedOut };
}

async function openRule(user: ReturnType<typeof userEvent.setup>, id = "CDISC-CG0270") {
  await user.click(await screen.findByLabelText(`family ${id.slice(0, id.indexOf("-"))}`));
  await user.click(screen.getByLabelText(`rule ${id}`));
  return screen.findByRole("tab", { name: `${id}.yaml` });
}

function editBuffer(container: HTMLElement, insert: string) {
  const dom = container.querySelector(".cm-editor") as HTMLElement;
  const view = EditorView.findFromDOM(dom)!;
  act(() => {
    view.dispatch({ changes: { from: view.state.doc.length, insert } });
  });
}

function bufferText(container: HTMLElement): string {
  const dom = container.querySelector(".cm-editor") as HTMLElement;
  return EditorView.findFromDOM(dom)!.state.doc.toString();
}

async function saveActive(user: ReturnType<typeof userEvent.setup>) {
  const button = screen.getByRole("button", { name: "Save (Ctrl+S)" });
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
}

const puts = () => fake.mutations.filter((m) => m.method === "PUT");

// the spies on the notification store are per test: a later test must not see an earlier one's
afterEach(() => {
  vi.restoreAllMocks();
});

describe("EditorShell — an author's first save makes the workspace", () => {
  it("shows the preparing notice for the first save, once", async () => {
    const user = userEvent.setup();
    const show = vi.spyOn(notifications, "show");
    const hide = vi.spyOn(notifications, "hide");
    fake.workspace = false; // an author who has not written yet: the status names no workspace
    const { container } = renderShell();
    await openRule(user);
    editBuffer(container, "# first\n");
    await saveActive(user);
    expect(await screen.findByText("Saved — push now?")).toBeInTheDocument();
    const preparing = () =>
      show.mock.calls.filter(([n]) => n.title === "Preparing your workspace…");
    expect(preparing()).toHaveLength(1);
    expect(preparing()[0][0]).toMatchObject({ id: "preparing-workspace", loading: true });
    expect(hide).toHaveBeenCalledWith("preparing-workspace");
    expect(fake.files.get(RULE)!.content).toContain("# first");

    // the workspace exists now: the second save says nothing about preparing
    await user.click(screen.getByRole("button", { name: "Later" }));
    editBuffer(container, "# second\n");
    await saveActive(user);
    await waitFor(() => expect(puts()).toHaveLength(2));
    await waitFor(() => expect(fake.files.get(RULE)!.content).toContain("# second"));
    expect(preparing()).toHaveLength(1);
  });

  it("the push dialogs state the retention this server is configured for (RV-P30 L1)", async () => {
    const user = userEvent.setup();
    const { container } = renderShell({}, "3 days");
    await openRule(user);
    editBuffer(container, "# x\n");
    await saveActive(user);
    // (the editor's derived widgets are notes too: look inside the dialog)
    const pushNow = await screen.findByRole("dialog", { name: "Saved — push now?" });
    expect(within(pushNow).getByRole("note")).toHaveTextContent(
      "A workspace with unsaved (uncommitted or unpushed) work is deleted after 3 days without use; that work is lost. Push your work to keep it.",
    );
    await user.click(within(pushNow).getByRole("button", { name: "Commit + Push" }));
    const commitPush = await screen.findByRole("dialog", { name: "Commit + Push" });
    expect(within(commitPush).getByRole("note")).toHaveTextContent(
      "deleted after 3 days without use",
    );
  });

  it("a save on a workspace that exists shows no preparing notice", async () => {
    const user = userEvent.setup();
    const show = vi.spyOn(notifications, "show");
    const { container } = renderShell();
    await openRule(user);
    editBuffer(container, "# x\n");
    await saveActive(user);
    expect(await screen.findByText("Saved — push now?")).toBeInTheDocument();
    expect(show.mock.calls.filter(([n]) => n.title === "Preparing your workspace…")).toEqual([]);
  });

  it("503 WORKSPACE_CAPACITY keeps the tab dirty and shows the server's text", async () => {
    const user = userEvent.setup();
    fake.workspace = false;
    fake.nextWriteProblem = { status: 503, code: "WORKSPACE_CAPACITY", detail: CAPACITY };
    const { container } = renderShell();
    await openRule(user);
    editBuffer(container, "# kept\n");
    await saveActive(user);
    expect(await screen.findByText("No room for a new workspace")).toBeInTheDocument();
    expect(screen.getByText(CAPACITY)).toBeInTheDocument();
    expect(screen.getByText("● CDISC-CG0270.yaml")).toBeInTheDocument();
    expect(bufferText(container)).toContain("# kept");
    expect(screen.queryByText("Saved — push now?")).not.toBeInTheDocument();
    expect(fake.files.get(RULE)!.content).not.toContain("# kept");
    // the preparing notice does not outlive the refusal
    await waitFor(() =>
      expect(screen.queryByText("Preparing your workspace…")).not.toBeInTheDocument(),
    );
    // later there is room: the same tab saves
    await saveActive(user);
    expect(await screen.findByText("Saved — push now?")).toBeInTheDocument();
    expect(fake.files.get(RULE)!.content).toContain("# kept");
  });

  it("409 TAG_VIEW explains and opens the picker", async () => {
    const user = userEvent.setup();
    fake.tags = [{ name: "v1.0", head: fake.head, current: true }];
    fake.branch = "v1.0";
    fake.refKind = "TAG";
    fake.workspace = false;
    const show = vi.spyOn(notifications, "show");
    const { container } = renderShell();
    await openRule(user);
    await waitFor(() =>
      expect(screen.getByLabelText("mode")).toHaveTextContent("edit · viewing tag v1.0"),
    );
    editBuffer(container, "# on a tag\n");
    await saveActive(user);
    expect(await screen.findByText("Tags are read-only")).toBeInTheDocument();
    expect(
      screen.getByText("Tags are read-only. Create a branch to change this content."),
    ).toBeInTheDocument();
    expect(await screen.findByText("Branches and tags")).toBeInTheDocument();
    expect(screen.getByText("● CDISC-CG0270.yaml")).toBeInTheDocument();
    // a tag is never prepared for writing
    expect(show.mock.calls.filter(([n]) => n.title === "Preparing your workspace…")).toEqual([]);
  });
});

describe("EditorShell — a workspace the server removed", () => {
  const notice: WorkspaceNoticeT = {
    branch: "feature/other",
    head: "cccc333",
    at: "2026-11-19T10:15:30Z",
    reason: "deleted after 7 days without use",
    lostBranches: ["feature/other"],
    lostUncommitted: 2,
  };

  it("shows the notice with the lost work, and dismisses it", async () => {
    const user = userEvent.setup();
    fake.notice = notice;
    const { onSession } = renderShell({ notice });
    const banner = await screen.findByLabelText("workspace removed");
    expect(
      within(banner).getByText(
        "Your workspace was removed on 2026-11-19 (deleted after 7 days without use). Your open tabs are kept; continue on feature/other.",
      ),
    ).toBeInTheDocument();
    expect(
      within(banner).getByText(
        "Unsaved work on feature/other (uncommitted or unpushed) is lost. 2 uncommitted files went with it.",
      ),
    ).toBeInTheDocument();
    await user.click(within(banner).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(onSession).toHaveBeenCalled());
    expect(onSession.mock.calls[0][0].notice).toBeUndefined();
    expect(fake.notice).toBeNull();
    const dismissal = fake.mutations.find((m) => m.path === "/api/session/notice/dismiss");
    expect(dismissal?.csrf).toBe(fake.csrfToken);
  });

  it("shows no banner for a session without a notice", async () => {
    renderShell();
    await screen.findByLabelText("family CDISC");
    expect(screen.queryByLabelText("workspace removed")).not.toBeInTheDocument();
  });

  it("409 WORKSPACE_EVICTED offers the reload on the workspace's branch and carries the edits", async () => {
    const user = userEvent.setup();
    fake.workspace = false;
    fake.notice = { ...notice, lostBranches: [], lostUncommitted: 0 };
    fake.nextWriteProblem = {
      status: 409,
      code: "WORKSPACE_EVICTED",
      detail: "Your workspace was removed by the server.",
      extra: { branch: "feature/other" },
    };
    const { container } = renderShell({ notice: fake.notice });
    await openRule(user);
    editBuffer(container, "# mine\n");
    await saveActive(user);
    const dialog = await screen.findByRole("dialog", { name: "Your workspace was removed" });
    expect(within(dialog).getByText("feature/other")).toBeInTheDocument();
    expect(fake.files.get(RULE)!.content).not.toContain("# mine");
    expect(screen.getByText("● CDISC-CG0270.yaml")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Reload on feature/other" }));
    await waitFor(() => expect(fake.branch).toBe("feature/other"));
    const switched = fake.mutations.find((m) => m.path === "/api/branches/switch");
    expect(switched?.body).toMatchObject({ name: "feature/other", branch: "feature/x" });
    // the edits moved with the user: the tab is still open, still dirty, the text is there
    await waitFor(() => expect(screen.getByLabelText("branch")).toHaveTextContent("feature/other"));
    expect(screen.getByText("● CDISC-CG0270.yaml")).toBeInTheDocument();
    expect(bufferText(container)).toContain("# mine");
    // and the save now lands on the workspace's branch
    await saveActive(user);
    expect(await screen.findByText("Saved — push now?")).toBeInTheDocument();
    expect(puts()[1].body).toMatchObject({ branch: "feature/other" });
    expect(fake.files.get(RULE)!.content).toContain("# mine");
  });

  it("staying on the current branch dismisses the notice; the next save lands here", async () => {
    const user = userEvent.setup();
    fake.workspace = false;
    fake.notice = notice;
    fake.nextWriteProblem = {
      status: 409,
      code: "WORKSPACE_EVICTED",
      detail: "Your workspace was removed by the server.",
      extra: { branch: "feature/other" },
    };
    const { container, onSession } = renderShell({ notice });
    await openRule(user);
    editBuffer(container, "# here\n");
    await saveActive(user);
    const dialog = await screen.findByRole("dialog", { name: "Your workspace was removed" });
    await user.click(within(dialog).getByRole("button", { name: "Stay on feature/x" }));
    await waitFor(() => expect(fake.notice).toBeNull());
    expect(onSession.mock.calls.at(-1)?.[0].notice).toBeUndefined();
    expect(fake.branch).toBe("feature/x");
    expect(fake.mutations.some((m) => m.path === "/api/branches/switch")).toBe(false);
    await saveActive(user);
    expect(await screen.findByText("Saved — push now?")).toBeInTheDocument();
    expect(fake.files.get(RULE)!.content).toContain("# here");
  });
});

describe("EditorShell — a view of the shared repository follows its head", () => {
  it("reloads the Explorer when a file read comes from another head than the status showed", async () => {
    const user = userEvent.setup();
    fake.mode = "READ_ONLY";
    fake.workspace = false;
    renderShell({ mode: "READ_ONLY" });
    await screen.findByLabelText("family CDISC");
    await waitFor(() => expect(fake.explorerReads).toBe(1));
    expect(screen.queryByLabelText("family DRAFT")).not.toBeInTheDocument();

    // a colleague pushed to the branch in view and somebody fetched: the view's head moved
    fake.head = "bbbb222";
    fake.files.set("rules-src/checks/DRAFT/DRAFT-X0001.yaml", {
      content: 'Core:\n  Id: "DRAFT-X0001"\n',
      blob: "bx1",
    });
    await openRule(user); // read from the new head
    expect(await screen.findByLabelText("family DRAFT")).toBeInTheDocument();
    expect(fake.explorerReads).toBe(2);

    // the same head again: nothing is reloaded
    await user.click(screen.getByLabelText("family FDA"));
    await user.click(screen.getByLabelText("rule FDA-SD1142"));
    await screen.findByRole("tab", { name: "FDA-SD1142.yaml" });
    expect(fake.explorerReads).toBe(2);
  });

  it("reviews a tag from the picker: the switch carries kind TAG and the badge names the tag", async () => {
    const user = userEvent.setup();
    fake.mode = "READ_ONLY";
    fake.workspace = false;
    fake.tags = [{ name: "v1.0", head: "t1111", current: false }];
    renderShell({ mode: "READ_ONLY" });
    await screen.findByLabelText("family CDISC");
    await waitFor(() =>
      expect(screen.getByLabelText("mode")).toHaveTextContent("read-only · viewing feature/x"),
    );
    await user.click(screen.getByRole("button", { name: "branch" }));
    await user.click(await screen.findByLabelText("review tag v1.0"));
    await waitFor(() =>
      expect(screen.getByLabelText("mode")).toHaveTextContent("read-only · viewing tag v1.0"),
    );
    const switched = fake.mutations.find((m) => m.path === "/api/branches/switch");
    expect(switched?.body).toMatchObject({ name: "v1.0", kind: "TAG", branch: "feature/x" });
    // the head moved with the view: the Explorer was read again
    await waitFor(() => expect(fake.explorerReads).toBeGreaterThanOrEqual(2));
  });
});

describe("EditorShell — the forge refuses the session's token (401 FORGE_REFUSED)", () => {
  it("goes back to the login view instead of asking for the token again", async () => {
    const user = userEvent.setup();
    const { container, onLoggedOut } = renderShell();
    await openRule(user);
    editBuffer(container, "# late\n");
    // the server re-checked read access with the user's token, and the forge said no: it ended
    // the session
    fake.onStatus = () =>
      fake.problem(
        401,
        "FORGE_REFUSED",
        "the forge no longer lets this session's token read cumba/rules: log in again",
      );
    await saveActive(user);
    await waitFor(() => expect(onLoggedOut).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Access to the repository ended")).toBeInTheDocument();
    expect(screen.queryByText("Session expired")).not.toBeInTheDocument();
    expect(puts()).toHaveLength(0);
  });
});

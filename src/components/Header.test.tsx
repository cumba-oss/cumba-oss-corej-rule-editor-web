import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { server } from "../test/server";
import { renderWithProviders } from "../test/renderWithProviders";
import type { SessionInfoT, StatusT } from "../api/types";
import { Header, modeBadge, pendingCount } from "./Header";

const session: SessionInfoT = {
  id: 1,
  login: "alice",
  name: "Alice Author",
  email: "a@x",
  mode: "EDIT",
  defaultBranch: "main",
};

const status: StatusT = {
  branch: "feature/x",
  head: "h",
  defaultBranch: "main",
  readOnly: false,
  uncommitted: [{ path: "rules-src/checks/CDISC/A.yaml", kind: "MODIFIED" }],
  ignored: [],
  unpushed: { unpushed: true, hasTrackingRef: true, aheadCount: 2, behindCount: 0, commits: [] },
};

const info = {
  service: "s",
  repository: { url: "u", owner: "cumba", name: "rules", forge: "gitea" },
};

describe("pendingCount", () => {
  it("adds uncommitted files and unpushed commits", () => {
    expect(pendingCount(null)).toBe(0);
    expect(pendingCount(status)).toBe(3);
    expect(pendingCount({ ...status, unpushed: undefined, uncommitted: undefined })).toBe(0);
  });
});

describe("modeBadge", () => {
  it("says what a read-only session views, and how write access is picked up", () => {
    const onBranch = modeBadge(true, { ...status, readOnly: true, refKind: "BRANCH" });
    expect(onBranch.text).toBe("read-only · viewing feature/x");
    expect(onBranch.tooltip).toContain("Log in again after you were granted write access");
    expect(modeBadge(true, { ...status, branch: "v1.0", refKind: "TAG" }).text).toBe(
      "read-only · viewing tag v1.0",
    );
    expect(modeBadge(true, null).text).toBe("read-only");
  });

  it("an author on a branch edits; on a tag the badge says the tag is read-only", () => {
    expect(modeBadge(false, status)).toMatchObject({ text: "edit", color: "green" });
    const onTag = modeBadge(false, { ...status, branch: "v1.0", refKind: "TAG" });
    expect(onTag.text).toBe("edit · viewing tag v1.0");
    expect(onTag.tooltip).toBe("Tags are read-only. Create a branch to change this content.");
  });
});

describe("Header", () => {
  it("shows repo, branch, mode, the pending badge and wires the buttons", async () => {
    const user = userEvent.setup();
    const onOpenBranches = vi.fn();
    const onCommitPush = vi.fn();
    const onLogout = vi.fn();
    renderWithProviders(
      <Header
        info={info}
        session={session}
        status={status}
        unsavedCount={1}
        onOpenBranches={onOpenBranches}
        onCommitPush={onCommitPush}
        onLogout={onLogout}
      />,
    );
    expect(screen.getByText("cumba/rules")).toBeInTheDocument();
    expect(screen.getByText("edit")).toBeInTheDocument();
    expect(screen.getByText("1 unsaved")).toBeInTheDocument();
    expect(screen.getByText("Alice Author")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "branch" }));
    expect(onOpenBranches).toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Commit + Push (3)" }));
    expect(onCommitPush).toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Log out" }));
    expect(onLogout).toHaveBeenCalled();
  });

  it("hides Commit + Push in read-only mode and falls back to the login name", () => {
    renderWithProviders(
      <Header
        info={null}
        session={{ ...session, mode: "READ_ONLY", name: "" }}
        status={null}
        unsavedCount={0}
        onOpenBranches={vi.fn()}
        onCommitPush={vi.fn()}
        onLogout={vi.fn()}
      />,
    );
    // no status yet: the mode alone
    expect(screen.getByLabelText("mode")).toHaveTextContent("read-only");
    expect(screen.queryByRole("button", { name: /Commit \+ Push/ })).not.toBeInTheDocument();
    expect(screen.getByText("alice")).toBeInTheDocument();
    expect(screen.getByText("coreJ rule editor")).toBeInTheDocument();
    expect(screen.queryByText(/unsaved/)).not.toBeInTheDocument();
  });

  it("the badge of a read-only session reads what it views", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <Header
        info={info}
        session={{ ...session, mode: "READ_ONLY" }}
        status={{ ...status, readOnly: true, refKind: "BRANCH", uncommitted: [] }}
        unsavedCount={0}
        onOpenBranches={vi.fn()}
        onCommitPush={vi.fn()}
        onLogout={vi.fn()}
      />,
    );
    const badge = screen.getByLabelText("mode");
    expect(badge).toHaveTextContent("read-only · viewing feature/x");
    await user.hover(badge);
    expect(
      await screen.findByText(/Log in again after you were granted write access/),
    ).toBeInTheDocument();
  });

  it("disables Commit + Push when nothing is pending", () => {
    renderWithProviders(
      <Header
        info={info}
        session={session}
        status={{ ...status, uncommitted: [], unpushed: { unpushed: false, aheadCount: 0 } }}
        unsavedCount={0}
        onOpenBranches={vi.fn()}
        onCommitPush={vi.fn()}
        onLogout={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Commit + Push" })).toBeDisabled();
  });

  it("shows the brand's logo pair and kicker, and the light/dark toggle", async () => {
    server.use(
      http.get("/brand/brand.json", () =>
        HttpResponse.json({
          logo: "logo.svg",
          logoDark: "logo-dark.svg",
          kicker: "made by X",
          kickerUrl: "https://x.example/",
        }),
      ),
    );
    const { container } = renderWithProviders(
      <Header
        info={info}
        session={session}
        status={status}
        unsavedCount={0}
        onOpenBranches={vi.fn()}
        onCommitPush={vi.fn()}
        onLogout={vi.fn()}
      />,
    );
    expect(await screen.findByRole("link", { name: "made by X" })).toHaveAttribute(
      "href",
      "https://x.example/",
    );
    const logos = container.querySelectorAll("img[data-brand-logo]");
    expect([...logos].map((img) => img.getAttribute("src"))).toEqual([
      "/brand/logo.svg",
      "/brand/logo-dark.svg",
    ]);
    expect(screen.getByRole("button", { name: "Switch to dark mode" })).toBeInTheDocument();
    // the app's own title is not brand content
    expect(screen.getByText("cumba/rules")).toBeInTheDocument();
  });
});

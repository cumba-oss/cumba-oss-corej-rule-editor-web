import { describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { renderWithProviders } from "../test/renderWithProviders";
import { server } from "../test/server";
import { fake } from "../test/handlers";
import { BranchDialog, validBranchName } from "./BranchDialog";

describe("validBranchName", () => {
  it("rejects blank, spaces, .. and a leading dash", () => {
    expect(validBranchName("feature/x")).toBe(true);
    expect(validBranchName("  ")).toBe(false);
    expect(validBranchName("a b")).toBe(false);
    expect(validBranchName("a..b")).toBe(false);
    expect(validBranchName("-x")).toBe(false);
  });
});

function renderDialog(overrides: Partial<Parameters<typeof BranchDialog>[0]> = {}) {
  const props = {
    opened: true,
    onClose: vi.fn(),
    canCreate: true,
    onSwitch: vi.fn(async () => true),
    onCreate: vi.fn(async () => true),
    onDelete: vi.fn(async () => false),
    ...overrides,
  };
  renderWithProviders(<BranchDialog {...props} />);
  return props;
}

describe("BranchDialog", () => {
  it("lists local and remote branches with the default marked, and switches", async () => {
    const user = userEvent.setup();
    const props = renderDialog();
    expect(await screen.findByText("default · read-only")).toBeInTheDocument();
    expect(screen.getByText("current")).toBeInTheDocument();
    expect(screen.getByLabelText("switch to feature/x")).toBeDisabled();
    await user.click(screen.getByLabelText("switch to feature/other"));
    expect(props.onSwitch).toHaveBeenCalledWith("feature/other");
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
  });

  it("creates a branch from the default once the name is valid", async () => {
    const user = userEvent.setup();
    const props = renderDialog();
    await screen.findByText("default · read-only");
    const create = screen.getByRole("button", { name: "Create" });
    expect(create).toBeDisabled();
    await user.type(screen.getByLabelText("New branch from main"), "feature/new");
    await user.click(create);
    expect(props.onCreate).toHaveBeenCalledWith("feature/new");
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
  });

  it("stays open when the operation reports false, offers delete only for pushed, non-current locals", async () => {
    const user = userEvent.setup();
    fake.branches.push({
      name: "feature/done",
      kind: "LOCAL",
      head: "dddd",
      current: false,
      isDefault: false,
      unpushed: { unpushed: false, hasTrackingRef: false, aheadCount: 0, behindCount: 0 },
    });
    fake.branches.push({
      name: "feature/wip",
      kind: "LOCAL",
      head: "eeee",
      current: false,
      isDefault: false,
      unpushed: { unpushed: true, hasTrackingRef: true, aheadCount: 1, behindCount: 0 },
    });
    const props = renderDialog({ onSwitch: vi.fn(async () => false) });
    await screen.findByText("default · read-only");
    expect(screen.getByText("1 unpushed")).toBeInTheDocument();
    const deletes = screen.getAllByRole("button", { name: "delete" });
    expect(deletes).toHaveLength(1);
    await user.click(deletes[0]);
    expect(props.onDelete).toHaveBeenCalledWith("feature/done");
    await user.click(screen.getByLabelText("switch to feature/other"));
    expect(props.onSwitch).toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("offers neither creation nor deletion in read-only mode", async () => {
    // a read-only session owns no branch — its switches move its view, nothing on disk — and
    // the server refuses both (403 READ_ONLY). A pushed, non-current LOCAL branch is the row an
    // author would get a delete for: here it gets none.
    fake.branches.push({
      name: "feature/done",
      kind: "LOCAL",
      head: "dddd",
      current: false,
      isDefault: false,
      unpushed: { unpushed: false, hasTrackingRef: false, aheadCount: 0, behindCount: 0 },
    });
    renderDialog({ canCreate: false });
    await screen.findByText("default · read-only");
    expect(screen.getByLabelText("switch to feature/done")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/New branch from/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "delete" })).not.toBeInTheDocument();
  });

  it("a read-only session sees the repository's branches without an empty Local section", async () => {
    // as the server lists them for a session that views the shared repository: all REMOTE
    fake.branches = [
      { name: "main", kind: "REMOTE", head: "0000main", current: true, isDefault: true },
      { name: "feature/other", kind: "REMOTE", head: "cccc333", current: false, isDefault: false },
    ];
    renderDialog({ canCreate: false });
    await screen.findByText("default · read-only");
    expect(screen.getByText("Remote")).toBeInTheDocument();
    expect(screen.queryByText("Local")).not.toBeInTheDocument();
    expect(screen.queryByText("none")).not.toBeInTheDocument();
  });

  it("lists the tags for review, in both modes, and switches with kind TAG", async () => {
    const user = userEvent.setup();
    fake.tags = [
      { name: "v1.0", head: "t1111", current: false },
      { name: "v2.0", head: "t2222", current: true },
    ];
    const props = renderDialog({ canCreate: false });
    expect(await screen.findByText("Tags · review only")).toBeInTheDocument();
    expect(screen.getAllByText("tag · read-only")).toHaveLength(2);
    expect(screen.getByLabelText("review tag v2.0")).toBeDisabled();
    // a tag is never deletable, whatever the mode
    expect(screen.queryByRole("button", { name: "delete" })).not.toBeInTheDocument();
    await user.click(screen.getByLabelText("review tag v1.0"));
    expect(props.onSwitch).toHaveBeenCalledWith("v1.0", "TAG");
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
  });

  it("shows no tag section for a repository without tags", async () => {
    renderDialog();
    await screen.findByText("default · read-only");
    expect(screen.queryByText("Tags · review only")).not.toBeInTheDocument();
  });

  it("reports a server problem", async () => {
    server.use(
      http.get("/api/branches", () =>
        HttpResponse.json(
          { status: 502, detail: "forge down", code: "FORGE_UNAVAILABLE" },
          { status: 502 },
        ),
      ),
    );
    renderDialog();
    expect(await screen.findByText("forge down")).toBeInTheDocument();
  });
});

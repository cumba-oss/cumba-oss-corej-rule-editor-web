import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../test/renderWithProviders";
import type { WorkspaceNoticeT } from "../api/types";
import { noticeLines, WorkspaceNoticeBanner } from "./WorkspaceNotice";

const evicted: WorkspaceNoticeT = {
  branch: "feature/x",
  head: "aaaa111",
  at: "2026-11-19T10:15:30Z",
  reason: "removed to make room for another author's workspace",
  lostBranches: [],
  lostUncommitted: 0,
};

describe("noticeLines", () => {
  it("says when, why and where to continue; no lost work after an eviction", () => {
    expect(noticeLines(evicted)).toEqual({
      removed:
        "Your workspace was removed on 2026-11-19 (removed to make room for another author's workspace). Your open tabs are kept; continue on feature/x.",
      lost: null,
    });
  });

  it("names the lost work the retention deleted: branches, uncommitted files, or both", () => {
    const reason = "deleted after 7 days without use";
    expect(noticeLines({ ...evicted, reason, lostBranches: ["feat", "fix"] }).lost).toBe(
      "Unsaved work on feat, fix (uncommitted or unpushed) is lost.",
    );
    expect(
      noticeLines({ ...evicted, reason, lostBranches: ["feat"], lostUncommitted: 1 }).lost,
    ).toBe(
      "Unsaved work on feat (uncommitted or unpushed) is lost. 1 uncommitted file went with it.",
    );
    expect(noticeLines({ ...evicted, reason, lostUncommitted: 3 }).lost).toBe(
      "Unsaved work (3 uncommitted files) is lost.",
    );
  });
});

describe("WorkspaceNoticeBanner", () => {
  it("renders nothing without a notice", () => {
    renderWithProviders(<WorkspaceNoticeBanner notice={undefined} onDismiss={vi.fn()} />);
    expect(screen.queryByLabelText("workspace removed")).not.toBeInTheDocument();
  });

  it("shows the notice and dismisses on request", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    renderWithProviders(<WorkspaceNoticeBanner notice={evicted} onDismiss={onDismiss} />);
    expect(screen.getByText("Your workspace was removed")).toBeInTheDocument();
    expect(screen.getByText(/continue on feature\/x/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

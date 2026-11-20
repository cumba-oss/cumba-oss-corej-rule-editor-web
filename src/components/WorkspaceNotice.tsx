import { Alert, Button, Group, Text } from "@mantine/core";
import type { WorkspaceNoticeT } from "../api/types";

/**
 * What the notice of a removed workspace says: when and why it went and where the session
 * continues, and — when the server's retention deleted work that was never on the forge — which
 * work is lost (owner ruling RO-Q5 (c): it is deleted, not backed up).
 */
export function noticeLines(notice: WorkspaceNoticeT): { removed: string; lost: string | null } {
  const date = (notice.at ?? "").slice(0, 10);
  const removed =
    `Your workspace was removed on ${date} (${notice.reason ?? "by the server"}). ` +
    `Your open tabs are kept; continue on ${notice.branch}.`;
  const branches = notice.lostBranches ?? [];
  const files = notice.lostUncommitted ?? 0;
  const counted = `${files} uncommitted file${files === 1 ? "" : "s"}`;
  if (branches.length > 0) {
    const more = files > 0 ? ` ${counted} went with it.` : "";
    return {
      removed,
      lost: `Unsaved work on ${branches.join(", ")} (uncommitted or unpushed) is lost.${more}`,
    };
  }
  return { removed, lost: files > 0 ? `Unsaved work (${counted}) is lost.` : null };
}

interface Props {
  notice: WorkspaceNoticeT | null | undefined;
  onDismiss: () => void;
}

/**
 * The banner a user sees after the server removed their workspace (an eviction for another
 * author, or the retention): shown from the login until it is dismissed or the user writes again.
 * Lost work is named in red — it cannot be restored.
 */
export function WorkspaceNoticeBanner({ notice, onDismiss }: Props) {
  if (!notice) return null;
  const { removed, lost } = noticeLines(notice);
  return (
    <Alert
      color={lost ? "red" : "orange"}
      title="Your workspace was removed"
      radius={0}
      aria-label="workspace removed"
    >
      <Group justify="space-between" wrap="nowrap" align="flex-start">
        <div>
          <Text size="sm">{removed}</Text>
          {lost && (
            <Text size="sm" fw={600}>
              {lost}
            </Text>
          )}
        </div>
        <Button size="compact-xs" variant="default" onClick={onDismiss}>
          Dismiss
        </Button>
      </Group>
    </Alert>
  );
}

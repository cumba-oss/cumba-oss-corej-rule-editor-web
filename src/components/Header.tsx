import { Badge, Button, Group, Text, Tooltip } from "@mantine/core";
import type { ServiceInfoT, StatusT, Viewer } from "../api/types";
import { BrandMark } from "../brand/BrandMark";
import { ThemeToggle } from "../brand/ThemeToggle";
import { useBrand } from "../brand/useBrand";

interface Props {
  info: ServiceInfoT | null;
  viewer: Viewer;
  status: StatusT | null;
  /** Unsaved buffers, for the badge. */
  unsavedCount: number;
  onOpenBranches: () => void;
  onCommitPush: () => void;
  onLogout: () => void;
  /** The anonymous view's Log in (PLAN-feature-rule-editor-anonymous-read-ui.md ANR-C6). */
  onLogin: () => void;
}

/** Uncommitted saved files + unpushed commits — what Commit + Push would carry (§5.2). */
export function pendingCount(status: StatusT | null): number {
  if (!status) return 0;
  return (status.uncommitted?.length ?? 0) + (status.unpushed?.aheadCount ?? 0);
}

/** What the session looks at, for the mode badge: a branch by its name, a tag as such. */
function viewing(status: StatusT | null): string | null {
  if (!status?.branch) return null;
  return status.refKind === "TAG" ? `tag ${status.branch}` : status.branch;
}

/** Why the anonymous view is read-only: the badge's and the branch button's tooltip (ANR-C5). */
export const ANONYMOUS_TOOLTIP =
  "You are not logged in. Log in with a personal access token to save, commit or switch branches.";

/**
 * The mode badge. A read-only session views a branch or a tag of the shared repository and owns
 * nothing on the server: the badge says what it views. The mode is decided at login and stays for
 * the session, so the tooltip says how a user who was granted write access gets it. An author who
 * opened a tag is told that the tag is read-only. A visitor without a session (`anonymous`) reads
 * the default branch and is told that a login gives the rest (ANR-C5).
 */
export function modeBadge(
  readOnly: boolean,
  status: StatusT | null,
  anonymous = false,
): { text: string; tooltip: string; color: string } {
  const ref = viewing(status);
  if (anonymous) {
    return {
      text: ref ? `anonymous · read-only · ${ref}` : "anonymous · read-only",
      tooltip: ANONYMOUS_TOOLTIP,
      color: "gray",
    };
  }
  if (readOnly) {
    return {
      text: ref ? `read-only · viewing ${ref}` : "read-only",
      tooltip:
        "Your token cannot push: you can open, edit and run, but not save. " +
        "Log in again after you were granted write access.",
      color: "gray",
    };
  }
  if (status?.refKind === "TAG") {
    return {
      text: `edit · viewing ${ref}`,
      tooltip: "Tags are read-only. Create a branch to change this content.",
      color: "gray",
    };
  }
  return { text: "edit", tooltip: "Your token can push: save, commit and push.", color: "green" };
}

/**
 * The header of PLAN-rule-editor §5.3: [brand logo · kicker] repo · branch ▾ · mode ·
 * [Commit + Push (n)] · user · Log out · light/dark toggle. Commit + Push is hidden in read-only
 * mode — the server refuses it anyway (`403 READ_ONLY`). Logo and kicker come from the deployment's
 * brand (`/brand/brand.json`); the title is the app's own. The anonymous view shows a Log in
 * button in place of the user and Log out, and its branch button is disabled — the snapshot is
 * the default branch only (PLAN-feature-rule-editor-anonymous-read-ui.md ANR-C5).
 */
export function Header({
  info,
  viewer,
  status,
  unsavedCount,
  onOpenBranches,
  onCommitPush,
  onLogout,
  onLogin,
}: Props) {
  const anonymous = viewer.kind === "anonymous";
  const session = viewer.kind === "session" ? viewer.session : null;
  const readOnly = session?.mode !== "EDIT";
  const pending = pendingCount(status);
  const repo = info?.repository;
  const brand = useBrand();
  const mode = modeBadge(readOnly, status, anonymous);
  return (
    <Group h="100%" px="md" justify="space-between" wrap="nowrap">
      <Group gap="sm" wrap="nowrap">
        <BrandMark brand={brand} />
        <Text fw={600}>{repo ? `${repo.owner}/${repo.name}` : "coreJ rule editor"}</Text>
        <Tooltip
          label={anonymous ? ANONYMOUS_TOOLTIP : "Switch or create a branch, or review a tag"}
          multiline={anonymous}
          w={anonymous ? 320 : undefined}
        >
          {/* a disabled button fires no pointer events: the wrapper carries the tooltip */}
          <span>
            <Button
              variant="light"
              size="xs"
              onClick={onOpenBranches}
              aria-label="branch"
              disabled={anonymous}
            >
              {status?.branch ?? "…"} ▾
            </Button>
          </span>
        </Tooltip>
        <Tooltip label={mode.tooltip} multiline w={320}>
          <Badge color={mode.color} variant="light" aria-label="mode">
            {mode.text}
          </Badge>
        </Tooltip>
        {unsavedCount > 0 && (
          <Badge color="orange" variant="light">
            {unsavedCount} unsaved
          </Badge>
        )}
      </Group>
      <Group gap="sm" wrap="nowrap">
        {!readOnly && (
          <Button size="xs" onClick={onCommitPush} disabled={pending === 0}>
            Commit + Push{pending > 0 ? ` (${pending})` : ""}
          </Button>
        )}
        {session ? (
          <>
            <Text size="sm" c="dimmed">
              {session.name || session.login}
            </Text>
            <Button size="xs" variant="subtle" onClick={onLogout}>
              Log out
            </Button>
          </>
        ) : (
          <Button size="xs" onClick={onLogin}>
            Log in
          </Button>
        )}
        <ThemeToggle />
      </Group>
    </Group>
  );
}

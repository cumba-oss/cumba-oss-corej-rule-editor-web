import { Badge, Button, Group, Text, Tooltip } from "@mantine/core";
import type { ServiceInfoT, SessionInfoT, StatusT } from "../api/types";
import { BrandMark } from "../brand/BrandMark";
import { ThemeToggle } from "../brand/ThemeToggle";
import { useBrand } from "../brand/useBrand";

interface Props {
  info: ServiceInfoT | null;
  session: SessionInfoT;
  status: StatusT | null;
  /** Unsaved buffers, for the badge. */
  unsavedCount: number;
  onOpenBranches: () => void;
  onCommitPush: () => void;
  onLogout: () => void;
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

/**
 * The mode badge. A read-only session views a branch or a tag of the shared repository and owns
 * nothing on the server: the badge says what it views. The mode is decided at login and stays for
 * the session, so the tooltip says how a user who was granted write access gets it. An author who
 * opened a tag is told that the tag is read-only.
 */
export function modeBadge(
  readOnly: boolean,
  status: StatusT | null,
): { text: string; tooltip: string; color: string } {
  const ref = viewing(status);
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
 * brand (`/brand/brand.json`); the title is the app's own.
 */
export function Header({
  info,
  session,
  status,
  unsavedCount,
  onOpenBranches,
  onCommitPush,
  onLogout,
}: Props) {
  const readOnly = session.mode !== "EDIT";
  const pending = pendingCount(status);
  const repo = info?.repository;
  const brand = useBrand();
  const mode = modeBadge(readOnly, status);
  return (
    <Group h="100%" px="md" justify="space-between" wrap="nowrap">
      <Group gap="sm" wrap="nowrap">
        <BrandMark brand={brand} />
        <Text fw={600}>{repo ? `${repo.owner}/${repo.name}` : "coreJ rule editor"}</Text>
        <Tooltip label="Switch or create a branch, or review a tag">
          <Button variant="light" size="xs" onClick={onOpenBranches} aria-label="branch">
            {status?.branch ?? "…"} ▾
          </Button>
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
        <Text size="sm" c="dimmed">
          {session.name || session.login}
        </Text>
        <Button size="xs" variant="subtle" onClick={onLogout}>
          Log out
        </Button>
        <ThemeToggle />
      </Group>
    </Group>
  );
}

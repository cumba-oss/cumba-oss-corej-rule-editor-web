import { useState } from "react";
import { Anchor, Button, Group, List, Modal, Stack, Text, Textarea } from "@mantine/core";
import type { ChangedFileT, CommitInfoT, SessionInfoT } from "../api/types";
import type { ProblemError } from "../api/client";
import { LoginForm } from "./LoginForm";

/** A list of changed files, as the dialogs name them. */
function FileList({ files }: { files: ChangedFileT[] }) {
  return (
    <List size="sm" spacing={2}>
      {files.map((f) => (
        <List.Item key={f.path}>
          <Text span style={{ fontFamily: "var(--mantine-font-family-monospace)" }}>
            {f.path}
          </Text>
          <Text span c="dimmed" size="xs">
            {" "}
            {f.kind?.toLowerCase()}
          </Text>
        </List.Item>
      ))}
    </List>
  );
}

function CommitList({ commits }: { commits: CommitInfoT[] }) {
  return (
    <List size="sm" spacing={2}>
      {commits.map((c) => (
        <List.Item key={c.sha}>
          <Text span style={{ fontFamily: "var(--mantine-font-family-monospace)" }}>
            {c.sha?.slice(0, 7)}
          </Text>{" "}
          {c.message?.split("\n")[0]}
        </List.Item>
      ))}
    </List>
  );
}

// ---- "Push now?" after a save (§5.2) ---------------------------------------------------------

interface PushNowProps {
  opened: boolean;
  /** Message pre-filled from the changed rule ids. */
  suggestedMessage: string;
  onCommitPush: (message: string) => void;
  onLater: () => void;
  /** The server's retention of unsaved work, in words (`workspaceRetention.withWork`). */
  retention?: string | null;
}

/**
 * The retention rule for authors, shown under the push actions — the editor's own statement of it
 * (owner ruling RO-Q5 (c), PLAN-bugfix-rule-editor-no-storage-for-readonly): unsaved work is not
 * kept for ever, and it is not backed up. The time is the SERVER's
 * (`GET /api/info` → `workspaceRetention.withWork`, in words: "7 days", "36 hours"), never a
 * figure of this page: an operator sets it. Empty means this server never deletes unsaved work,
 * and absent that it did not say — then nothing is stated rather than something wrong.
 */
export function retentionStatement(withWork: string | null | undefined): string | null {
  if (!withWork) return null;
  return (
    `A workspace with unsaved (uncommitted or unpushed) work is deleted after ${withWork} without ` +
    "use; that work is lost. Push your work to keep it."
  );
}

function RetentionStatement({ withWork }: { withWork: string | null | undefined }) {
  const statement = retentionStatement(withWork);
  if (!statement) return null;
  return (
    <Text size="xs" c="dimmed" role="note">
      {statement}
    </Text>
  );
}

export function PushNowDialog({
  opened,
  suggestedMessage,
  onCommitPush,
  onLater,
  retention,
}: PushNowProps) {
  // The body is mounted only while the modal is open (Mantine unmounts closed content), so the
  // message state initialises from the suggestion on every open without an effect.
  return (
    <Modal opened={opened} onClose={onLater} title="Saved — push now?">
      <PushNowBody
        suggestedMessage={suggestedMessage}
        onCommitPush={onCommitPush}
        onLater={onLater}
        retention={retention}
      />
    </Modal>
  );
}

function PushNowBody({
  suggestedMessage,
  onCommitPush,
  onLater,
  retention,
}: Omit<PushNowProps, "opened">) {
  const [message, setMessage] = useState(suggestedMessage);
  return (
    <>
      <Stack gap="sm">
        <Text size="sm">
          The file is written to your workspace. Commit and push it now, or keep editing and push
          later from the header.
        </Text>
        <Textarea
          label="Commit message"
          rows={3}
          value={message}
          onChange={(e) => setMessage(e.currentTarget.value)}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onLater}>
            Later
          </Button>
          <Button onClick={() => onCommitPush(message)} disabled={!message.trim()}>
            Commit + Push
          </Button>
        </Group>
        <RetentionStatement withWork={retention} />
      </Stack>
    </>
  );
}

// ---- Commit + Push (header button) -----------------------------------------------------------

export interface CommitPushOutcome {
  pullRequestUrl?: string;
  /** The push was rejected as non-fast-forward: offer "Update from remote branch". */
  nonFastForward?: boolean;
  error?: string;
}

interface CommitPushProps {
  opened: boolean;
  onClose: () => void;
  uncommitted: ChangedFileT[];
  unpushed: CommitInfoT[];
  suggestedMessage: string;
  /** Commits (when there is something to commit) and pushes; resolves with what to show. */
  onCommitPush: (message: string) => Promise<CommitPushOutcome>;
  onUpdateFromRemote: () => Promise<boolean>;
  /** The server's retention of unsaved work, in words (`workspaceRetention.withWork`). */
  retention?: string | null;
}

export function CommitPushDialog({ opened, onClose, ...body }: CommitPushProps) {
  // Body mounted per open (see PushNowDialog): message and outcome start fresh each time.
  return (
    <Modal opened={opened} onClose={onClose} title="Commit + Push">
      <CommitPushBody onClose={onClose} {...body} />
    </Modal>
  );
}

function CommitPushBody({
  onClose,
  uncommitted,
  unpushed,
  suggestedMessage,
  onCommitPush,
  onUpdateFromRemote,
  retention,
}: Omit<CommitPushProps, "opened">) {
  const [message, setMessage] = useState(suggestedMessage);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<CommitPushOutcome | null>(null);

  const needsMessage = uncommitted.length > 0;

  async function run() {
    setBusy(true);
    setOutcome(await onCommitPush(message));
    setBusy(false);
  }

  async function update() {
    setBusy(true);
    const ok = await onUpdateFromRemote();
    setBusy(false);
    if (ok) setOutcome(null);
  }

  return (
    <>
      <Stack gap="sm">
        {uncommitted.length > 0 && (
          <>
            <Text size="sm" fw={600}>
              Saved, not committed
            </Text>
            <FileList files={uncommitted} />
          </>
        )}
        {unpushed.length > 0 && (
          <>
            <Text size="sm" fw={600}>
              Committed, not pushed
            </Text>
            <CommitList commits={unpushed} />
          </>
        )}
        {needsMessage && (
          <Textarea
            label="Commit message"
            rows={3}
            value={message}
            onChange={(e) => setMessage(e.currentTarget.value)}
          />
        )}
        {outcome?.error && (
          <Text c="red" size="sm">
            {outcome.error}
          </Text>
        )}
        {outcome?.nonFastForward && (
          <Group>
            <Button variant="light" onClick={update} loading={busy}>
              Update from remote branch
            </Button>
          </Group>
        )}
        {outcome?.pullRequestUrl && (
          <Text size="sm">
            Pushed.{" "}
            <Anchor href={outcome.pullRequestUrl} target="_blank" rel="noreferrer">
              Create a pull request
            </Anchor>
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {outcome?.pullRequestUrl ? "Close" : "Cancel"}
          </Button>
          {!outcome?.pullRequestUrl && (
            <Button
              onClick={run}
              loading={busy}
              disabled={(needsMessage && !message.trim()) || (!needsMessage && !unpushed.length)}
            >
              {needsMessage ? "Commit + Push" : "Push"}
            </Button>
          )}
        </Group>
        <RetentionStatement withWork={retention} />
      </Stack>
    </>
  );
}

// ---- A write after the server removed the workspace (409 WORKSPACE_EVICTED) --------------------

interface EvictedProps {
  /** The branch the removed workspace was on; null: the dialog is closed. */
  branch: string | null;
  /** The branch the session looks at now, where the refused write was headed. */
  current: string;
  /** Continue on the branch the workspace was on: the open tabs move with the user. */
  onContinue: () => void;
  /** Dismiss the server's notice and stay: the next save lands on the current branch. */
  onStay: () => void;
  onCancel: () => void;
}

/**
 * The server refused a write because this user's workspace was removed and the write is stamped
 * for another branch than the one it was on: the user decides where the edits go, nothing lands
 * silently on another branch.
 */
export function WorkspaceEvictedDialog({
  branch,
  current,
  onContinue,
  onStay,
  onCancel,
}: EvictedProps) {
  return (
    <Modal opened={branch !== null} onClose={onCancel} title="Your workspace was removed">
      <Stack gap="sm">
        <Text size="sm">
          The server removed your workspace while you were away. It was on <b>{branch}</b>; this tab
          is on <b>{current}</b>, so nothing was saved. Your edits are kept in this tab.
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="light" onClick={onStay}>
            Stay on {current}
          </Button>
          <Button onClick={onContinue}>Reload on {branch}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

// ---- Dirty tree on a branch switch / update (§5.2) --------------------------------------------

interface DirtyTreeProps {
  opened: boolean;
  files: ChangedFileT[];
  onCommitLocally: (message: string) => Promise<boolean>;
  /** Discards the saved changes of exactly `files`; resolves true when they are gone. */
  onDiscard: () => Promise<boolean>;
  onCancel: () => void;
}

/**
 * Branch switch and update need a CLEAN working tree (JGit carries changes across). The dialog
 * names the uncommitted files and offers *Commit locally* / *Discard* / *Cancel* (§5.2).
 * *Discard* asks again, naming every file whose saved changes will be lost, before it acts.
 */
export function DirtyTreeDialog({
  opened,
  files,
  onCommitLocally,
  onDiscard,
  onCancel,
}: DirtyTreeProps) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  async function commit() {
    setBusy(true);
    const ok = await onCommitLocally(message);
    setBusy(false);
    if (ok) setMessage("");
  }
  async function discard() {
    setBusy(true);
    const ok = await onDiscard();
    setBusy(false);
    if (ok) setConfirming(false);
  }
  function cancel() {
    setConfirming(false);
    onCancel();
  }
  const count = `${files.length} file${files.length === 1 ? "" : "s"}`;
  return (
    <Modal
      opened={opened}
      onClose={cancel}
      title={confirming ? "Discard saved changes?" : "Uncommitted changes"}
    >
      {confirming ? (
        <Stack gap="sm">
          <Text size="sm">
            The saved, uncommitted changes of these {count} will be lost: changed files go back to
            the last commit, new files are deleted. Open tabs of these files reload, so unsaved
            edits in them are lost too. This cannot be undone.
          </Text>
          <FileList files={files} />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirming(false)} disabled={busy}>
              Back
            </Button>
            <Button color="red" onClick={discard} loading={busy}>
              Discard {count}
            </Button>
          </Group>
        </Stack>
      ) : (
        <Stack gap="sm">
          <Text size="sm">
            Switching or updating needs a clean working tree, and these files hold saved,
            uncommitted changes. Commit them locally on the current branch first, discard them, or
            cancel.
          </Text>
          <FileList files={files} />
          <Textarea
            label="Commit message"
            rows={3}
            value={message}
            onChange={(e) => setMessage(e.currentTarget.value)}
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={cancel}>
              Cancel
            </Button>
            <Button
              color="red"
              variant="light"
              onClick={() => setConfirming(true)}
              disabled={busy || files.length === 0}
            >
              Discard…
            </Button>
            <Button onClick={commit} loading={busy} disabled={!message.trim()}>
              Commit locally
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

// ---- Leaving with work behind (§5.2 exit guard) ----------------------------------------------

interface LeaveProps {
  opened: boolean;
  title: string;
  /** What the user is about to do, e.g. "log out" or "switch to feature/x". */
  action: string;
  unsaved: string[];
  uncommitted: ChangedFileT[];
  unpushed: CommitInfoT[];
  onConfirm: () => void;
  onCancel: () => void;
}

/** Names the unsaved buffers, uncommitted files and unpushed commits that would be left behind. */
export function LeaveDialog({
  opened,
  title,
  action,
  unsaved,
  uncommitted,
  unpushed,
  onConfirm,
  onCancel,
}: LeaveProps) {
  return (
    <Modal opened={opened} onClose={onCancel} title={title}>
      <Stack gap="sm">
        {unsaved.length > 0 && (
          <>
            <Text size="sm" fw={600}>
              Unsaved buffers — their edits will be lost
            </Text>
            <List size="sm" spacing={2}>
              {unsaved.map((p) => (
                <List.Item key={p}>
                  <Text span style={{ fontFamily: "var(--mantine-font-family-monospace)" }}>
                    {p}
                  </Text>
                </List.Item>
              ))}
            </List>
          </>
        )}
        {uncommitted.length > 0 && (
          <>
            <Text size="sm" fw={600}>
              Saved, not committed — they stay in your workspace
            </Text>
            <FileList files={uncommitted} />
          </>
        )}
        {unpushed.length > 0 && (
          <>
            <Text size="sm" fw={600}>
              Committed, not pushed — they stay in your workspace
            </Text>
            <CommitList commits={unpushed} />
          </>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel}>
            Cancel
          </Button>
          <Button color="red" onClick={onConfirm}>
            {action}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

// ---- Session expired mid-edit (§5.2, review L4), and the anonymous view's login --------------

/**
 * Why the login dialog opens: a session was lost (`relogin`, worded from the 401); or, in the
 * anonymous view (PLAN-feature-rule-editor-anonymous-read-ui.md), the visitor asked to log in
 * (`login`), tried to save (`save`), or anonymous read went off (`modeOff`). The anonymous
 * purposes are a first login: they never say a session ended (ANR-C6).
 */
export type ReauthPurpose = "relogin" | "login" | "save" | "modeOff";

interface ReauthProps {
  opened: boolean;
  loginName: string;
  /** Why the session was lost (the 401's problem), when known; a plain expiry otherwise. */
  reason?: ProblemError | null;
  /** Why the dialog opens; `relogin` by default. */
  purpose?: ReauthPurpose;
  onLoggedIn: (session: SessionInfoT) => void;
  onCancel: () => void;
}

const KEPT = "Your buffers are kept — log in again and the save is retried.";

/** Kept through a first login from the anonymous view (ANR-Q2 (a)). */
const KEPT_ANONYMOUS = "Your open tabs and unsaved edits are kept.";

/**
 * The dialog's title and text. A first login from the anonymous view names what a login gives,
 * whatever `reason` says (a stale cookie's `SESSION_EVICTED` at landing never titles it, ANR-C6).
 * A re-login says why the session was lost: a plain expiry, or `401 SESSION_EVICTED` — the server
 * ended an idle session because of its session limit (`reason` `USER_LIMIT`: the user opened more
 * sessions than one user may hold; `EDIT_LIMIT`: another author logged in at the cap of edit
 * sessions).
 */
export function reauthText(
  reason?: ProblemError | null,
  purpose: ReauthPurpose = "relogin",
): { title: string; text: string } {
  switch (purpose) {
    case "login":
      return {
        title: "Log in",
        text: `You are not logged in. Log in with a personal access token to save, commit or switch branches. ${KEPT_ANONYMOUS}`,
      };
    case "save":
      return {
        title: "Log in to save",
        text: "Saving needs a login. Your edits are kept — log in and the save is retried; the default branch is read-only, so it may ask for a branch of your own first.",
      };
    case "modeOff":
      return {
        title: "Log in",
        text: `This instance no longer serves anonymous reading. Log in to continue. ${KEPT_ANONYMOUS}`,
      };
    case "relogin":
      break;
  }
  if (reason?.code !== "SESSION_EVICTED") {
    return { title: "Session expired", text: `Your session expired. ${KEPT}` };
  }
  const title = "Session ended by the session limit";
  switch (reason.extra.reason) {
    case "USER_LIMIT":
      return {
        title,
        text: `The server ended this session: you opened more sessions than one user may hold, and this one was used least recently. ${KEPT}`,
      };
    case "EDIT_LIMIT":
      return {
        title,
        text: `The server ended this session: it was idle when another author logged in, and the server already held the most edit sessions it allows. ${KEPT}`,
      };
    default:
      return { title, text: `The server ended this session because of its session limit. ${KEPT}` };
  }
}

/**
 * A 401 on Save keeps every buffer in the browser; this dialog re-authenticates, then the save
 * retries. The anonymous view logs in through it too (ANR-C6): the shell stays mounted, so the
 * tabs and their edits stay (ANR-Q2 (a)).
 */
export function ReauthDialog({
  opened,
  loginName,
  reason,
  purpose = "relogin",
  onLoggedIn,
  onCancel,
}: ReauthProps) {
  const { title, text } = reauthText(reason, purpose);
  const retries = purpose === "relogin" || purpose === "save";
  return (
    <Modal opened={opened} onClose={onCancel} title={title}>
      <Stack gap="sm">
        <Text size="sm">{text}</Text>
        <LoginForm
          initialLogin={loginName}
          onLoggedIn={onLoggedIn}
          submitLabel={retries ? "Log in and retry" : "Log in"}
        />
      </Stack>
    </Modal>
  );
}

// ---- Closing a dirty tab (§5.3) --------------------------------------------------------------

interface CloseTabProps {
  path: string | null;
  onDiscard: () => void;
  onCancel: () => void;
}

export function CloseDirtyTabDialog({ path, onDiscard, onCancel }: CloseTabProps) {
  return (
    <Modal opened={path !== null} onClose={onCancel} title="Close without saving?">
      <Stack gap="sm">
        <Text size="sm">
          <Text span style={{ fontFamily: "var(--mantine-font-family-monospace)" }}>
            {path}
          </Text>{" "}
          has unsaved edits.
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel}>
            Keep editing
          </Button>
          <Button color="red" onClick={onDiscard}>
            Close and discard
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

// ---- The save check (PLAN-feature-rule-editor-add-rule-action NR-Q6) -------------------------

/** One answer of a save-check question; `primary` is the default, the one Enter takes. */
export interface SaveCheckChoice {
  label: string;
  value: string;
  primary?: boolean;
}

/** A question the save asks before writing a rule: it asks once and never refuses. */
export interface SaveCheckQuestion {
  title: string;
  message: string;
  choices: SaveCheckChoice[];
}

interface SaveCheckProps {
  question: SaveCheckQuestion | null;
  /** The chosen value; closing the dialog answers `cancel`. */
  onChoose: (value: string) => void;
}

export function SaveCheckDialog({ question, onChoose }: SaveCheckProps) {
  return (
    <Modal opened={question !== null} onClose={() => onChoose("cancel")} title={question?.title}>
      {question && (
        <Stack gap="sm">
          <Text size="sm">{question.message}</Text>
          <Group justify="flex-end">
            {question.choices.map((c) => (
              <Button
                key={c.value}
                variant={c.primary ? "filled" : "default"}
                data-autofocus={c.primary ? true : undefined}
                onClick={() => onChoose(c.value)}
              >
                {c.label}
              </Button>
            ))}
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

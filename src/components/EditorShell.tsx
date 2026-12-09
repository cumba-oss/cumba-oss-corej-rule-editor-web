import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Alert, AppShell, Box, Button, Group, Tabs, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import {
  anonymousView,
  onUnauthorized,
  sessionEviction,
  type ProblemError,
  type RequestRef,
} from "../api/client";
import * as editor from "../api/editor";
import type {
  ChangedFileT,
  DiagnosticT,
  ExplorerTreeT,
  PackageRefT,
  RefKindT,
  RuleTemplateT,
  ServiceInfoT,
  SessionInfoT,
  StatusT,
  Viewer,
} from "../api/types";
import {
  expectationProposal,
  newScenarioFromRule,
  readExpectations,
  scenarioColumns,
} from "../engine/cdt";
import { markersOf, rangeOf } from "../engine/diagnostics";
import { addStandardsEntry } from "../engine/standardsEntry";
import {
  docsPathFor,
  rulePathOf,
  statusOf,
  type RunEntry,
  useAnalyses,
  useCatalogues,
  useRelated,
  useRuns,
  useSuite,
} from "../engine/useEngine";
import {
  activeTab,
  dirtyTabs,
  EMPTY_TABS,
  followOutcome,
  isDirty,
  kindOf,
  ruleIdOf,
  rulePathOfId,
  scenarioDirOf,
  scenarioRuleIdOf,
  tabsReducer,
  titleOf,
} from "../state/tabs";
import { useBeforeUnload } from "../util/useBeforeUnload";
import { AddRulesDialog } from "./AddRulesDialog";
import { BottomPanel } from "./BottomPanel";
import { BranchDialog } from "./BranchDialog";
import { CodeEditor } from "./CodeEditor";
import type { DerivedView } from "./editor/derivedWidgets";
import type { EngineContext } from "./editor/engineContext";
import { EngineBanner } from "./EngineBanner";
import { NewScenarioDialog, TakeExpectedDialog, type NewScenarioRequest } from "./ScenarioDialogs";
import { ScenarioEditor } from "./ScenarioEditor";
import {
  CloseDirtyTabDialog,
  CommitPushDialog,
  DirtyTreeDialog,
  LeaveDialog,
  PushNowDialog,
  ReauthDialog,
  SaveCheckDialog,
  WorkspaceEvictedDialog,
  type CommitPushOutcome,
  type ReauthPurpose,
  type SaveCheckQuestion,
} from "./Dialogs";
import { EditorTabs } from "./EditorTabs";
import { Explorer } from "./Explorer";
import { Header } from "./Header";
import { NewRuleDialog } from "./NewRuleDialog";
import { ANONYMOUS_READ_OFF_TEXT } from "./packageProblems";
import { PackagesPanel } from "./PackagesPanel";
import { SearchDialog } from "./SearchDialog";
import { WorkspaceNoticeBanner } from "./WorkspaceNotice";

interface Props {
  info: ServiceInfoT | null;
  /**
   * Who looks: a session, or a visitor of the anonymous view (PLAN-feature-rule-editor-anonymous-read-ui.md).
   * The shell stays mounted when an anonymous visitor logs in (ANR-Q2 (a)): the viewer changes.
   */
  viewer: Viewer;
  /**
   * A session was established: re-established after a 401 (the server rotated the id), or the
   * anonymous visitor logged in.
   */
  onSession: (session: SessionInfoT) => void;
  onLoggedOut: () => void;
}

/** A commit message pre-filled from the changed rule ids (§5.2). */
export function suggestMessage(uncommitted: ChangedFileT[]): string {
  const names = uncommitted
    .map((f) => f.path ?? "")
    .filter(Boolean)
    .map((p) => ruleIdOf(p) ?? p.slice(p.lastIndexOf("/") + 1));
  const unique = Array.from(new Set(names));
  if (unique.length === 0) return "";
  return `Update ${unique.slice(0, 5).join(", ")}${unique.length > 5 ? ", …" : ""}`;
}

function notifyProblem(title: string, problem: ProblemError): void {
  notifications.show({ color: "red", title, message: `${problem.detail} (${problem.code})` });
}

/** The id of the one "Preparing your workspace…" notification (shown, then hidden, by a save). */
const PREPARING = "preparing-workspace";

/** How long a rule's save waits for the analysis of exactly the text it writes (NR-Q6). */
export const SAVE_ANALYSIS_WAIT_MS = 5000;

/**
 * The forge refused this session's token when the server asked again (it re-checks read access
 * with the user's own token): the server ended the session, so the answer is `401 FORGE_REFUSED`
 * — not an expired session to re-enter a token for, but access that is gone.
 */
function forgeRefused(problem: ProblemError): boolean {
  return problem.status === 401 && problem.code === "FORGE_REFUSED";
}

interface DirtyTree {
  files: ChangedFileT[];
  retry: () => Promise<boolean>;
}

interface Leave {
  title: string;
  action: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/** The open login dialog: why it opened, the 401 behind it, and what to retry after the login. */
interface Reauth {
  purpose: ReauthPurpose;
  reason: ProblemError | null;
  retry: (() => void) | null;
}

/**
 * Whether a status or explorer answer is the anonymous snapshot's (`anonymous: true`). In a session
 * viewer that means the session ended: an expired cookie no longer authenticates, and while
 * anonymous read is on the server answers the snapshot instead of a 401 (ANR-C7, ANR-C10).
 */
function anonymousAnswer(answer: object): boolean {
  return "anonymous" in answer && answer.anonymous === true;
}

/**
 * Whether a status or explorer answer is a session's (`anonymous: false`). In the anonymous viewer
 * that means a session exists — another tab logged in, the cookie now carries it (review
 * RV-ANR-CR web R2). An answer without the field (an older server) is neither.
 */
function sessionAnswer(answer: object): boolean {
  return "anonymous" in answer && answer.anonymous === false;
}

/**
 * The anonymous view's reads answered `401 UNAUTHENTICATED` (or `ANONYMOUS_READ_OFF`): the server
 * no longer serves anonymous reading — a restart without the mode answers `UNAUTHENTICATED`, a
 * mode switched off by the probe `ANONYMOUS_READ_OFF` (review RV-ANR-CR web R1). Any other
 * endpoint's `UNAUTHENTICATED` means the SPA called one that needs a session.
 */
function modeEnded(problem: ProblemError, request: RequestRef): boolean {
  if (problem.code === "ANONYMOUS_READ_OFF") return true;
  return (
    problem.code === "UNAUTHENTICATED" &&
    request.method === "GET" &&
    (request.path.endsWith("/api/status") || request.path.endsWith("/api/explorer"))
  );
}

/**
 * A `401` the anonymous view's listener leaves alone: the login's own (its form shows the
 * problem) and the session probe's (`GET /api/session` asks whether a session exists — a `401`
 * there is the expected "none"), review RV-ANR-CR web R1 / R2.
 */
function ownedElsewhere(request: RequestRef): boolean {
  return (
    request.path.endsWith("/api/session/login") ||
    (request.method === "GET" && request.path.endsWith("/api/session"))
  );
}

/** A session view's status or explorer read was answered anonymously: the session expired. */
const EXPIRED_BEHIND_ANONYMOUS: ProblemError = {
  status: 401,
  code: "UNAUTHENTICATED",
  detail: "your session expired: the server answered the anonymous view",
  extra: {},
};

/**
 * The IDE composition of PLAN-rule-editor §5.3 and every flow of §5.2: open / edit / save,
 * Save → "Push now?", Commit + Push, branch switch with the clean-tree rule, the exit guard,
 * read-only mode (the server enforces it; the UI hides and explains), session expiry.
 *
 * Storage (PLAN-bugfix-rule-editor-no-storage-for-readonly): a read-only session, and an author
 * before the first save, view a branch or tag of the shared repository — the view FOLLOWS its ref,
 * so the Explorer reloads whenever a status read shows another head. An author's first save makes
 * their workspace on the server ("Preparing your workspace…"); the server's refusals around it
 * (`WORKSPACE_CAPACITY`, `WORKSPACE_EVICTED`, `TAG_VIEW`) keep the edits in the tab and say why.
 *
 * Anonymous view (PLAN-feature-rule-editor-anonymous-read-ui.md): a visitor without a session reads
 * the default branch's snapshot — open, search, run, export — read-only like a READ_ONLY session,
 * with no branch picker, no logout and no workspace notice. The view state comes from
 * `GET /api/status` as for a session (ANR-C7), so `epoch`, `seenAt` and the header need no special
 * path; `readOnly` and the anonymous UI follow `viewer.kind`, never `status.anonymous`. Logging in
 * keeps the shell, its tabs and their edits (ANR-Q2 (a)) and then loads the session's own view.
 */
export function EditorShell({ info, viewer, onSession, onLoggedOut }: Props) {
  const anonymous = viewer.kind === "anonymous";
  const session = viewer.kind === "session" ? viewer.session : null;
  const readOnly = anonymous || session?.mode !== "EDIT";
  const [status, setStatus] = useState<StatusT | null>(null);
  const [tree, setTree] = useState<ExplorerTreeT | null>(null);
  const [tabs, dispatch] = useReducer(tabsReducer, EMPTY_TABS);
  const current = activeTab(tabs);
  const unsaved = dirtyTabs(tabs);
  /** The tabs as last rendered, for the carry after a branch create (an async walk). */
  const tabsRef = useRef(tabs);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  const [searchOpen, setSearchOpen] = useState(false);
  const [branchOpen, setBranchOpen] = useState(false);
  const [pushNowFor, setPushNowFor] = useState<string | null>(null);
  const [commitPushOpen, setCommitPushOpen] = useState(false);
  const [dirtyTree, setDirtyTree] = useState<DirtyTree | null>(null);
  const [leave, setLeave] = useState<Leave | null>(null);
  /**
   * The login dialog, while open: a lost session (worded from its 401 — `SESSION_EVICTED` names
   * the limit) or the anonymous view's first login (ANR-C6), and what to retry after the login.
   */
  const [reauth, setReauth] = useState<Reauth | null>(null);
  /** The open login dialog, for the session adoption's promise callback (set below). */
  const openReauth = useRef<Reauth | null>(null);
  useEffect(() => {
    openReauth.current = reauth;
  }, [reauth]);
  /**
   * The retry of the last login, run after the re-render that login caused — never by the
   * dialog's handler itself, which still holds the closures of the viewer it replaced (RV-ANR H4).
   */
  const [pendingRetry, setPendingRetry] = useState<{ run: () => void } | null>(null);
  /** Anonymous read went off while the visitor read (`401 ANONYMOUS_READ_OFF`, ANR-C2). */
  const [modeOff, setModeOff] = useState(false);
  const modeOffSeen = useRef(false);
  /** The branch the removed workspace was on, while the user decides where a refused save goes. */
  const [evictedTo, setEvictedTo] = useState<string | null>(null);
  const [closingDirty, setClosingDirty] = useState<string | null>(null);
  const [newRuleFamily, setNewRuleFamily] = useState<string | null>(null);
  /** "New rule in this package": the package the template's Standards entry names, else null. */
  const [newRulePrefill, setNewRulePrefill] = useState<{
    standard: string;
    version: string;
  } | null>(null);
  /** The navigator's view: the Explorer's rules, or the packages (PLAN-feature-rule-editor-packaging). */
  const [navTab, setNavTab] = useState<"rules" | "packages">("rules");
  /** The package whose "add existing rules" dialog is open. */
  const [addRulesFor, setAddRulesFor] = useState<PackageRefT | null>(null);
  const [showAuthorities, setShowAuthorities] = useState(false);
  const [newScenario, setNewScenario] = useState<NewScenarioRequest | null>(null);
  /** The run the "take actual as expected" dialog is about: its scenario, branch and report. */
  const [takeExpected, setTakeExpected] = useState<RunEntry | null>(null);
  const [selectedScenarios, setSelectedScenarios] = useState<Record<string, string>>({});
  const [reveal, setReveal] = useState<{ path: string; d: DiagnosticT; seq: number } | null>(null);

  const uncommitted = useMemo(() => status?.uncommitted ?? [], [status]);
  const unpushed = useMemo(() => status?.unpushed?.commits ?? [], [status]);
  const anythingPending = unsaved.length > 0 || uncommitted.length > 0 || unpushed.length > 0;
  useBeforeUnload(anythingPending);

  // `.then` rather than `await`: the state updates happen in the callbacks, never synchronously
  // in the calling effect (react-hooks/set-state-in-effect).
  /**
   * The 401 the last status read answered, null when it did not: the session expired (§5.2,
   * review L4) or the server ended it at its session limit (`SESSION_EVICTED`). Either way the
   * `ReauthDialog` path, buffers kept — never the logged-out path of `FORGE_REFUSED` (RV-Q42-Q43 H2).
   */
  const sessionLost = useRef<ProblemError | null>(null);

  /**
   * The forge no longer lets this session read: the server ended the session. Back to the login
   * view, saying why — there is nothing to retry with the same token.
   */
  const loggedOut = useRef(onLoggedOut);
  useEffect(() => {
    loggedOut.current = onLoggedOut;
  }, [onLoggedOut]);
  // through a ref: this callback is a dependency of the status read, which must not be re-created
  // (and the mount effect re-run) whenever the parent renders with a new handler
  const accessLost = useCallback((problem: ProblemError): boolean => {
    if (!forgeRefused(problem)) return false;
    notifications.show({
      color: "red",
      title: "Access to the repository ended",
      message: `${problem.detail} Log in again.`,
      autoClose: false,
    });
    loggedOut.current();
    return true;
  }, []);

  /** Where the last status read found the session (`branch` + `head`); null before the first. */
  const seenAt = useRef<string | null>(null);
  /** What to reload when a status read finds the session on another head (set below). */
  const headMoved = useRef<(() => void) | null>(null);
  /** Reloads the view after a re-login the status or explorer read asked for (set below). */
  const reloadView = useRef<(() => void) | null>(null);
  /**
   * The viewer the reads below answer for — updated by the viewer-change effect, before the
   * deferred retry runs — and its generation: an answer to a read issued for the previous viewer
   * is dropped (a read in flight across the login would otherwise land in the session's view).
   */
  const shownViewer = useRef(viewer.kind);
  const viewerGen = useRef(0);

  /** The session probe of a lost session in flight (one per loss: status and explorer share it). */
  const lossProbe = useRef<Promise<void> | null>(null);
  /**
   * In a session viewer an anonymous answer means the session ended (ANR-C10): handled as a 401 —
   * `sessionLost` (set at once, so a caller awaiting the read sees the loss) and the login dialog,
   * which reloads the view after the login unless a save's dialog is open already. Why it ended
   * is asked of `GET /api/session` first: the server answers an evicted session's cookie there
   * with `401 SESSION_EVICTED` once (also recorded as `sessionEviction()`), so the dialog names the
   * session limit; any other answer keeps "Session expired" (review RV-ANR-CR rest M1).
   */
  const anonymousBehindSession = useCallback((): Promise<void> => {
    const prior = sessionLost.current;
    sessionLost.current = prior?.code === "SESSION_EVICTED" ? prior : EXPIRED_BEHIND_ANONYMOUS;
    if (lossProbe.current) return lossProbe.current;
    const probe = editor.session().then((s) => {
      lossProbe.current = null;
      if (s.problem?.code === "SESSION_EVICTED" && sessionLost.current) {
        sessionLost.current = s.problem;
      }
      const reason = sessionEviction() ?? sessionLost.current;
      setReauth(
        (open) => open ?? { purpose: "relogin", reason, retry: () => reloadView.current?.() },
      );
    });
    lossProbe.current = probe;
    return probe;
  }, []);

  const sessionAdopted = useRef(onSession);
  useEffect(() => {
    sessionAdopted.current = onSession;
  }, [onSession]);
  /** The session probe of a session answer in the anonymous view, while in flight. */
  const adoptProbe = useRef<Promise<void> | null>(null);
  /**
   * In the anonymous viewer a session's answer (`anonymous: false`) means the cookie carries a
   * session — another tab logged in. The answer never reaches the view; `GET /api/session` is
   * re-read: a session is adopted (`onSession` — the shell key stays, the viewer-change reload
   * runs), no session drops the answer (review RV-ANR-CR web R2). Reads still in flight for the
   * anonymous view are dropped from here on.
   *
   * Whether the view is still anonymous is the client's flag, which the gate sets the moment it
   * shows a viewer — not `shownViewer`, which changes only after React commits: a probe answering
   * between this tab's own login and that commit would adopt the probe's older session and replace
   * the shell (confirmation look RV-ANR-CR-CL L1). The adoption IS a login: an open login dialog
   * closes, a save's hands its retry to the deferred-retry path, the mode-off banner goes (L2).
   */
  const sessionBehindAnonymous = useCallback((): Promise<void> => {
    if (adoptProbe.current) return adoptProbe.current;
    const probe = editor.session().then((s) => {
      adoptProbe.current = null;
      if (s.problem || !anonymousView()) return;
      viewerGen.current += 1;
      sessionAdopted.current(s.data);
      const open = openReauth.current;
      if (open && open.purpose !== "relogin") {
        setReauth(null);
        if (open.purpose === "save" && open.retry) setPendingRetry({ run: open.retry });
      }
      modeOffSeen.current = false;
      setModeOff(false);
    });
    adoptProbe.current = probe;
    return probe;
  }, []);

  const refreshStatus = useCallback((): Promise<StatusT | null> => {
    const gen = viewerGen.current;
    return editor.status().then((r) => {
      if (gen !== viewerGen.current) return null;
      if (r.problem) {
        if (accessLost(r.problem)) return null;
        // SESSION_EVICTED is answered once; a later read of the same dead session answers
        // UNAUTHENTICATED, which must not erase why it ended before the dialog says so
        const prior = sessionLost.current;
        sessionLost.current =
          r.problem.status !== 401 ? null : prior?.code === "SESSION_EVICTED" ? prior : r.problem;
        if (!sessionLost.current) notifyProblem("Workspace status", r.problem);
        return null;
      }
      if (shownViewer.current === "session" && anonymousAnswer(r.data)) {
        // never into the view: the tree, the epoch and the run reports stay where they were
        return anonymousBehindSession().then(() => null);
      }
      if (shownViewer.current === "anonymous" && sessionAnswer(r.data)) {
        // a session's view never lands in the anonymous one: adopt the session, or drop it
        return sessionBehindAnonymous().then(() => null);
      }
      sessionLost.current = null;
      if (shownViewer.current === "anonymous") {
        // the mode serves again (ANR-Q4 (a)): the banner goes, a later loss asks again (R5)
        modeOffSeen.current = false;
        setModeOff(false);
      }
      setStatus(r.data);
      // a view of the shared repository follows its ref: another head is other content. (A
      // workspace's head moves only by this shell's own actions, which reload what they need.)
      const at = `${r.data.branch ?? ""}\u0000${r.data.head ?? ""}`;
      const moved = seenAt.current !== null && seenAt.current !== at;
      seenAt.current = at;
      if (moved && r.data.workspace === false) {
        headMoved.current?.();
        // the anonymous snapshot follows the default branch at most every refresh interval:
        // say so, the reload alone would change the visitor's view unexplained (ANR-C3)
        if (shownViewer.current === "anonymous") {
          notifications.show({
            color: "blue",
            title: "View updated",
            message: `The default branch moved on — the view now shows ${(r.data.head ?? "").slice(0, 7)}.`,
          });
        }
      }
      return r.data;
    });
  }, [accessLost, anonymousBehindSession, sessionBehindAnonymous]);

  const refreshTree = useCallback((): Promise<void> => {
    const gen = viewerGen.current;
    return editor.explorer().then((r) => {
      if (gen !== viewerGen.current) return;
      if (r.problem) notifyProblem("Explorer", r.problem);
      else if (shownViewer.current === "session" && anonymousAnswer(r.data))
        return anonymousBehindSession();
      else if (shownViewer.current === "anonymous" && sessionAnswer(r.data))
        return sessionBehindAnonymous();
      else setTree(r.data);
    });
  }, [anonymousBehindSession, sessionBehindAnonymous]);

  useEffect(() => {
    void refreshStatus();
    void refreshTree();
  }, [refreshStatus, refreshTree]);

  /**
   * The optimistic-concurrency stamp, always re-read from the server: a retry closure (dirty
   * tree → commit locally → switch) would otherwise carry the head it was created with.
   */
  const expect = useCallback(async (): Promise<editor.Expect | null> => {
    const s = await refreshStatus();
    if (!s?.branch || !s.head) return null;
    return { branch: s.branch, head: s.head };
  }, [refreshStatus]);

  // ---- the engine (phase 3) ------------------------------------------------------------------

  const epoch = status?.branch ?? "";
  /**
   * Bumped when the workspace changes under the caches without a branch switch (update from the
   * remote branch, a discard): the suite, related-rule, schema and function caches reload (review 9).
   */
  const [cacheGen, setCacheGen] = useState(0);
  // the viewer is part of the key: a login from the anonymous view reloads every cache (RV-ANR M1)
  const cacheKey = `${epoch}\u0000${cacheGen}\u0000${viewer.kind}`;
  const invalidateCaches = useCallback(() => setCacheGen((n) => n + 1), []);
  useEffect(() => {
    headMoved.current = () => {
      void refreshTree();
      invalidateCaches();
    };
    reloadView.current = () => {
      void refreshStatus();
      void refreshTree();
    };
  }, [refreshStatus, refreshTree, invalidateCaches]);
  const {
    byPath: analyses,
    retry: retryAnalysis,
    target: analysisTarget,
    forgetDisk,
  } = useAnalyses(tabs.tabs, current, epoch, cacheKey, info?.engine?.storeAvailable);
  const catalogues = useCatalogues(cacheKey, true);
  /** The rule the panel and the run are about: the active rule / docs tab's, or a scenario's. */
  const ruleId = current
    ? (ruleIdOf(rulePathOf(current) ?? "") ?? scenarioRuleIdOf(current.path))
    : null;
  const rulePath = ruleId ? rulePathOfId(ruleId) : null;
  const ruleTab = rulePath ? tabs.tabs.find((t) => t.path === rulePath) : undefined;
  const docsTab = rulePath ? tabs.tabs.find((t) => t.path === docsPathFor(rulePath)) : undefined;
  const analysisEntry = rulePath ? analyses[rulePath] : undefined;
  // The status describes what the active rule / docs tab shows: the buffers analysed (a lone docs
  // tab's rule as saved). A scenario tab has no analysis of its own.
  const analysisStatus =
    analysisTarget && analysisTarget.rulePath === rulePath
      ? statusOf(analysisEntry, analysisTarget.content, analysisTarget.docs)
      : "none";
  const analysis = analysisEntry?.analysis ?? null;
  const { entry: related } = useRelated(ruleId, cacheKey);
  const { entry: suite, reload: reloadSuite } = useSuite(ruleId, cacheKey);
  const runs = useRuns(epoch);
  const scenarios = suite?.value?.scenarios ?? [];
  const selectedScenario =
    (ruleId && selectedScenarios[ruleId]) ||
    (current?.kind === "scenario" ? current.path : null) ||
    scenarios[0]?.path ||
    null;
  const scenarioTab = selectedScenario
    ? tabs.tabs.find((t) => t.path === selectedScenario)
    : undefined;
  /** The rule's last run on this branch, bound to the scenario it ran (review 1). */
  const runEntry = rulePath ? runs.reports[rulePath] : undefined;
  const report = runEntry?.report;
  /** The report describes the selected scenario: only then can its expectations be taken. */
  const reportCurrent = !!runEntry && runEntry.scenarioPath === selectedScenario;
  /**
   * The scenario or rule buffer changed since the run (confirmation look): the proposal's rows
   * and keys may point elsewhere, so it cannot be taken. A scenario without an open tab is still
   * the file the run read; that is re-checked when the take opens it.
   */
  const reportChanged =
    !!runEntry &&
    (tabs.tabs.some(
      (t) => t.path === runEntry.scenarioPath && t.content !== runEntry.scenarioContent,
    ) ||
      (!!ruleTab && ruleTab.content !== runEntry.ruleContent));
  const runError = rulePath ? runs.errors[rulePath] : undefined;
  const canRun = !!ruleTab && !!selectedScenario && !runs.busy;

  const lookupCodelist = useCallback(
    (id: string) => editor.codelist(id).then((r) => (r.problem ? null : r.data)),
    [],
  );
  const engineContext = useMemo<EngineContext>(
    () => ({
      schema: catalogues.schema,
      functions: catalogues.functions,
      analysis,
      related: related?.value ?? null,
      lookupCodelist,
    }),
    [catalogues.schema, catalogues.functions, analysis, related, lookupCodelist],
  );
  const derivedView = useMemo<DerivedView>(
    () => ({ derived: analysis?.derived ?? null, status: analysisStatus, showAuthorities }),
    [analysis, analysisStatus, showAuthorities],
  );
  /**
   * The lint markers of the active tab — only from a FRESH analysis of exactly this buffer. While
   * an analysis is pending or failed the answer's lines describe other text, so `null` leaves the
   * editor's own set alone (CodeMirror maps it through the edits) instead of re-placing old
   * ranges on new lines (review 3b).
   */
  const markers = useMemo(() => {
    if (!current || (current.kind !== "rule" && current.kind !== "docs")) return [];
    if (analysisStatus === "pending" || analysisStatus === "failed") return null;
    if (analysisStatus === "none" || !analysis) return [];
    return markersOf(
      current.content,
      analysis.diagnostics ?? [],
      current.kind === "rule" ? "CHECK" : "DOCS",
    );
  }, [current, analysis, analysisStatus]);

  // ---- open / close -------------------------------------------------------------------------

  const openPath = useCallback(
    async (path: string) => {
      if (tabs.tabs.some((t) => t.path === path)) {
        dispatch({ type: "activate", path });
        return;
      }
      const gen = viewerGen.current;
      const r = await editor.readFile(path);
      if (r.problem) {
        if (!accessLost(r.problem)) notifyProblem(`Open ${path}`, r.problem);
        return;
      }
      // the file came from another head than the status shows: the view's ref moved on — or the
      // session ended and the snapshot answered. The status decides BEFORE the tab opens: a lost
      // session, or a view that changed viewer, opens nothing (review RV-ANR-CR web R4)
      const viewed = seenAt.current;
      if (r.data.head && viewed !== null && !viewed.endsWith(`\u0000${r.data.head}`)) {
        const s = await refreshStatus();
        if (!s && (sessionLost.current !== null || gen !== viewerGen.current)) return;
      }
      const content = r.data.content ?? "";
      dispatch({
        type: "open",
        tab: {
          path,
          kind: kindOf(path),
          title: titleOf(path),
          content,
          savedContent: content,
          blob: r.data.blob ?? null,
        },
      });
    },
    [tabs.tabs, accessLost, refreshStatus],
  );

  /**
   * A session viewer's search answered for another branch than the view's: the session ended and
   * the snapshot answered (or the view moved). The status decides, as for a file read (review
   * RV-ANR-CR web R4): when it finds the view on the answer's branch the hits are shown, otherwise
   * never. Returns the text the dialog shows instead, null to show the hits.
   */
  const checkSearch = useCallback(
    async (answer: { branch?: string }): Promise<string | null> => {
      if (shownViewer.current !== "session") return null;
      const viewed = seenAt.current;
      if (viewed === null || answer.branch === undefined) return null;
      if (viewed.startsWith(`${answer.branch}\u0000`)) return null;
      await refreshStatus();
      // the status read found the view on the answer's branch (the session moved): the hits are
      // the view's (confirmation look RV-ANR-CR-CL L3)
      if (seenAt.current?.startsWith(`${answer.branch}\u0000`)) return null;
      return "The view changed while searching — search again.";
    },
    [refreshStatus],
  );

  /**
   * Opens a new rule from the server's general template (NR-Q2): the check, the docs sidecar and
   * one scenario skeleton, each an unsaved tab that may be discarded alone; the check ends active.
   */
  function openNewRule(template: RuleTemplateT) {
    const checkPath = template.checkPath ?? "";
    const id = ruleIdOf(checkPath) ?? "";
    const scenarioPath = `${template.scenarioDir ?? ""}/${id}-invalid.cdt`;
    const opened: { path: string; kind: "rule" | "docs" | "scenario"; content: string }[] = [
      {
        path: scenarioPath,
        kind: "scenario",
        content: newScenarioFromRule(id, [], scenarioColumns(null, ["USUBJID"]), null, "violation"),
      },
      { path: template.docsPath ?? "", kind: "docs", content: template.docsText ?? "" },
      { path: checkPath, kind: "rule", content: template.checkText ?? "" },
    ];
    for (const t of opened) {
      dispatch({
        type: "open",
        tab: { ...t, title: titleOf(t.path), savedContent: "", blob: null },
      });
    }
    setSelectedScenarios((s) => ({ ...s, [id]: scenarioPath }));
    setNewRuleFamily(null);
    setNewRulePrefill(null);
  }

  /** The New rule dialog for a family, or — from the Packages panel — for one package of it. */
  function startNewRule(family: string, pkg: PackageRefT | null = null) {
    setNewRulePrefill(
      pkg?.standard && pkg.version ? { standard: pkg.standard, version: pkg.version } : null,
    );
    setNewRuleFamily(family);
  }

  /** Open a new, unsaved scenario tab in the rule's suite directory and make it the run target. */
  function openNewScenario(name: string, content: string) {
    if (!rulePath || !ruleId) return;
    const dir = scenarioDirOf(rulePath);
    const path = `${dir}/${name}`;
    dispatch({
      type: "open",
      tab: { path, kind: "scenario", title: titleOf(path), content, savedContent: "", blob: null },
    });
    setSelectedScenarios((s) => ({ ...s, [ruleId]: path }));
    setNewScenario(null);
  }

  /** Open / point into the document a diagnostic belongs to (DOCS → the docs tab, RE-Q3). */
  async function goToDiagnostic(d: DiagnosticT) {
    if (!rulePath) return;
    const path = d.document === "DOCS" ? docsPathFor(rulePath) : rulePath;
    await openPath(path);
    setReveal((r) => ({ path, d, seq: (r?.seq ?? 0) + 1 }));
  }
  const revealRange = useMemo(() => {
    if (!reveal || !current || current.path !== reveal.path) return undefined;
    const range = rangeOf(current.content, reveal.d);
    return range ? { from: range[0], to: range[1], seq: reveal.seq } : undefined;
  }, [reveal, current]);

  // ---- packages (PLAN-feature-rule-editor-packaging) -----------------------------------------

  /**
   * A packages request found the session gone: `FORGE_REFUSED` logs out, any other 401 opens the
   * re-authentication dialog with the reason the session ended (`SESSION_EVICTED` names the limit,
   * Q42) and retries after the login — the same path as a save's. In a session view that includes
   * `ANONYMOUS_READ_OFF` (an expired cookie on a reader endpoint while anonymous read is off).
   */
  const packagesAuthLost = useCallback(
    (problem: ProblemError, retry: () => void): boolean => {
      if (accessLost(problem)) return true;
      if (problem.status !== 401) return false;
      // the anonymous view had no session to lose: the 401 listener decides (a login dialog when
      // anonymous read went off), the panel words the problem for a visitor (ANR-C2)
      if (anonymous) return false;
      setReauth({ purpose: "relogin", reason: sessionEviction() ?? problem, retry });
      return true;
    },
    [accessLost, anonymous, setReauth],
  );

  /**
   * "Add existing rules" to a package: each chosen rule opens — or, already open, keeps its
   * buffer — with the package's `Standards` entry added as an unsaved edit the author reviews and
   * saves. A rule that names the package already is left alone; one whose `Standards` has no list
   * to add to opens unchanged, to add the entry by hand.
   */
  async function addRulesToPackage(pkg: PackageRefT, paths: string[]): Promise<void> {
    setAddRulesFor(null);
    const standard = pkg.standard ?? "";
    const version = pkg.version ?? "";
    const added: string[] = [];
    const present: string[] = [];
    const byHand: string[] = [];
    const failed: string[] = [];
    for (const [i, path] of paths.entries()) {
      const id = ruleIdOf(path) ?? path;
      const openTab = () => tabsRef.current.tabs.find((t) => t.path === path);
      let open = openTab();
      let content = "";
      let fresh: { savedContent: string; blob: string | null } | null = null;
      if (!open) {
        const r = await editor.readFile(path);
        if (r.problem) {
          if (packagesAuthLost(r.problem, () => void addRulesToPackage(pkg, paths.slice(i)))) {
            return;
          }
          failed.push(`${id} (${r.problem.detail})`);
          continue;
        }
        // the author may have opened the rule during the read: then its buffer (and any edit
        // made in it) gets the entry — an `open` would only activate that tab, the entry lost
        open = openTab();
        if (!open) {
          content = r.data.content ?? "";
          fresh = { savedContent: content, blob: r.data.blob ?? null };
        }
      }
      if (open) content = open.content;
      const outcome = addStandardsEntry(content, standard, version);
      if (outcome.kind === "present") {
        present.push(id);
        continue;
      }
      const text = outcome.kind === "added" ? outcome.text : content;
      if (outcome.kind === "added") added.push(id);
      else byHand.push(`${id} (${outcome.reason})`);
      if (fresh) {
        dispatch({
          type: "open",
          tab: { path, kind: kindOf(path), title: titleOf(path), content: text, ...fresh },
        });
      } else {
        dispatch({ type: "edit", path, content: text });
        dispatch({ type: "activate", path });
      }
    }
    const lines = [
      added.length > 0 ? `Added to ${added.join(", ")}: unsaved — review and save each.` : null,
      present.length > 0 ? `Already in the package: ${present.join(", ")}.` : null,
      byHand.length > 0 ? `Opened without the entry, add it by hand: ${byHand.join(", ")}.` : null,
      failed.length > 0 ? `Not opened: ${failed.join(", ")}.` : null,
    ].filter(Boolean);
    notifications.show({
      color: byHand.length > 0 || failed.length > 0 ? "orange" : "blue",
      title: `${standard} ${version} (${pkg.family ?? ""})`,
      message: lines.join(" "),
      autoClose: byHand.length > 0 || failed.length > 0 ? false : undefined,
    });
  }

  // ---- run (§5.7) ---------------------------------------------------------------------------

  const runSelected = useCallback(async () => {
    if (!ruleTab || !selectedScenario) return;
    if (runs.busy) {
      notifications.show({
        color: "yellow",
        title: "Run",
        message: "A run is already in progress.",
      });
      return;
    }
    let scenarioContent = scenarioTab?.content;
    if (scenarioContent === undefined) {
      const r = await editor.readFile(selectedScenario);
      if (r.problem) {
        notifyProblem(`Run ${selectedScenario}`, r.problem);
        return;
      }
      scenarioContent = r.data.content ?? "";
    }
    const docs = docsTab && isDirty(docsTab) ? docsTab.content : undefined;
    const result = await runs.run(
      { path: ruleTab.path, content: ruleTab.content, docs },
      { path: selectedScenario, content: scenarioContent },
    );
    if (result.error) {
      notifications.show({ color: "red", title: "Run failed", message: result.error });
    }
    // the run read the snapshot as it is now: another head than the view's means the default
    // branch moved on — the status read reloads the view and says so (ANR-C3)
    const viewed = seenAt.current;
    if (anonymous && result.head && viewed !== null && !viewed.endsWith(`\u0000${result.head}`)) {
      void refreshStatus();
    }
  }, [ruleTab, selectedScenario, runs, scenarioTab, docsTab, anonymous, refreshStatus]);

  const runRef = useRef(runSelected);
  useEffect(() => {
    runRef.current = runSelected;
  }, [runSelected]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F5") {
        e.preventDefault();
        void runRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /**
   * The diff dialog of "take actual as expected" — over the BUFFER of the scenario the report ran
   * (never merely the selected one), so that tab is opened first. A report of another scenario or
   * branch is refused (review 1).
   */
  async function requestTakeExpected() {
    if (!runEntry || !reportCurrent || reportChanged || runEntry.branch !== epoch) {
      notifications.show({
        color: "orange",
        title: "Take actual as expected",
        message: "The report is not the selected scenario's — run it first.",
      });
      return;
    }
    // not open yet: the file must still be what the run judged
    if (!tabs.tabs.some((t) => t.path === runEntry.scenarioPath)) {
      const r = await editor.readFile(runEntry.scenarioPath);
      if (r.problem || (r.data.content ?? "") !== runEntry.scenarioContent) {
        notifications.show({
          color: "orange",
          title: "Take actual as expected",
          message: "The scenario changed since this run — run again.",
        });
        return;
      }
    }
    await openPath(runEntry.scenarioPath);
    setTakeExpected(runEntry);
  }

  const takeTab = takeExpected
    ? tabs.tabs.find((t) => t.path === takeExpected.scenarioPath)
    : undefined;
  const proposal =
    takeExpected && takeTab
      ? expectationProposal(
          takeTab.content,
          takeExpected.report.expectations?.lines ?? [],
          proposedExpect(takeExpected.report),
        )
      : null;

  /** Confirmed: rewrite the expectation lines of the report's scenario buffer (never automatic). */
  async function writeExpectationsIntoBuffer() {
    const target = takeExpected;
    setTakeExpected(null);
    if (!target || !takeTab || !proposal) return;
    if (
      target.branch !== epoch ||
      runs.reports[rulePath ?? ""] !== target ||
      takeTab.content !== target.scenarioContent ||
      (ruleTab && ruleTab.content !== target.ruleContent)
    ) {
      notifications.show({
        color: "orange",
        title: "Take actual as expected",
        message: "The run is no longer current — nothing was written. Run the scenario again.",
      });
      return;
    }
    const before = takeTab.content;
    const r = await editor.cdtExpectations(before, proposal.lines, proposal.expect ?? undefined);
    if (r.problem) {
      notifyProblem("Take actual as expected", r.problem);
      return;
    }
    dispatch({ type: "edit", path: target.scenarioPath, content: r.data.content ?? before });
    dispatch({ type: "activate", path: target.scenarioPath });
  }

  /** Clone copies the source's BUFFER, so the source tab is opened first. */
  async function requestNewScenario(
    mode: "rule" | "clone",
    source?: { path?: string; name?: string },
  ) {
    if (mode === "clone" && source?.path) await openPath(source.path);
    setNewScenario({ mode, source });
  }

  function requestClose(path: string) {
    const tab = tabs.tabs.find((t) => t.path === path);
    if (tab && tab.content !== tab.savedContent) setClosingDirty(path);
    else dispatch({ type: "close", path });
  }

  // ---- save ---------------------------------------------------------------------------------

  // The latest `save`, for the re-authentication retry (a callback cannot name itself): the
  // retry saves the tab's buffer as it is THEN, through the save check again (RV-P31 H1) — the
  // user may have typed on while the login dialog was open.
  const saveRef = useRef<((path: string) => Promise<void>) | null>(null);

  const write = useCallback(
    async (path: string, content: string): Promise<void> => {
      const tab = tabs.tabs.find((t) => t.path === path);
      if (!tab) return;
      if (anonymous) {
        // "Log in to save": a first login, then this save again with the session's own save
        setReauth({ purpose: "save", reason: null, retry: () => void saveRef.current?.(path) });
        return;
      }
      if (readOnly) {
        notifications.show({
          color: "yellow",
          title: "Read-only mode",
          message: "Your token cannot push, so edits are not saved. You can still edit and run.",
        });
        return;
      }
      const at = await refreshStatus();
      if (!at?.branch || !at.head) {
        const lost = sessionLost.current;
        if (lost) {
          // the request that saw SESSION_EVICTED may have been another one (an analysis)
          setReauth({
            purpose: "relogin",
            reason: sessionEviction() ?? lost,
            retry: () => void saveRef.current?.(path),
          });
        }
        return;
      }
      const stamp: editor.Expect = { branch: at.branch, head: at.head };
      // an author's first save makes their workspace on the server: it copies the repository's
      // files once, which takes a moment — say so, once (afterwards the status names a workspace)
      const preparing = at.workspace === false && at.refKind !== "TAG";
      if (preparing) {
        notifications.show({
          id: PREPARING,
          loading: true,
          autoClose: false,
          withCloseButton: false,
          title: "Preparing your workspace…",
          message:
            "Your first save on this server sets up your own copy of the repository's files. Later saves are immediate.",
        });
      }
      const r = await editor.writeFile(path, content, tab.blob, stamp);
      if (preparing) notifications.hide(PREPARING);
      if (!r.problem) {
        // the baseline is the text written: keystrokes typed since stay unsaved (RV-P31 H1)
        dispatch({ type: "saved", path, blob: r.data.blob ?? "", content });
        // the write made the workspace again: the server dropped its notice of the removed one
        if (session?.notice) onSession({ ...session, notice: undefined });
        await refreshStatus();
        void refreshTree();
        // the suite rows show the saved scenarios' expectations, so any scenario save reloads it
        if (tab.kind === "scenario") {
          const id = scenarioRuleIdOf(path);
          if (id) reloadSuite(id);
        }
        if (tab.kind === "rule") forgetDisk(path);
        setPushNowFor(path);
        return;
      }
      const p = r.problem;
      if (accessLost(p)) {
        return;
      }
      if (p.status === 401) {
        setReauth({
          purpose: "relogin",
          reason: sessionEviction() ?? p,
          retry: () => void saveRef.current?.(path),
        });
      } else if (p.code === "WORKSPACE_CAPACITY") {
        // nothing was written: the tab stays dirty and the edits stay here
        notifications.show({
          color: "orange",
          title: "No room for a new workspace",
          message: p.detail,
          autoClose: false,
        });
      } else if (p.code === "WORKSPACE_EVICTED") {
        // the removed workspace was on another branch: the user decides where the edits go
        setEvictedTo(typeof p.extra.branch === "string" ? p.extra.branch : stamp.branch);
      } else if (p.code === "TAG_VIEW") {
        notifications.show({ color: "orange", title: "Tags are read-only", message: p.detail });
        setBranchOpen(true);
      } else if (p.code === "STALE") {
        const fresh = await editor.readFile(path);
        const gone = fresh.problem?.status === 404;
        if (!fresh.problem) {
          dispatch({
            type: "rebase",
            path,
            savedContent: fresh.data.content ?? "",
            blob: fresh.data.blob ?? null,
          });
        } else if (gone) {
          // deleted under us: the buffer becomes a new file, so the next save recreates it
          // instead of answering STALE forever (RE1, review MED-3)
          dispatch({ type: "rebase", path, savedContent: "", blob: null });
        }
        const now = await refreshStatus();
        // a 404 after a branch switched elsewhere is not a deletion: the other branch lacks it
        const switched = !!now?.branch && now.branch !== stamp.branch;
        let message =
          "The branch or head moved under this tab. Reloaded — save again to keep your edits.";
        if (gone && switched) {
          message = `The workspace switched from ${stamp.branch} to ${now.branch}, which has no ${path}. Your edits are kept — saving creates it on ${now.branch}.`;
        } else if (gone) {
          message =
            "The file was deleted under this tab. Your edits are kept — save again to recreate it.";
        }
        notifications.show({ color: "orange", title: "Workspace changed", message });
      } else if (p.code === "DEFAULT_BRANCH") {
        notifications.show({
          color: "orange",
          title: "Default branch is read-only",
          message:
            "Create a branch for your change — your unsaved edits move with you; it reaches the default branch through a PR.",
        });
        setBranchOpen(true);
      } else {
        notifyProblem(`Save ${path}`, p);
      }
    },
    // The three setters are listed because the React Compiler lint infers them as dependencies
    // of this callback (react-hooks/preserve-manual-memoization); they are stable, so the list
    // changes nothing at run time.
    [
      tabs.tabs,
      anonymous,
      readOnly,
      session,
      onSession,
      accessLost,
      refreshStatus,
      refreshTree,
      reloadSuite,
      forgetDisk,
      setPushNowFor,
      setReauth,
      setBranchOpen,
      setEvictedTo,
    ],
  );

  // ---- the save check (PLAN-feature-rule-editor-add-rule-action NR-Q6: ask once, never refuse)

  const [saveQuestion, setSaveQuestion] = useState<SaveCheckQuestion | null>(null);
  const answerRef = useRef<((value: string) => void) | null>(null);
  const ask = useCallback(
    (q: SaveCheckQuestion) =>
      new Promise<string>((resolve) => {
        answerRef.current = resolve;
        setSaveQuestion(q);
      }),
    [],
  );
  function answer(value: string) {
    setSaveQuestion(null);
    const resolve = answerRef.current;
    answerRef.current = null;
    resolve?.(value);
  }
  const analysesRef = useRef(analyses);
  useEffect(() => {
    analysesRef.current = analyses;
  }, [analyses]);

  /** The tab's buffer now (not as of the render that started an async save). */
  const bufferOf = (path: string): string | undefined =>
    tabsRef.current.tabs.find((t) => t.path === path)?.content;

  /**
   * What a rule's save writes, after asking about what it still lacks — or `null` when the user
   * cancels: empty template fields first — only for a new rule, never yet saved (RV-P31 M1: an
   * existing rule's explicit empties are the author's) — strip them, the default, or keep them;
   * then the fresh analysis of exactly the text to be written (its errors, a failed analysis, or
   * one still running after {@link SAVE_ANALYSIS_WAIT_MS}). The server never refuses such a save.
   * The strip's answer applies only to the text it was computed from: when the buffer moved on
   * during the round trip or the question, the strip is asked again of the buffer as it now is
   * (RV-P31 H1), so no keystroke is overwritten.
   */
  const checkRule = useCallback(
    async (
      path: string,
      content: string,
      docs: string | undefined,
      offerStrip: boolean,
    ): Promise<string | null> => {
      let text = content;
      while (offerStrip) {
        const s = await editor.stripEmpty(text);
        const removed = s.problem ? 0 : (s.data.removed ?? 0);
        if (s.problem || removed === 0) break;
        const choice = await ask({
          title: "Empty fields",
          message: `${removed} ${removed === 1 ? "field is" : "fields are"} still empty.`,
          choices: [
            { label: "Remove the empty fields and save", value: "strip", primary: true },
            { label: "Save as is", value: "keep" },
            { label: "Cancel", value: "cancel" },
          ],
        });
        if (choice !== "strip" && choice !== "keep") return null;
        const now = bufferOf(path);
        if (now === undefined) return null;
        if (now !== text) {
          // typed on meanwhile: this answer describes a text the buffer no longer holds
          text = now;
          continue;
        }
        if (choice === "strip") {
          text = s.data.text ?? text;
          dispatch({ type: "edit", path, content: text });
        }
        break;
      }
      const deadline = Date.now() + SAVE_ANALYSIS_WAIT_MS;
      let entry = analysesRef.current[path];
      while (statusOf(entry, text, docs) === "pending" && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
        entry = analysesRef.current[path];
      }
      const status = statusOf(entry, text, docs);
      let message: string | null = null;
      if (status === "pending") {
        message = "The analysis is still running. Save anyway?";
      } else if (status === "failed") {
        message = `The rule could not be analysed (${entry?.failed ?? "unknown"}). Save anyway?`;
      } else {
        const errors = (entry?.analysis?.diagnostics ?? []).filter((d) => d.severity === "ERROR");
        // one problem per distinct path of each document (a check and a docs problem at the
        // same path are two, RV-P31 L1); a diagnostic without a path is a problem of its own
        const n = new Set(
          errors.map((d, i) => {
            const at = d.path ?? null;
            return at === null ? `#${i}` : `${d.document ?? ""}:${at}`;
          }),
        ).size;
        if (n > 0) {
          message = `This rule still has ${n} ${n === 1 ? "problem" : "problems"} (first: ${errors[0].message ?? errors[0].code ?? ""}). Save anyway?`;
        }
      }
      if (message !== null) {
        const choice = await ask({
          title: "Save this rule?",
          message,
          choices: [
            { label: "Save anyway", value: "save", primary: true },
            { label: "Cancel", value: "cancel" },
          ],
        });
        if (choice !== "save") return null;
      }
      return text;
    },
    [ask],
  );

  // The save of each path in flight: a second save of the same path while the first is still
  // checking or writing joins it (RV-P31 L2) — no second question, no second write of one stamp.
  const savingRef = useRef(new Map<string, Promise<void>>());

  /** Save, from the button, the keyboard and every other path: a rule passes the save check. */
  const save = useCallback(
    (path: string): Promise<void> => {
      const inFlight = savingRef.current.get(path);
      if (inFlight) return inFlight;
      const run = async (): Promise<void> => {
        const tab = tabs.tabs.find((t) => t.path === path);
        if (!tab) return;
        if (readOnly || tab.kind !== "rule") {
          await write(path, tab.content);
          return;
        }
        const docsTab = tabs.tabs.find((t) => t.path === docsPathFor(path));
        const docs = docsTab && isDirty(docsTab) ? docsTab.content : undefined;
        const content = await checkRule(path, tab.content, docs, tab.blob === null);
        if (content !== null) await write(path, content);
      };
      const p = run().finally(() => savingRef.current.delete(path));
      savingRef.current.set(path, p);
      return p;
    },
    [tabs.tabs, readOnly, write, checkRule],
  );

  useEffect(() => {
    saveRef.current = save;
  }, [save]);

  // ---- the viewer: login from the anonymous view, anonymous read going off ---------------------

  /**
   * On a viewer change (the anonymous visitor logged in): the reads answer for the new viewer,
   * `seenAt` starts again — the session's view is not a moved head — and the status and the tree
   * reload; the caches reload by their key (RV-ANR M1). Declared after the `saveRef` effect and
   * before the deferred retry, so the retry's reads already answer for the session.
   */
  useEffect(() => {
    if (shownViewer.current === viewer.kind) return;
    shownViewer.current = viewer.kind;
    viewerGen.current += 1;
    seenAt.current = null;
    void refreshStatus();
    void refreshTree();
  }, [viewer.kind, refreshStatus, refreshTree]);

  /**
   * The deferred retry of a login (RV-ANR H4, RV-ANR-CL M1): effects run in declaration order, so
   * this one runs after the `saveRef` effect of the render the login caused — the retry saves
   * with the NEW `save` (the session's viewer, a re-login's session), never the one the dialog's
   * handler closed over. For every login dialog, a same-user re-login included. A retry runs once.
   */
  const retried = useRef<{ run: () => void } | null>(null);
  useEffect(() => {
    if (!pendingRetry || retried.current === pendingRetry) return;
    retried.current = pendingRetry;
    pendingRetry.run();
  }, [pendingRetry]);

  /**
   * The one 401 entry point (ANR-C2), in the anonymous view: `ANONYMOUS_READ_OFF` — or
   * `UNAUTHENTICATED` from the status or the Explorer, the mode no longer configured (a restart) —
   * opens the login dialog once — the shell stays, the buffers stay; a cancel leaves the banner,
   * and every later read answering the same changes nothing until a status read succeeds again.
   * The login's own 401 (its form shows it) and the session probe's are not this listener's. Any
   * other 401 means the SPA called an endpoint that needs a session: shown, never retried. In a
   * session view the callers' own handlers take a 401 as session loss (`ANONYMOUS_READ_OFF`
   * included, as `UNAUTHENTICATED`).
   */
  useEffect(() => {
    if (!anonymous) return undefined;
    return onUnauthorized((problem, request) => {
      if (ownedElsewhere(request)) return;
      if (modeEnded(problem, request)) {
        if (modeOffSeen.current) return;
        modeOffSeen.current = true;
        setModeOff(true);
        setReauth((open) => open ?? { purpose: "modeOff", reason: problem, retry: null });
        return;
      }
      notifications.show({
        color: "red",
        title: "Not available without a login",
        message: `${problem.detail} (${problem.code})`,
      });
    });
  }, [anonymous]);

  /**
   * The anonymous view re-reads its status when the window gets the focus: the snapshot follows
   * the default branch at most every refresh interval, so no timer (ANR-C3).
   */
  useEffect(() => {
    if (!anonymous) return undefined;
    const onFocus = () => void refreshStatus();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [anonymous, refreshStatus]);

  // ---- commit / push ------------------------------------------------------------------------

  const commitPush = useCallback(
    async (message: string): Promise<CommitPushOutcome> => {
      let stamp = await expect();
      if (!stamp) return { error: "Workspace status unavailable." };
      if ((status?.uncommitted?.length ?? 0) > 0) {
        const c = await editor.commit(message, stamp);
        if (c.problem) return { error: `${c.problem.detail} (${c.problem.code})` };
        const s = await refreshStatus();
        void refreshTree();
        if (!s?.branch || !s.head) return { error: "Workspace status unavailable." };
        stamp = { branch: s.branch, head: s.head };
      }
      const p = await editor.push(stamp);
      if (p.problem) {
        if (p.problem.code === "NON_FAST_FORWARD") {
          return { nonFastForward: true, error: p.problem.detail };
        }
        return { error: `${p.problem.detail} (${p.problem.code})` };
      }
      await refreshStatus();
      return { pullRequestUrl: p.data.pullRequestUrl ?? undefined };
    },
    [expect, status, refreshStatus, refreshTree],
  );

  const runUpdate = useCallback(
    async (
      update: (stamp: editor.Expect) => ReturnType<typeof editor.updateFromRemote>,
      title: string,
    ): Promise<boolean> => {
      const retry = async (): Promise<boolean> => {
        const stamp = await expect();
        if (!stamp) return false;
        const r = await update(stamp);
        if (r.problem) {
          if (r.problem.code === "DIRTY_TREE") {
            // the problem names paths only; the dialog lists kinds too, so read them fresh
            const fresh = await refreshStatus();
            setDirtyTree({ files: fresh?.uncommitted ?? uncommitted, retry });
            return false;
          }
          if (r.problem.code === "MERGE_CONFLICT") {
            const paths = (r.problem.extra.paths as string[] | undefined) ?? [];
            notifications.show({
              color: "red",
              title: `${title}: conflict`,
              message: `Aborted, nothing changed. Conflicting: ${paths.join(", ")}`,
            });
            return false;
          }
          notifyProblem(title, r.problem);
          return false;
        }
        await refreshStatus();
        void refreshTree();
        invalidateCaches();
        notifications.show({ color: "green", title, message: `${r.data.merge?.status ?? "done"}` });
        return true;
      };
      return retry();
    },
    [expect, uncommitted, refreshStatus, refreshTree, invalidateCaches],
  );

  // ---- branches -----------------------------------------------------------------------------

  /** Resolves true when there are no unsaved buffers, or the user chose to leave them behind. */
  const guardUnsaved = useCallback(
    (title: string, action: string): Promise<boolean> =>
      new Promise((resolve) => {
        if (unsaved.length === 0) {
          resolve(true);
          return;
        }
        setLeave({
          title,
          action,
          onConfirm: () => {
            setLeave(null);
            resolve(true);
          },
          onCancel: () => {
            setLeave(null);
            resolve(false);
          },
        });
      }),
    [unsaved.length],
  );

  /**
   * After a branch create from the default branch the tabs stay (PI-C1): every write there is
   * refused, so the work tree is clean and the new branch starts from the tabs' own base — unless
   * the default branch moved meanwhile. Each tab's file is re-read and `follow` decides, against
   * the state at dispatch time, what happens to the tab; the files whose edits now sit on a
   * different base are named.
   */
  const carryTabs = useCallback(async (): Promise<void> => {
    const moved: string[] = [];
    const recreated: string[] = [];
    for (const tab of tabsRef.current.tabs) {
      if (tab.blob === null) continue; // a new file: nothing to compare with
      const r = await editor.readFile(tab.path);
      if (r.problem && r.problem.status !== 404) {
        notifyProblem(`Reload ${tab.path}`, r.problem);
        continue;
      }
      const blob = r.problem ? null : (r.data.blob ?? null);
      const content = r.problem ? "" : (r.data.content ?? "");
      const latest = tabsRef.current.tabs.find((t) => t.path === tab.path);
      if (latest && followOutcome(latest, blob) === "rebase") {
        (blob === null ? recreated : moved).push(tab.path);
      }
      dispatch({ type: "follow", path: tab.path, content, blob });
    }
    if (moved.length > 0 || recreated.length > 0) {
      const parts: string[] = [];
      if (moved.length > 0) {
        parts.push(
          `Your edits now sit on the default branch's newer version of: ${moved.join(", ")}`,
        );
      }
      if (recreated.length > 0) {
        parts.push(`Deleted on the default branch — saving recreates: ${recreated.join(", ")}`);
      }
      notifications.show({ color: "orange", title: "Edits carried", message: parts.join(". ") });
    }
  }, []);

  /**
   * Runs a branch operation with a fresh stamp. `tabs` decides, against the very status the
   * stamp comes from, what happens to the open tabs once the op succeeded: `carry` them
   * ({@link carryTabs}), `close` them all, or `{ abort }` before the op with the reason shown
   * (the workspace is no longer where the caller's guard decided).
   */
  const branchOp = useCallback(
    async (
      op: (stamp: editor.Expect) => ReturnType<typeof editor.switchBranch>,
      title: string,
      tabs: (status: StatusT) => "carry" | "close" | { abort: string } = () => "close",
    ): Promise<boolean> => {
      const retry = async (): Promise<boolean> => {
        const s = await refreshStatus();
        if (!s?.branch || !s.head) return false;
        const stamp: editor.Expect = { branch: s.branch, head: s.head };
        const plan = tabs(s);
        if (typeof plan === "object") {
          notifications.show({ color: "orange", title: "Workspace changed", message: plan.abort });
          return false;
        }
        const r = await op(stamp);
        if (r.problem) {
          if (r.problem.code === "DIRTY_TREE") {
            // the problem names paths only; the dialog lists kinds too, so read them fresh
            const fresh = await refreshStatus();
            setDirtyTree({ files: fresh?.uncommitted ?? uncommitted, retry });
            return false;
          }
          notifyProblem(title, r.problem);
          return false;
        }
        if (plan === "carry") await carryTabs();
        else dispatch({ type: "closeAll" });
        await refreshStatus();
        void refreshTree();
        notifications.show({ color: "green", title, message: `Now on ${r.data.current}` });
        return true;
      };
      return retry();
    },
    [uncommitted, refreshStatus, refreshTree, carryTabs],
  );

  const switchBranch = useCallback(
    async (name: string, kind: RefKindT = "BRANCH"): Promise<boolean> => {
      const title = kind === "TAG" ? "Review tag" : "Switch branch";
      const to = kind === "TAG" ? `tag ${name}` : name;
      if (!(await guardUnsaved(title, `Discard unsaved edits and switch to ${to}`))) {
        return false;
      }
      return branchOp((stamp) => editor.switchBranch(name, stamp, kind), title);
    },
    [guardUnsaved, branchOp],
  );

  // ---- a removed workspace (the server's notice, 409 WORKSPACE_EVICTED) ----------------------

  /** Dismisses the server's notice of the removed workspace; the session keeps going where it is. */
  const dismissNotice = useCallback(async (): Promise<boolean> => {
    const r = await editor.dismissNotice();
    if (r.problem) {
      notifyProblem("Dismiss", r.problem);
      return false;
    }
    if (session) onSession({ ...session, notice: undefined });
    return true;
  }, [session, onSession]);

  /**
   * After a refused save: continue on the branch the removed workspace was on. The open tabs
   * move with the user ({@link carryTabs}) — the refusal exists so that no edit is lost or lands
   * elsewhere unasked.
   */
  async function continueOnEvictedBranch() {
    const branch = evictedTo;
    setEvictedTo(null);
    if (!branch) return;
    await branchOp(
      (stamp) => editor.switchBranch(branch, stamp),
      "Workspace removed",
      () => "carry",
    );
  }

  /** After a refused save: stay on the current branch; the notice goes, the next save lands here. */
  async function stayAfterEviction() {
    setEvictedTo(null);
    if (await dismissNotice()) {
      notifications.show({
        color: "green",
        title: "Workspace removed",
        message: "Staying on this branch — save again to keep your edits here.",
      });
    }
  }

  /**
   * From the default branch the open tabs move with the user (PI-C1: nothing can be saved there,
   * and the branch starts from the tabs' base); from a feature branch the new branch's content
   * differs from the tabs' base, so unsaved buffers are still left behind only on request.
   * The first status read only decides whether to ask; the carry is decided again from the status
   * the create's stamp comes from (inside `branchOp`'s retry). An unreadable status aborts (it is
   * reported by `refreshStatus`), and a workspace switched off the default branch in between
   * aborts too: the guard was skipped, so closing the tabs would lose the edits unasked.
   */
  const createBranch = useCallback(
    async (name: string): Promise<boolean> => {
      const s = await refreshStatus();
      if (!s?.branch || !s.head) return false;
      const guarded = s.branch !== s.defaultBranch;
      if (
        guarded &&
        !(await guardUnsaved("New branch", `Discard unsaved edits and create ${name}`))
      ) {
        return false;
      }
      return branchOp(
        (stamp) => editor.createBranch(name, stamp),
        "New branch",
        (now) => {
          if (now.branch === now.defaultBranch) return "carry";
          if (guarded) return "close";
          return {
            abort: `The workspace is now on ${now.branch}, not the default branch — nothing was created and your edits are kept. Try again.`,
          };
        },
      );
    },
    [refreshStatus, guardUnsaved, branchOp],
  );

  const deleteBranch = useCallback(async (name: string): Promise<boolean> => {
    const r = await editor.deleteBranch(name);
    if (r.problem) {
      notifyProblem("Delete branch", r.problem);
      return false;
    }
    notifications.show({ color: "green", title: "Delete branch", message: `Deleted ${name}` });
    return false; // keep the picker open with the refreshed list
  }, []);

  // ---- discard (dirty-tree dialog) ----------------------------------------------------------

  /** Reloads the open tabs of discarded files from the workspace; a deleted new file's tab closes. */
  async function reloadDiscarded(paths: string[]): Promise<void> {
    for (const path of paths) {
      if (!tabs.tabs.some((t) => t.path === path)) continue;
      const r = await editor.readFile(path);
      if (!r.problem) {
        dispatch({
          type: "reload",
          path,
          content: r.data.content ?? "",
          blob: r.data.blob ?? null,
        });
      } else if (r.problem.status === 404) {
        dispatch({ type: "close", path });
      } else {
        notifyProblem(`Reload ${path}`, r.problem);
      }
    }
  }

  /**
   * Discards exactly the files the dialog named. When they are no longer the workspace's
   * uncommitted files (another tab saved or committed) the server refuses with `STALE` and
   * discards nothing; the dialog then shows the current list and asks again.
   */
  async function discardDirtyTree(): Promise<boolean> {
    if (!dirtyTree) return false;
    const stamp = await expect();
    if (!stamp) return false;
    const paths = dirtyTree.files.map((f) => f.path ?? "").filter(Boolean);
    const r = await editor.discard(paths, stamp);
    if (r.problem) {
      if (r.problem.code !== "STALE") {
        notifyProblem("Discard", r.problem);
        return false;
      }
      const fresh = (await refreshStatus())?.uncommitted ?? [];
      if (fresh.length === 0) {
        setDirtyTree(null);
        void dirtyTree.retry();
        return true;
      }
      setDirtyTree({ ...dirtyTree, files: fresh });
      notifications.show({
        color: "orange",
        title: "Discard",
        message:
          "The uncommitted files changed since they were listed. Nothing was discarded — check the list and confirm again.",
      });
      return false;
    }
    await reloadDiscarded((r.data.discarded ?? []).map((f) => f.path ?? ""));
    await refreshStatus();
    void refreshTree();
    invalidateCaches();
    const retry = dirtyTree.retry;
    setDirtyTree(null);
    void retry();
    return true;
  }

  // ---- logout -------------------------------------------------------------------------------

  const doLogout = useCallback(async () => {
    setLeave(null);
    await editor.logout();
    onLoggedOut();
  }, [onLoggedOut]);

  function requestLogout() {
    if (anythingPending) {
      setLeave({
        title: "Log out with work behind?",
        action: "Log out",
        onConfirm: () => void doLogout(),
        onCancel: () => setLeave(null),
      });
    } else {
      void doLogout();
    }
  }

  // ---- render -------------------------------------------------------------------------------

  const suggested = suggestMessage(uncommitted);

  return (
    <AppShell header={{ height: 48 }} navbar={{ width: 300, breakpoint: 0 }} padding={0}>
      <AppShell.Header>
        <Header
          info={info}
          viewer={viewer}
          status={status}
          unsavedCount={unsaved.length}
          onOpenBranches={() => setBranchOpen(true)}
          onCommitPush={() => setCommitPushOpen(true)}
          onLogout={requestLogout}
          onLogin={() => setReauth({ purpose: "login", reason: null, retry: null })}
        />
      </AppShell.Header>
      <AppShell.Navbar>
        <Tabs
          value={navTab}
          onChange={(v) => setNavTab(v === "packages" ? "packages" : "rules")}
          keepMounted={false}
          style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}
        >
          <Tabs.List grow aria-label="navigator">
            <Tabs.Tab value="rules">Rules</Tabs.Tab>
            <Tabs.Tab value="packages">Packages</Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="rules" keepMounted style={{ flex: 1, minHeight: 0 }}>
            <Explorer
              tree={tree}
              onOpen={(p) => void openPath(p)}
              onSearch={() => setSearchOpen(true)}
              onNewRule={
                readOnly || status?.refKind === "TAG" ? undefined : (family) => startNewRule(family)
              }
            />
          </Tabs.Panel>
          <Tabs.Panel value="packages" style={{ flex: 1, minHeight: 0 }}>
            <PackagesPanel
              reloadKey={tree}
              canWrite={!readOnly && status?.refKind !== "TAG"}
              onNewRule={(pkg) => startNewRule(pkg.family ?? "", pkg)}
              onAddRules={setAddRulesFor}
              onWritten={() => void refreshStatus()}
              onAuthLost={packagesAuthLost}
            />
          </Tabs.Panel>
        </Tabs>
      </AppShell.Navbar>
      <AppShell.Main h="100vh" style={{ display: "flex", flexDirection: "column" }}>
        <WorkspaceNoticeBanner notice={session?.notice} onDismiss={() => void dismissNotice()} />
        {anonymous && modeOff && reauth === null && (
          <Alert color="orange" title="Anonymous reading ended" aria-label="anonymous read off">
            <Group justify="space-between" wrap="nowrap">
              <Text size="sm">{ANONYMOUS_READ_OFF_TEXT}</Text>
              <Button
                size="xs"
                onClick={() => setReauth({ purpose: "modeOff", reason: null, retry: null })}
              >
                Log in
              </Button>
            </Group>
          </Alert>
        )}
        <EngineBanner
          engine={info?.engine}
          branchLevel={tree ? (tree.languageLevel ?? null) : undefined}
        />
        <EditorTabs
          tabs={tabs.tabs}
          active={tabs.active}
          onActivate={(p) => dispatch({ type: "activate", path: p })}
          onClose={requestClose}
        />
        <Box style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
          {current ? (
            <>
              <Group gap="xs" px="xs" py={2} justify="space-between">
                <Text
                  size="xs"
                  c="dimmed"
                  style={{ fontFamily: "var(--mantine-font-family-monospace)" }}
                >
                  {current.path}
                </Text>
                <Group gap="xs">
                  {current.kind === "rule" && (
                    <Button
                      size="compact-xs"
                      variant={showAuthorities ? "light" : "subtle"}
                      onClick={() => setShowAuthorities((v) => !v)}
                      aria-pressed={showAuthorities}
                    >
                      {showAuthorities ? "Hide Authorities" : "Show Authorities"}
                    </Button>
                  )}
                  {ruleTab && (
                    <Button
                      size="compact-xs"
                      variant="light"
                      color="green"
                      onClick={() => void runSelected()}
                      disabled={!canRun}
                      loading={runs.busy}
                    >
                      Run (F5)
                    </Button>
                  )}
                  {current.kind === "rule" && docsPathOf(tree, current.path) && (
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      onClick={() => void openPath(docsPathOf(tree, current.path) ?? "")}
                    >
                      Open docs
                    </Button>
                  )}
                  <Button
                    size="compact-xs"
                    variant="light"
                    onClick={() => void save(current.path)}
                    disabled={current.content === current.savedContent}
                  >
                    Save (Ctrl+S)
                  </Button>
                </Group>
              </Group>
              {current.kind === "scenario" ? (
                <ScenarioEditor
                  key={current.path}
                  tab={current}
                  onChange={(content) => dispatch({ type: "edit", path: current.path, content })}
                  onSave={() => void save(current.path)}
                  analysis={analysis}
                  directives={catalogues.directives}
                />
              ) : (
                <CodeEditor
                  key={current.path}
                  label={current.title}
                  value={current.content}
                  onChange={(content) => dispatch({ type: "edit", path: current.path, content })}
                  onSave={() => void save(current.path)}
                  language={current.kind === "rule" || current.kind === "docs" ? "yaml" : undefined}
                  initialFoldKeys={current.kind === "rule" ? ["Authorities"] : undefined}
                  foldTrigger={current.path}
                  markers={markers}
                  engine={current.kind === "rule" ? engineContext : undefined}
                  derived={current.kind === "rule" ? derivedView : undefined}
                  reveal={revealRange}
                />
              )}
            </>
          ) : (
            <Box p="md">
              <Text c="dimmed">Open a rule from the Explorer, or search (🔍).</Text>
            </Box>
          )}
        </Box>
        <Box h={260} style={{ borderTop: "1px solid var(--mantine-color-default-border)" }}>
          <BottomPanel
            tab={current}
            ruleId={ruleId}
            suite={suite}
            selectedScenario={selectedScenario}
            onSelectScenario={(path) =>
              ruleId && setSelectedScenarios((s) => ({ ...s, [ruleId]: path }))
            }
            onOpen={(p) => void openPath(p)}
            onNewScenario={(mode, source) => void requestNewScenario(mode, source)}
            lastRuns={runs.lastRuns}
            report={report}
            reportScenario={runEntry?.scenarioPath}
            reportCurrent={reportCurrent}
            reportChanged={reportChanged}
            runError={runError}
            runBusy={runs.busy}
            canRun={canRun}
            onRun={() => void runSelected()}
            onTakeExpected={() => void requestTakeExpected()}
            analysis={analysisEntry}
            analysisStatus={analysisStatus}
            onRetryAnalysis={retryAnalysis}
            onGoToDiagnostic={(d) => void goToDiagnostic(d)}
            related={related}
          />
        </Box>
      </AppShell.Main>

      <SearchDialog
        opened={searchOpen}
        onClose={() => setSearchOpen(false)}
        onOpen={(p) => void openPath(p)}
        checkAnswer={checkSearch}
      />
      <BranchDialog
        opened={branchOpen && !anonymous}
        onClose={() => setBranchOpen(false)}
        canCreate={!readOnly}
        onSwitch={switchBranch}
        onCreate={createBranch}
        onDelete={deleteBranch}
      />
      <NewRuleDialog
        family={newRuleFamily}
        prefill={newRulePrefill}
        existingIds={tree?.families?.flatMap((f) => (f.rules ?? []).map((r) => r.id ?? "")) ?? []}
        openIds={tabs.tabs
          .filter((t) => t.kind === "rule" && t.blob === null)
          .map((t) => ruleIdOf(t.path) ?? "")}
        onCreate={openNewRule}
        onCancel={() => {
          setNewRuleFamily(null);
          setNewRulePrefill(null);
        }}
      />
      <AddRulesDialog
        pkg={addRulesFor}
        rules={tree?.families?.find((f) => f.name === addRulesFor?.family)?.rules ?? []}
        onAdd={(paths) => {
          if (addRulesFor) void addRulesToPackage(addRulesFor, paths);
        }}
        onCancel={() => setAddRulesFor(null)}
      />
      <SaveCheckDialog question={saveQuestion} onChoose={answer} />
      <PushNowDialog
        opened={pushNowFor !== null}
        suggestedMessage={suggested}
        retention={info?.workspaceRetention?.withWork}
        onLater={() => setPushNowFor(null)}
        onCommitPush={() => {
          setPushNowFor(null);
          setCommitPushOpen(true);
        }}
      />
      <CommitPushDialog
        opened={commitPushOpen}
        onClose={() => setCommitPushOpen(false)}
        retention={info?.workspaceRetention?.withWork}
        uncommitted={uncommitted}
        unpushed={unpushed}
        suggestedMessage={suggested}
        onCommitPush={commitPush}
        onUpdateFromRemote={() => runUpdate(editor.updateFromRemote, "Update from remote branch")}
      />
      <DirtyTreeDialog
        opened={dirtyTree !== null}
        files={dirtyTree?.files ?? []}
        onCancel={() => setDirtyTree(null)}
        onDiscard={discardDirtyTree}
        onCommitLocally={async (message) => {
          const stamp = await expect();
          if (!stamp || !dirtyTree) return false;
          const c = await editor.commit(message, stamp);
          if (c.problem) {
            notifyProblem("Commit locally", c.problem);
            return false;
          }
          await refreshStatus();
          const retry = dirtyTree.retry;
          setDirtyTree(null);
          void retry();
          return true;
        }}
      />
      <LeaveDialog
        opened={leave !== null}
        title={leave?.title ?? ""}
        action={leave?.action ?? ""}
        unsaved={unsaved.map((t) => t.path)}
        uncommitted={uncommitted}
        unpushed={unpushed}
        onConfirm={() => leave?.onConfirm()}
        onCancel={() => leave?.onCancel()}
      />
      <WorkspaceEvictedDialog
        branch={evictedTo}
        current={status?.branch ?? ""}
        onContinue={() => void continueOnEvictedBranch()}
        onStay={() => void stayAfterEviction()}
        onCancel={() => setEvictedTo(null)}
      />
      <ReauthDialog
        opened={reauth !== null}
        loginName={session?.login ?? ""}
        reason={reauth?.reason ?? null}
        purpose={reauth?.purpose}
        onCancel={() => setReauth(null)}
        onLoggedIn={(s) => {
          onSession(s);
          const retry = reauth?.retry ?? null;
          setReauth(null);
          // after the re-render with the new session: see the deferred-retry effect
          if (retry) setPendingRetry({ run: retry });
        }}
      />
      <NewScenarioDialog
        request={newScenario}
        ruleId={ruleId ?? ""}
        analysis={analysis}
        existing={scenarios.map((sc) => sc.name ?? "")}
        sourceText={
          newScenario?.source?.path
            ? (tabs.tabs.find((t) => t.path === newScenario.source?.path)?.content ?? null)
            : null
        }
        onCreate={openNewScenario}
        onCancel={() => setNewScenario(null)}
      />
      <TakeExpectedDialog
        opened={takeExpected !== null && proposal !== null}
        scenarioName={nameOf(takeExpected?.scenarioPath ?? "")}
        current={proposal?.current ?? []}
        proposed={proposal?.proposed ?? []}
        onConfirm={() => void writeExpectationsIntoBuffer()}
        onCancel={() => setTakeExpected(null)}
      />
      <CloseDirtyTabDialog
        path={closingDirty}
        onCancel={() => setClosingDirty(null)}
        onDiscard={() => {
          if (closingDirty) dispatch({ type: "close", path: closingDirty });
          setClosingDirty(null);
        }}
      />
    </AppShell>
  );
}

/** The file name of a path. */
function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The `expect=` a run proposes for its scenario: `expectations.expect`, else `testLine`'s token. */
function proposedExpect(report: RunEntry["report"]): string | null {
  const e = report.expectations;
  if (e?.expect) return e.expect;
  return e?.testLine ? readExpectations(e.testLine).expect : null;
}

/** The docs sidecar of a check path, from the Explorer tree (RE-Q3: opens as its own tab). */
export function docsPathOf(tree: ExplorerTreeT | null, rulePath: string): string | null {
  for (const family of tree?.families ?? []) {
    for (const rule of family.rules ?? []) {
      if (rule.path === rulePath) return rule.docsPath ?? null;
    }
  }
  return null;
}

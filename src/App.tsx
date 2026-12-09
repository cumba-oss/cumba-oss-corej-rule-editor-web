import { useCallback, useEffect, useRef, useState } from "react";
import { Center, Loader } from "@mantine/core";
import { forgetSessionEviction, setAnonymousView, type ApiResult } from "./api/client";
import * as editor from "./api/editor";
import type { ServiceInfoT, SessionInfoT, Viewer } from "./api/types";
import { EditorShell } from "./components/EditorShell";
import { LoginView } from "./components/LoginView";

/** How often the SPA re-reads `/api/info` while the server seeds its metadata store. */
export const SEEDING_POLL_MS = 5000;

/**
 * Whether the server is seeding its metadata store (`engine.seeding`: the first seed or a re-seed,
 * with or without an open store) — then the info is re-read until the seed ends, so the notice
 * follows it without a reload: the "no store" notice goes away, a failed seed's status shows.
 */
export function storeSeeding(info: ServiceInfoT | null): boolean {
  return info?.engine?.seeding === true;
}

/**
 * Request ids for answers that may arrive out of order: `next()` numbers a request, `accept(id)`
 * takes its answer only when no later request's answer was taken already.
 */
export function requestOrder() {
  let issued = 0;
  let accepted = 0;
  return {
    next: () => ++issued,
    accept: (id: number) => {
      if (id <= accepted) return false;
      accepted = id;
      return true;
    },
  };
}

/** Without a session: anonymous read when the info offers it, else the login page (null). */
function withoutSession(info: ServiceInfoT | null): Viewer | null {
  return info?.anonymousRead ? { kind: "anonymous" } : null;
}

/**
 * The viewer the gate's session read leads to. Only a `401` from `GET /api/session` means "no
 * session"; any other problem (a 5xx, the network) leaves it unknown — the login page, as before
 * anonymous read, never the anonymous view over a cookie that may still hold a live session
 * (review RV-ANR-CR web R2).
 */
function gateViewer(s: ApiResult<SessionInfoT>, info: ServiceInfoT | null): Viewer | null {
  if (!s.problem) return { kind: "session", session: s.data };
  return s.problem.status === 401 ? withoutSession(info) : null;
}

/**
 * Session gate: `GET /api/info` names the bound repository and whether it serves anonymous read,
 * `GET /api/session` says whether a session exists. A session ⇒ the editor for it; no session and
 * `info.anonymousRead` ⇒ the editor's anonymous view, read-only, with a Log in in its header
 * (PLAN-feature-rule-editor-anonymous-read-ui.md ANR-Q1 (a)); otherwise the login page.
 *
 * The shell's key is held here: kept when the anonymous visitor logs in and when the same user
 * logs in again — the shell stays mounted, its tabs and unsaved edits stay (ANR-Q2 (a)) — and
 * changed when a different user replaces the session, and on logout. A logout re-reads
 * `/api/info` (read once at mount otherwise, and while the store seeds) behind the loader: with
 * anonymous read on it lands on a fresh anonymous view, else on the login page. Only a `401` from
 * `/api/session` counts as "no session"; any other problem shows the login page.
 */
export default function App() {
  const [info, setInfo] = useState<ServiceInfoT | null>(null);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [shellKey, setShellKey] = useState(0);
  const [ready, setReady] = useState(false);
  /** The viewer as last shown, for the handlers (a ref: they must not change with it). */
  const shown = useRef<Viewer | null>(null);

  /**
   * Shows a viewer (null: the login page). The client learns the view — it scopes the CSRF retry
   * (ANR-C1) — and the anonymous view forgets a `SESSION_EVICTED` a stale cookie answered at
   * landing: no session of this visitor ended (ANR-C6).
   */
  const show = useCallback((next: Viewer | null) => {
    shown.current = next;
    setAnonymousView(next?.kind === "anonymous");
    if (next?.kind === "anonymous") forgetSessionEviction();
    setViewer(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([editor.info(), editor.session()]).then(([i, s]) => {
      if (cancelled) return;
      const fresh = i.problem ? null : i.data;
      if (fresh) setInfo(fresh);
      show(gateViewer(s, fresh));
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [show]);

  /** The shell established a session: a different user's is a fresh shell, any other keeps it. */
  const onSession = useCallback(
    (session: SessionInfoT) => {
      const prior = shown.current;
      if (prior?.kind === "session" && prior.session.id !== session.id) setShellKey((k) => k + 1);
      show({ kind: "session", session });
    },
    [show],
  );

  /**
   * Logged out (or the forge ended the access): a fresh shell for the view the info now offers.
   * The loader stands while the info is re-read — the ended session's shell must not stay on
   * screen, usable, in between (review RV-ANR-CR web R6).
   */
  const onLoggedOut = useCallback(() => {
    setReady(false);
    void editor.info().then((i) => {
      const fresh = i.problem ? null : i.data;
      if (fresh) setInfo(fresh);
      setShellKey((k) => k + 1);
      show(withoutSession(fresh));
      setReady(true);
    });
  }, [show]);

  const seeding = storeSeeding(info);
  const order = useRef(requestOrder());
  useEffect(() => {
    if (!seeding) return undefined;
    // an answer that lands after the poll stopped, or after a later poll's answer, is stale
    let cancelled = false;
    const timer = setInterval(() => {
      const id = order.current.next();
      void editor.info().then((i) => {
        if (cancelled || !order.current.accept(id)) return;
        if (!i.problem) setInfo(i.data);
      });
    }, SEEDING_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [seeding]);

  if (!ready) {
    return (
      <Center mih="100vh">
        <Loader aria-label="Loading" />
      </Center>
    );
  }
  if (!viewer) {
    return <LoginView info={info} onLoggedIn={onSession} />;
  }
  return (
    <EditorShell
      key={shellKey}
      info={info}
      viewer={viewer}
      onSession={onSession}
      onLoggedOut={onLoggedOut}
    />
  );
}

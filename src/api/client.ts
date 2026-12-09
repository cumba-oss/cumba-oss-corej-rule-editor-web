import createClient, { type Client, type Middleware } from "openapi-fetch";
import type { paths } from "./schema";

/** This page's origin (jsdom and a non-browser caller: `http://localhost`). */
function pageOrigin(): string {
  return typeof window !== "undefined" && window.location?.origin
    ? window.location.origin
    : "http://localhost";
}

/**
 * The API's origin from the deployment's runtime configuration (`public/config.js`, rewritten by
 * the nginx image from `API_BASE_URL`; PLAN-rule-editor-split-origin.md SO1), or `null` when it
 * names none — empty, absent, or not an http(s) URL. Only the origin is taken: the API lives
 * under `/api` of it. A set value that is unusable (one the browser's URL parser refuses although
 * the image let it through, e.g. `https://1.2.3.4.5`) falls back to this page's origin with a
 * console warning, so the operator's mistake is visible (review RV-O11-M L1).
 */
function configuredOrigin(): string | null {
  const value: unknown =
    typeof window !== "undefined" ? window.__CUMBA_EDITOR_CONFIG__?.apiBaseUrl : undefined;
  if (value === undefined || value === "") return null;
  try {
    if (typeof value === "string") {
      const url = new URL(value);
      if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
    }
  } catch {
    // reported below
  }
  console.warn(
    `config.js: apiBaseUrl ${JSON.stringify(value)} is not an http(s) URL; the API is taken from this page's origin`,
  );
  return null;
}

/**
 * The base URL of every request: the configured API origin, else this page's origin. The usual
 * shapes are same-origin — in dev the Vite server proxies `/api` → the rest app; in prod the SPA
 * is served from the rest jar's `static/` (bundled) or by a reverse proxy that forwards `/api`
 * (PLAN-rule-editor §4.2). The split shape (SPA and API on sibling subdomains of one site) sets
 * the API's origin in `config.js`; the rest app then lists the SPA's origin in
 * `editor.cors.allowed-origins`.
 */
function resolveBaseUrl(): string {
  return configuredOrigin() ?? pageOrigin();
}

/** Methods that carry a CSRF token (everything Spring Security treats as mutating). */
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

let csrfInfo: Promise<{ headerName: string; token: string }> | null = null;

/**
 * Drop the cached CSRF token, so the next mutating request reads it afresh. Called after login
 * and logout: the session changes there, and the SPA does not assume whether the token does.
 */
export function resetCsrf(): void {
  csrfInfo = null;
}

async function fetchCsrf(): Promise<{ headerName: string; token: string }> {
  const { data, response } = await getClient().GET("/api/session/csrf");
  if (!data?.token || !data.headerName) {
    throw new Error(`CSRF token unavailable (${response.status})`);
  }
  return { headerName: data.headerName, token: data.token };
}

/** The cached CSRF token, fetched when there is none; a failed fetch is not cached. */
function csrf(): Promise<{ headerName: string; token: string }> {
  if (!csrfInfo) {
    const fetched: Promise<{ headerName: string; token: string }> = fetchCsrf().catch(
      (e: unknown) => {
        // only this fetch's own failure is forgotten, never a later fetch that replaced it
        if (csrfInfo === fetched) csrfInfo = null;
        throw e;
      },
    );
    csrfInfo = fetched;
  }
  return csrfInfo;
}

/**
 * Whether the SPA shows the anonymous view (no session; PLAN-feature-rule-editor-anonymous-read-ui.md
 * ANR-Q1): set by the session gate whenever it picks the viewer. It decides the scope of the CSRF
 * retry (ANR-C1) and how a packages problem is worded for a visitor who never had a session.
 */
let anonymous = false;

/** Tell the client which view the SPA shows (called by the session gate). */
export function setAnonymousView(on: boolean): void {
  anonymous = on;
}

/** Whether the SPA shows the anonymous view (see {@link setAnonymousView}). */
export function anonymousView(): boolean {
  return anonymous;
}

/** The login request: its `403 CSRF` is retried in every view. */
function isLogin(request: Request): boolean {
  return new URL(request.url).pathname.endsWith("/api/session/login");
}

/** The problem `code` of a response, read from a clone (the body stays for openapi-fetch). */
async function problemCode(response: Response): Promise<string | null> {
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  return typeof body === "object" &&
    body !== null &&
    "code" in body &&
    typeof body.code === "string"
    ? body.code
    : null;
}

/** The answer a session view gets for a `403 CSRF` whose session is gone (see csrfMiddleware). */
function sessionExpired(): Response {
  return new Response(
    JSON.stringify({
      type: "about:blank",
      title: "Unauthorized",
      status: 401,
      code: "UNAUTHENTICATED",
      detail: "your session expired: log in again",
    }),
    { status: 401, headers: { "content-type": "application/problem+json" } },
  );
}

/**
 * The pristine copy of each request whose `403 CSRF` may be retried, taken before its body is
 * consumed (a sent request cannot be sent again).
 */
const retryable = new WeakMap<Request, Request>();

/**
 * The cached token promise each mutating request was sent with: a `403 CSRF` drops the cache only
 * while it still holds that promise, so concurrent refusals share ONE fresh token fetch instead of
 * each dropping the token the other just fetched (review RV-ANR-CR web R3).
 */
const sentWith = new WeakMap<Request, Promise<{ headerName: string; token: string }>>();

/**
 * Attaches the session's CSRF token to every mutating request, the login included — the server
 * refuses a mutating request without it (`403 CSRF`). The token is fetched lazily and cached
 * until {@link resetCsrf}; a failed fetch is not cached, so the next request retries.
 *
 * A `403 CSRF` (never `FORBIDDEN`) is answered by the server's CSRF filter before any controller,
 * so the request applied nothing (PLAN-feature-rule-editor-anonymous-read-ui.md ANR-F6, ANR-C1):
 * - in the anonymous view, and for the login in every view, the token died with the pre-login
 *   session (it lives 15 minutes idle): the token is read afresh and the request re-issued ONCE —
 *   the second answer stands, whatever it is; concurrent refusals share one fresh token (the
 *   cache is dropped only while it still holds the token the refused request carried);
 * - in a session view any other request's `403 CSRF` means the session timed out (no session, no
 *   token). It is never retried — a retry would quietly turn an expired login into anonymous
 *   answers from the default branch. `/api/session` is re-read: a `401` there turns the answer
 *   into `401 UNAUTHENTICATED`, so the caller's session-loss path (the re-login dialog) takes it;
 *   a live session leaves the `403` as it is.
 */
const csrfMiddleware: Middleware = {
  async onRequest({ request }) {
    if (!MUTATING.has(request.method)) return request;
    const cached = csrf();
    sentWith.set(request, cached);
    const { headerName, token } = await cached;
    request.headers.set(headerName, token);
    if (anonymous || isLogin(request)) retryable.set(request, request.clone());
    return request;
  },
  async onResponse({ request, response, options }) {
    if (response.status !== 403 || !MUTATING.has(request.method)) return undefined;
    if ((await problemCode(response)) !== "CSRF") return undefined;
    // single-flight: a concurrent refusal may have replaced the token already — keep that one
    if (csrfInfo === sentWith.get(request)) resetCsrf();
    sentWith.delete(request);
    const pristine = retryable.get(request);
    retryable.delete(request);
    if (pristine) {
      const { headerName, token } = await csrf();
      pristine.headers.set(headerName, token);
      return options.fetch(pristine);
    }
    const s = await getClient().GET("/api/session");
    return s.response.status === 401 ? sessionExpired() : undefined;
  },
};

/** The request each response answered, for the 401 listeners (see {@link requestOf}). */
const answered = new WeakMap<Response, Request>();

/**
 * Records which request a response answered. Registered first, so its `onResponse` runs last
 * (openapi-fetch runs them in reverse) and sees the response the caller gets — a CSRF retry's
 * included.
 */
const requestMiddleware: Middleware = {
  onResponse({ request, response }) {
    answered.set(response, request);
    return undefined;
  },
};

/** What a 401 answered: the request's method and its URL path (`/api/status`). */
export interface RequestRef {
  method: string;
  path: string;
}

/** The request a response answered; empty when it did not pass the client's middleware. */
function requestOf(response: Response): RequestRef {
  const request = answered.get(response);
  return request
    ? { method: request.method, path: new URL(request.url).pathname }
    : { method: "", path: "" };
}

let client: Client<paths> | undefined;

function getClient(): Client<paths> {
  if (!client) {
    const baseUrl = resolveBaseUrl();
    // Cross-origin, the session cookie rides only with credentials "include" (fetch's default is
    // "same-origin"); a same-origin request stays exactly as it was. The CSRF token comes from a
    // response body (fetchCsrf), never a cookie, so it needs nothing more.
    client = createClient<paths>(
      baseUrl === pageOrigin() ? { baseUrl } : { baseUrl, credentials: "include" },
    );
    client.use(requestMiddleware, csrfMiddleware);
  }
  return client;
}

/** The shared type-safe API client (lazy proxy over the real openapi-fetch client). */
export const api: Client<paths> = new Proxy({} as Client<paths>, {
  get(_target, prop: keyof Client<paths>) {
    return getClient()[prop];
  },
});

/**
 * A normalised API error. The rest app reports failures as RFC 9457 problems with a stable
 * `code` (rest README § The API); extra properties (`paths`, `branch`, `head`, …) ride along in
 * `extra` so a dialog can name the files or the current head.
 */
export interface ProblemError {
  status: number;
  code: string;
  detail: string;
  extra: Record<string, unknown>;
}

interface ProblemBody {
  status?: number;
  detail?: string;
  title?: string;
  code?: string;
  [key: string]: unknown;
}

const KNOWN = new Set(["type", "title", "status", "detail", "instance", "code"]);

/** Map an openapi-fetch error payload + Response into a {@link ProblemError}. */
export function toProblem(error: unknown, response: Response): ProblemError {
  const body = (typeof error === "object" && error !== null ? error : {}) as ProblemBody;
  const status = typeof body.status === "number" ? body.status : response.status;
  const detail = body.detail || body.title || response.statusText || `Request failed (${status})`;
  const code = typeof body.code === "string" ? body.code : `HTTP_${status}`;
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) if (!KNOWN.has(k)) extra[k] = v;
  return { status, code, detail, extra };
}

/** A discriminated result: either the typed `data`, or a normalised `problem`. */
export type ApiResult<T> =
  { data: T; problem?: undefined } | { data?: undefined; problem: ProblemError };

/**
 * The last `401 SESSION_EVICTED` any call answered, kept until a login succeeds. The server answers
 * it once, to whichever request of the ended session comes first — usually an analysis while the
 * author types — so the re-authentication dialog asks here why the session ended instead of
 * trusting the request that opened it (PLAN-feature-rule-editor-session-limits T2).
 */
let lastEviction: ProblemError | null = null;

/** The last `401 SESSION_EVICTED` since the last successful login, or null. */
export function sessionEviction(): ProblemError | null {
  return lastEviction;
}

/** Forget the last `SESSION_EVICTED`: a login succeeded, the new session is another one. */
export function forgetSessionEviction(): void {
  lastEviction = null;
}

/** A listener of the `401`s calls answer: the problem, and the request it answered. */
export type UnauthorizedListener = (problem: ProblemError, request: RequestRef) => void;

/** Listeners of every `401` a call answers (ANR-C2: one entry point; the shell decides). */
const unauthorizedListeners = new Set<UnauthorizedListener>();

/**
 * Subscribe to every `401` any {@link call} answers — the one place the editor shell hears that a
 * request needed a session (PLAN-feature-rule-editor-anonymous-read-ui.md ANR-C2). The callers
 * keep their own messages; the listener runs before the caller sees the problem, and is told which
 * request it answered (the login's own `401` is its form's business, review RV-ANR-CR web R1).
 * Returns the unsubscribe function.
 */
export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

/**
 * Run an openapi-fetch call and fold its `{ data, error, response }` into an {@link ApiResult}.
 * A thrown fetch error (network down, CSRF fetch failed) becomes a `NETWORK` problem so no
 * caller needs a try/catch.
 */
export async function call<T>(
  request: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<ApiResult<T>> {
  try {
    const { data, error, response } = await request;
    if (!response.ok) {
      const problem = toProblem(error, response);
      if (problem.status === 401) {
        if (problem.code === "SESSION_EVICTED") lastEviction = problem;
        const answeredBy = requestOf(response);
        for (const listener of [...unauthorizedListeners]) listener(problem, answeredBy);
      }
      return { problem };
    }
    return { data: data as T };
  } catch (e) {
    return {
      problem: {
        status: 0,
        code: "NETWORK",
        detail: e instanceof Error ? e.message : String(e),
        extra: {},
      },
    };
  }
}

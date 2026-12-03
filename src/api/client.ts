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

/**
 * Attaches the session's CSRF token to every mutating request, the login included — the server
 * refuses a mutating request without it (`403 CSRF`). The token is fetched lazily and cached
 * until {@link resetCsrf}; a failed fetch is not cached, so the next request retries.
 */
const csrfMiddleware: Middleware = {
  async onRequest({ request }) {
    if (!MUTATING.has(request.method)) return request;
    csrfInfo ??= fetchCsrf().catch((e: unknown) => {
      csrfInfo = null;
      throw e;
    });
    const { headerName, token } = await csrfInfo;
    request.headers.set(headerName, token);
    return request;
  },
};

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
    client.use(csrfMiddleware);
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
 * Run an openapi-fetch call and fold its `{ data, error, response }` into an {@link ApiResult}.
 * A thrown fetch error (network down, CSRF fetch failed) becomes a `NETWORK` problem so no
 * caller needs a try/catch.
 */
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

export async function call<T>(
  request: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<ApiResult<T>> {
  try {
    const { data, error, response } = await request;
    if (!response.ok) {
      const problem = toProblem(error, response);
      if (problem.status === 401 && problem.code === "SESSION_EVICTED") lastEviction = problem;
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

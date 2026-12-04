import { api, call, forgetSessionEviction, resetCsrf, type ApiResult } from "./client";
import type {
  AnalysedT,
  BranchesT,
  CdtTextT,
  CodelistLookupT,
  CommittedT,
  DatasetT,
  DiscardedT,
  DirectoryT,
  ExplorerTreeT,
  FileContentT,
  DirectivesT,
  ExportReportT,
  FunctionsT,
  PackageRefT,
  PackagesT,
  ParsedT,
  PushedT,
  RefKindT,
  RelatedT,
  RuleTemplateT,
  RunResultT,
  ScenariosT,
  SearchT,
  ServiceInfoT,
  SessionInfoT,
  StandardsWrittenT,
  StatusT,
  StrippedT,
  UpdatedT,
  WrittenT,
} from "./types";

/**
 * The optimistic-concurrency stamp every mutating request carries (rest README § Server-side
 * rules): the branch and HEAD the client believes it is on. A mismatch is `409 STALE`.
 */
export interface Expect {
  branch: string;
  head: string;
}

// ---- session ----------------------------------------------------------------------------

export function info(): Promise<ApiResult<ServiceInfoT>> {
  return call(api.GET("/api/info"));
}

export function session(): Promise<ApiResult<SessionInfoT>> {
  return call(api.GET("/api/session"));
}

/**
 * Logs in. The server changes the session id at login; whether the CSRF token survives that
 * change is the server's business, so the client never relies on either — it drops its cached
 * token and re-reads it with the next mutating request. It drops it BEFORE the login too: a
 * re-login follows a session that ended (timed out, or ended at the session limit), and the
 * cached token died with it — posting it would answer `403 CSRF` (PLAN-feature-rule-editor-session-limits T2).
 */
export async function login(loginName: string, token: string): Promise<ApiResult<SessionInfoT>> {
  resetCsrf();
  const result = await call(api.POST("/api/session/login", { body: { login: loginName, token } }));
  resetCsrf();
  if (!result.problem) forgetSessionEviction();
  return result;
}

export async function logout(): Promise<ApiResult<undefined>> {
  const result = await call(api.POST("/api/session/logout"));
  resetCsrf();
  return result;
}

/**
 * Dismisses the notice of a workspace the server removed (`SessionInfo.notice`): the server then
 * stops refusing writes stamped for another branch than the one that workspace was on
 * (`409 WORKSPACE_EVICTED`).
 */
export function dismissNotice(): Promise<ApiResult<undefined>> {
  return call(api.POST("/api/session/notice/dismiss"));
}

// ---- workspace --------------------------------------------------------------------------

export function status(): Promise<ApiResult<StatusT>> {
  return call(api.GET("/api/status"));
}

export function branches(fetch = false): Promise<ApiResult<BranchesT>> {
  return call(api.GET("/api/branches", { params: { query: { fetch } } }));
}

export function createBranch(name: string, expect: Expect): Promise<ApiResult<BranchesT>> {
  return call(api.POST("/api/branches", { body: { name, ...expect } }));
}

/**
 * Switches to a branch, or — `kind: "TAG"` — to a tag for review: the session's view moves to the
 * tag's commit, nothing on disk changes, and every write is `409 TAG_VIEW` until the session is
 * back on a branch.
 */
export function switchBranch(
  name: string,
  expect: Expect,
  kind: RefKindT = "BRANCH",
): Promise<ApiResult<BranchesT>> {
  const body = kind === "TAG" ? { name, kind, ...expect } : { name, ...expect };
  return call(api.POST("/api/branches/switch", { body }));
}

export function deleteBranch(name: string): Promise<ApiResult<BranchesT>> {
  return call(api.POST("/api/branches/delete", { body: { name } }));
}

export function updateFromDefault(expect: Expect): Promise<ApiResult<UpdatedT>> {
  return call(api.POST("/api/branches/update-from-default", { body: expect }));
}

export function updateFromRemote(expect: Expect): Promise<ApiResult<UpdatedT>> {
  return call(api.POST("/api/branches/update-from-remote", { body: expect }));
}

export function commit(message: string, expect: Expect): Promise<ApiResult<CommittedT>> {
  return call(api.POST("/api/commit", { body: { message, ...expect } }));
}

/**
 * Discards every saved, uncommitted change under the editable trees: tracked files go back to
 * HEAD, new ones are deleted. `paths` are the files the user confirmed losing; when they are no
 * longer the workspace's uncommitted files the server answers `409 STALE` with the current
 * `paths`, and nothing is discarded.
 */
export function discard(paths: string[], expect: Expect): Promise<ApiResult<DiscardedT>> {
  return call(api.POST("/api/discard", { body: { paths, ...expect } }));
}

export function push(expect: Expect): Promise<ApiResult<PushedT>> {
  return call(api.POST("/api/push", { body: expect }));
}

// ---- files ------------------------------------------------------------------------------

export function listDirectory(path: string): Promise<ApiResult<DirectoryT>> {
  return call(api.GET("/api/files", { params: { query: { path } } }));
}

export function readFile(path: string): Promise<ApiResult<FileContentT>> {
  return call(api.GET("/api/files/content", { params: { query: { path } } }));
}

/** Writes a file; `blob` is the id of the content being replaced, `null` when creating. */
export function writeFile(
  path: string,
  content: string,
  blob: string | null,
  expect: Expect,
): Promise<ApiResult<WrittenT>> {
  return call(
    api.PUT("/api/files/content", {
      body: { path, content, blob: blob ?? undefined, ...expect },
    }),
  );
}

// ---- templates (PLAN-feature-rule-editor-add-rule-action) -------------------------------

/**
 * A new rule's check and docs from the server's general template, for a typed id; the ids of the
 * unsaved tabs go along, so an id already open is refused (409 `RULE_EXISTS`) like a taken one.
 */
export function ruleTemplate(
  id: string,
  openIds: string[],
  prefill?: { standard: string; version: string } | null,
): Promise<ApiResult<RuleTemplateT>> {
  // "new rule in this package": the template's first Standards entry names the package
  // (PLAN-feature-rule-editor-packaging; a TIG leg package as Name TIG + its Substandard)
  const query = prefill
    ? { id, openIds, standard: prefill.standard, version: prefill.version }
    : { id, openIds };
  return call(api.GET("/api/templates/rule", { params: { query } }));
}

/** The text without the fields still empty, and how many it lost. */
export function stripEmpty(text: string): Promise<ApiResult<StrippedT>> {
  return call(api.POST("/api/templates/strip", { body: { text } }));
}

// ---- corpus -----------------------------------------------------------------------------

export function explorer(): Promise<ApiResult<ExplorerTreeT>> {
  return call(api.GET("/api/explorer"));
}

/** The semantic filters of the search dialog (§5.3); every one is optional. */
export interface SearchFilters {
  variable?: string;
  scope?: string;
  function?: string;
  status?: string;
  standard?: string;
  version?: string;
  noScenarios?: boolean;
}

export function search(
  q: string,
  filters: SearchFilters = {},
  limit = 100,
): Promise<ApiResult<SearchT>> {
  const query: Record<string, string | number | boolean> = { q, limit };
  for (const [k, v] of Object.entries(filters)) {
    if (v !== undefined && v !== "" && v !== false) query[k] = v;
  }
  return call(api.GET("/api/search", { params: { query } }));
}

// ---- the engine (phase 3) ---------------------------------------------------------------

/** Analyses a rule buffer (and the docs buffer when the client holds a dirty one): §5.4. */
export function analyse(
  path: string,
  content: string,
  docs?: string,
): Promise<ApiResult<AnalysedT>> {
  return call(api.POST("/api/analyse", { body: { path, content, docs } }));
}

export function functions(): Promise<ApiResult<FunctionsT>> {
  return call(api.GET("/api/engine/functions"));
}

/** The `.cdt` scenario directives: the engine's names joined with the branch's directive reference. */
export function cdtDirectives(): Promise<ApiResult<DirectivesT>> {
  return call(api.GET("/api/engine/cdt-directives"));
}

/** The branch's `rule-check.schema.json`; `404 NO_SCHEMA` when the branch carries none. */
export function schema(): Promise<ApiResult<Record<string, unknown>>> {
  return call(api.GET("/api/engine/schema")) as Promise<ApiResult<Record<string, unknown>>>;
}

export function codelist(codelistId: string, term?: string): Promise<ApiResult<CodelistLookupT>> {
  return call(api.GET("/api/engine/ct", { params: { query: { codelist: codelistId, term } } }));
}

export function scenarios(rule: string): Promise<ApiResult<ScenariosT>> {
  return call(api.GET("/api/scenarios", { params: { query: { rule } } }));
}

export function related(rule: string): Promise<ApiResult<RelatedT>> {
  return call(api.GET("/api/related", { params: { query: { rule } } }));
}

export function cdtParse(content: string): Promise<ApiResult<ParsedT>> {
  return call(api.POST("/api/cdt/parse", { body: { content } }));
}

/**
 * Rewrites one dataset block of the text from the grid, addressed by its position in the parse's
 * `datasets` (a scenario may hold two blocks of one name); `400 CDT_UNREPRESENTABLE` is a refusal,
 * and so is `400 CDT_HEADER_READ_ONLY` (label / attrs / fence differ from the block's — read-only).
 */
export function cdtSplice(
  content: string,
  dataset: DatasetT,
  index: number,
): Promise<ApiResult<CdtTextT>> {
  return call(api.POST("/api/cdt/splice", { body: { content, dataset, index } }));
}

/**
 * Replaces the `#expectViolation*` lines and, with `expect`, the `#test` line's `expect=` —
 * called only after the user confirmed the diff.
 */
export function cdtExpectations(
  content: string,
  lines: string[],
  expect?: string,
): Promise<ApiResult<CdtTextT>> {
  return call(api.POST("/api/cdt/expectations", { body: { content, lines, expect } }));
}

/** Runs the rule buffer against the scenario buffer (O8): one rule, one scenario. */
export function run(
  path: string,
  content: string,
  scenarioPath: string,
  scenarioContent: string,
  docs?: string,
): Promise<ApiResult<RunResultT>> {
  return call(
    api.POST("/api/run", { body: { path, content, docs, scenarioPath, scenarioContent } }),
  );
}

// ---- packages (PLAN-feature-rule-editor-packaging) --------------------------------------

/**
 * The view's rule packages (each with its rule count, declared standards, released and
 * uncommitted markers), the families a package can be created in, and the entries of
 * `rules-src/package-standards.json` with the blob a standards write sends back.
 */
export function packages(): Promise<ApiResult<PackagesT>> {
  return call(api.GET("/api/packages"));
}

/** One standard's entry of `rules-src/package-standards.json`, as the wizard sends it. */
export interface StandardsWrite {
  standard: string;
  primary: string[];
  companionByVersion: Record<string, string[]>;
  /** Set by the New package wizard: the package must not exist yet (409 `PACKAGE_EXISTS`). */
  create?: { family: string; version: string };
}

/**
 * Writes one standard's entry of `rules-src/package-standards.json` (edit mode). `blob` is the
 * file's blob from {@link packages} (`null` when the branch has none); a moved branch, head or
 * blob is `409 STALE`. The answer lists the packages the entry declares standards for — the
 * created package first.
 */
export function writeStandards(
  entry: StandardsWrite,
  blob: string | null,
  expect: Expect,
): Promise<ApiResult<StandardsWrittenT>> {
  return call(
    api.PUT("/api/packages/standards", {
      body: { ...entry, blob: blob ?? undefined, ...expect },
    }),
  );
}

/** A successful export: the zip, the name the server gave it, and its summary header. */
export interface Exported {
  zip: Blob;
  fileName: string;
  /** The `X-Export-Report` header, or null when it is missing or unreadable. */
  report: ExportReportT | null;
}

/** The file name of a `Content-Disposition` header, else `rules.zip`. */
export function dispositionFileName(header: string | null): string {
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header ?? "");
  if (!m) return "rules.zip";
  try {
    return decodeURIComponent(m[1].trim());
  } catch {
    return m[1].trim();
  }
}

/** The `X-Export-Report` header parsed; a missing or malformed one is `null`, never a throw. */
export function parseExportReport(header: string | null): ExportReportT | null {
  if (!header) return null;
  try {
    const raw = JSON.parse(header) as Partial<ExportReportT> | null;
    if (!raw || typeof raw !== "object") return null;
    const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
    const count = (v: unknown, fallback: number) => (typeof v === "number" ? v : fallback);
    const excluded = list(raw.excluded);
    const parked = list(raw.parked);
    const loadErrors = list(raw.loadErrors);
    return {
      packages: count(raw.packages, 0),
      rules: count(raw.rules, 0),
      excluded,
      excludedCount: count(raw.excludedCount, excluded.length),
      parked,
      parkedCount: count(raw.parkedCount, parked.length),
      loadErrors,
      loadErrorCount: count(raw.loadErrorCount, loadErrors.length),
    };
  } catch {
    return null;
  }
}

/**
 * Exports the selected packages as the release ships them (every mode, read-only included): the
 * zip read as a blob, its file name from `Content-Disposition` and its summary from
 * `X-Export-Report`. Every refusal is a problem through {@link call} — `400 PACKAGE_INVALID`
 * with its `problems`, `503 RUN_BUSY`, `503 EXPORT_ABORTED` (`reason`), …
 */
export async function exportPackages(
  selection: PackageRefT[],
  includeDraft: boolean,
): Promise<ApiResult<Exported>> {
  let headers: Headers | null = null;
  const result = await call(
    api
      .POST("/api/packages/export", {
        body: { packages: selection, includeDraft },
        parseAs: "blob",
      })
      .then((r) => {
        headers = r.response.headers;
        return r;
      }),
  );
  if (result.problem) return result;
  const h = headers as Headers | null;
  return {
    data: {
      zip: result.data as Blob,
      fileName: dispositionFileName(h?.get("Content-Disposition") ?? null),
      report: parseExportReport(h?.get("X-Export-Report") ?? null),
    },
  };
}

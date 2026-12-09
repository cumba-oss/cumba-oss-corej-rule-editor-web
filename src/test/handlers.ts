import { http, HttpResponse, type HttpHandler } from "msw";
import { FakeEngine } from "./fakeEngine";
import type {
  BranchInfoT,
  ChangedFileT,
  CommitInfoT,
  ExplorerTreeT,
  ExportReportT,
  PackageInfoT,
  PackageRefT,
  RefKindT,
  SessionInfoT,
  StandardsEntryT,
  TagInfoT,
  WorkspaceNoticeT,
} from "../api/types";

/**
 * An in-memory stand-in for the rest app (`cumba-corej-rule-editor-rest`), shaped to its OpenAPI
 * snapshot: a session, a working tree of files, branches, uncommitted / unpushed state, the
 * optimistic-concurrency stamp, the CSRF token and the problem codes the SPA reacts to. Tests
 * reset it in `setup.ts` and poke it directly (`fake.mode = "READ_ONLY"`, `fake.sessionOpen =
 * false`, …) to drive a scenario.
 */
export class FakeWorkspace {
  csrfHeader = "X-CSRF-TOKEN";
  csrfToken = "csrf-1";
  /** Whether a session exists (GET /api/session answers 200 or 401). */
  sessionOpen = true;
  /**
   * Anonymous read is configured (`editor.anonymous.enabled`, PLAN-feature-rule-editor-anonymous-read-ui.md):
   * without a session the reader endpoints serve the default branch's snapshot, read-only.
   */
  anonymousRead = false;
  /**
   * Configured, but no longer available (the probe found the repository not public): the reader
   * endpoints answer `401 ANONYMOUS_READ_OFF` to a request without a session (ANR-C8), and
   * `/api/info` says `anonymousRead: false`.
   */
  anonymousOff = false;
  /** The snapshot's commit the anonymous view shows; its branch is the default branch. */
  anonymousHead = "0000main";
  /** The next `GET /api/session` answers `401 SESSION_EVICTED`, once (a stale cookie at landing). */
  evictedCookie = false;
  /** How often `/api/info` was read. */
  infoReads = 0;
  mode: SessionInfoT["mode"] = "EDIT";
  user: SessionInfoT = {
    id: 7,
    login: "alice",
    name: "Alice Author",
    email: "alice@example.org",
    mode: "EDIT",
    defaultBranch: "main",
  };
  branch = "feature/x";
  head = "aaaa111";
  defaultBranch = "main";
  files = new Map<string, { content: string; blob: string }>();
  /** The files as HEAD holds them: what a discard restores (set at reset and on commit). */
  headFiles = new Map<string, { content: string; blob: string }>();
  uncommitted: ChangedFileT[] = [];
  unpushedCommits: CommitInfoT[] = [];
  branches: BranchInfoT[] = [];
  /** The repository's tags, each at the commit it peels to. */
  tags: TagInfoT[] = [];
  /** Whether the session looks at a branch or at a tag (`Status.refKind`). */
  refKind: RefKindT = "BRANCH";
  /**
   * Whether the session works on a workspace of its own (`Status.workspace`): false models a
   * read-only session, or an author before the first save — which then makes it.
   */
  workspace = true;
  /** The notice of a removed workspace (`SessionInfo.notice`), until it is dismissed. */
  notice: WorkspaceNoticeT | null = null;
  /** Problem code to answer the next write/commit/push/switch with, then cleared. */
  nextWriteProblem: {
    status: number;
    code: string;
    detail?: string;
    extra?: Record<string, unknown>;
  } | null = null;
  nextPushProblem: { status: number; code: string; extra?: Record<string, unknown> } | null = null;
  nextSwitchProblem: { status: number; code: string; extra?: Record<string, unknown> } | null =
    null;
  /**
   * Runs when `POST /api/branches` has created the branch: the fake keeps one file store for
   * every branch, so a test changes or deletes a file here to model a new branch whose base
   * (`origin/<default>`) differs from the open tabs' (PLAN-bugfix-pre-release-backlog RE1, review L2).
   */
  onCreateBranch: (() => void) | null = null;
  /**
   * Runs at the start of every `GET /api/status`: a test switches the workspace here (another
   * tab did) or answers with a problem instead (an unreadable status) — the fold of PACK I RE1.
   */
  onStatus: (() => Response | void) | null = null;
  /** Every mutating request seen, with the CSRF header it carried. */
  mutations: { method: string; path: string; csrf: string | null; body: unknown }[] = [];
  loginAttempts: { login: string; token: string }[] = [];
  /** The next login's verdict. */
  loginAnswer: "ok" | "FORGE_REFUSED" | "FORGE_UNAVAILABLE" = "ok";
  blobSeq = 1;
  /** Every search's query parameters. */
  searches: Record<string, string>[] = [];
  /** How often the Explorer tree was read. */
  explorerReads = 0;
  /** Every new-rule template request: the id, the open ids and the package prefill it carried. */
  templateRequests: { id: string; openIds: string[]; standard?: string; version?: string }[] = [];
  /** The warnings the next template answers carry. */
  templateWarnings: string[] = [];
  /** Problem to answer the next template request with, then cleared. */
  nextTemplateProblem: { status: number; code: string; detail: string } | null = null;
  /** Every text sent to the strip. */
  strips: string[] = [];
  /** When set, the strip waits for this promise before answering (to type during its round trip). */
  holdStrip: Promise<void> | null = null;
  // ---- packages (PLAN-feature-rule-editor-packaging) ----
  /** The families a package can be created in (`Packages.families`). */
  packageFamilies: string[] = [];
  /** The view's packages, as `GET /api/packages` lists them. */
  packages: PackageInfoT[] = [];
  /** The entries of `rules-src/package-standards.json`, by standard name in file order. */
  standards: Record<string, StandardsEntryT> = {};
  standardsBlob: string | null = null;
  standardsProblem: string | null = null;
  /** How often the packages were listed. */
  packageReads = 0;
  /** Problem to answer the next packages request (list, standards write or export) with. */
  nextPackagesProblem: {
    status: number;
    code: string;
    detail?: string;
    extra?: Record<string, unknown>;
  } | null = null;
  /** Every export request's body. */
  exports: { packages: PackageRefT[]; includeDraft: boolean }[] = [];
  /** The export's report header, when a test wants another than the computed one. */
  exportReport: ExportReportT | null = null;
  /** The engine half (phase 3): analysis, catalogues, scenarios, grid, runs. */
  engine: FakeEngine = new FakeEngine(this);

  constructor() {
    this.reset();
  }

  reset(): void {
    this.engine.reset();
    this.searches = [];
    this.explorerReads = 0;
    this.templateRequests = [];
    this.templateWarnings = [];
    this.nextTemplateProblem = null;
    this.strips = [];
    this.holdStrip = null;
    this.packageFamilies = ["CDISC", "DRAFT", "FDA"];
    this.packages = [
      {
        family: "CDISC",
        standard: "SDTMIG",
        version: "3.4",
        file: "rules-cdisc-sdtmig-3-4.json",
        ruleCount: 12,
        standards: [{ id: "sdtmig/3-4", role: "primary" }],
        released: true,
        uncommitted: false,
      },
      {
        family: "DRAFT",
        standard: "SDTMIG",
        version: "3.4",
        file: "rules-draft-sdtmig-3-4.json",
        ruleCount: 2,
        standards: [{ id: "sdtmig/3-4", role: "primary" }],
        released: false,
        uncommitted: true,
      },
      {
        family: "FDA",
        standard: "ADaMIG",
        version: "1.3",
        file: "rules-fda-adamig-1-3.json",
        ruleCount: 1,
        standards: [
          { id: "adam/adamig-1-3", role: "primary" },
          { id: "sdtmig/3-4", role: "companion" },
        ],
        released: true,
        uncommitted: false,
      },
    ];
    this.standards = {
      SDTMIG: { primary: ["sdtmig/{version}"], companionByVersion: {} },
      ADaMIG: {
        primary: ["adam/adamig-{version}"],
        companionByVersion: { "1-3": ["sdtmig/3-4"] },
        note: "the companion table",
      },
    };
    this.standardsBlob = "ps1";
    this.standardsProblem = null;
    this.packageReads = 0;
    this.nextPackagesProblem = null;
    this.exports = [];
    this.exportReport = null;
    this.csrfToken = "csrf-1";
    this.sessionOpen = true;
    this.anonymousRead = false;
    this.anonymousOff = false;
    this.anonymousHead = "0000main";
    this.evictedCookie = false;
    this.infoReads = 0;
    this.mode = "EDIT";
    this.user = { ...this.user, mode: "EDIT" };
    this.branch = "feature/x";
    this.head = "aaaa111";
    this.files = new Map([
      [
        "rules-src/checks/CDISC/CDISC-CG0270.yaml",
        { content: 'Core:\n  Id: "CDISC-CG0270"\nDescription: "x"\n', blob: "b270" },
      ],
      [
        "rules-src/docs/CDISC/CDISC-CG0270.yaml",
        { content: 'Core: "CDISC-CG0270"\nCitations: {}\n', blob: "d270" },
      ],
      [
        "rules-src/checks/FDA/FDA-SD1142.yaml",
        { content: 'Core:\n  Id: "FDA-SD1142"\n', blob: "b1142" },
      ],
      [
        "src/test/resources/net/cumba/corej/core/ruletestsuites/cdisc/CDISC-CG0270/CDISC-CG0270-invalid-AE.cdt",
        {
          content: [
            "#!RuleTest",
            "#test CDISC-CG0270 expect=violation domain=AE",
            "#expectViolationCount 1",
            "#expectViolationAt AETERM=HEADACHE",
            "dataset AE",
            'col USUBJID type=Char label="Unique Subject Identifier"',
            'col AETERM type=Char label="Reported Term"',
            "col AESEQ type=Num",
            "---",
            "01-701-1015 | HEADACHE | 1",
            "01-701-1016 | . | 2",
            "---",
            "",
            "dataset DM",
            "col USUBJID type=Char",
            "---",
            "01-701-1015",
            "---",
            "",
          ].join("\n"),
          blob: "s1",
        },
      ],
      [
        "src/test/resources/net/cumba/corej/core/ruletestsuites/cdisc/CDISC-CG0270/CDISC-CG0270-valid-AE.cdt",
        {
          content:
            "#!RuleTest\n#test CDISC-CG0270 expect=noViolation domain=AE\ndataset AE\ncol AETERM type=Char\n---\nx\n---\n",
          blob: "s2",
        },
      ],
      [
        "src/test/resources/net/cumba/corej/core/ruletestsuites/cdisc/CDISC-CG0270/library.json",
        { content: "{}", blob: "s3" },
      ],
    ]);
    this.headFiles = new Map(this.files);
    this.uncommitted = [];
    this.unpushedCommits = [];
    this.branches = [
      { name: "main", kind: "LOCAL", head: "0000main", current: false, isDefault: true },
      {
        name: "feature/x",
        kind: "LOCAL",
        head: "aaaa111",
        current: true,
        isDefault: false,
        unpushed: { unpushed: false, hasTrackingRef: true, aheadCount: 0, behindCount: 0 },
      },
      { name: "feature/other", kind: "REMOTE", head: "cccc333", current: false, isDefault: false },
    ];
    this.tags = [];
    this.refKind = "BRANCH";
    this.workspace = true;
    this.notice = null;
    this.nextWriteProblem = null;
    this.nextPushProblem = null;
    this.nextSwitchProblem = null;
    this.onCreateBranch = null;
    this.onStatus = null;
    this.mutations = [];
    this.loginAttempts = [];
    this.loginAnswer = "ok";
    this.blobSeq = 1;
  }

  session(): SessionInfoT {
    return { ...this.user, mode: this.mode, notice: this.notice ?? undefined };
  }

  /** Whether a request may read: a session, or anonymous read while it is available. */
  reader(): boolean {
    return this.sessionOpen || (this.anonymousRead && !this.anonymousOff);
  }

  /**
   * The 401 of a reader endpoint without a reader: `ANONYMOUS_READ_OFF` while anonymous read is
   * configured but off, else `UNAUTHENTICATED` (rest `SecurityConfig.unauthenticated`).
   */
  noReader(): Response {
    return this.anonymousRead && this.anonymousOff
      ? this.problem(
          401,
          "ANONYMOUS_READ_OFF",
          "this instance serves no anonymous reading right now; log in first: POST /api/session/login",
        )
      : this.problem(401, "UNAUTHENTICATED", "log in first");
  }

  /** What a request looks at: the session's branch, or anonymously the snapshot of the default branch. */
  view(): { branch: string; head: string; anonymous: boolean } {
    return this.sessionOpen
      ? { branch: this.branch, head: this.head, anonymous: false }
      : { branch: this.defaultBranch, head: this.anonymousHead, anonymous: true };
  }

  explorer(): ExplorerTreeT {
    const families = new Map<string, ExplorerTreeT["families"]>();
    const tree: ExplorerTreeT = {
      ...this.view(),
      families: [],
      languageLevel: this.engine.branchLanguageLevel ?? undefined,
    };
    for (const path of [...this.files.keys()].sort()) {
      const m = /^rules-src\/checks\/([^/]+)\/([^/]+)\.yaml$/.exec(path);
      if (!m) continue;
      const [, family, id] = m;
      let fam = tree.families!.find((f) => f.name === family);
      if (!fam) {
        fam = { name: family, rules: [] };
        tree.families!.push(fam);
      }
      const docsPath = `rules-src/docs/${family}/${id}.yaml`;
      const changed = this.uncommitted.find((c) => c.path === path);
      fam.rules!.push({
        id,
        path,
        docsPath: this.files.has(docsPath) ? docsPath : undefined,
        marker: changed ? (changed.kind === "UNTRACKED" ? "NEW" : "MODIFIED") : "CLEAN",
      });
    }
    void families;
    return tree;
  }

  problem(status: number, code: string, detail: string, extra: Record<string, unknown> = {}) {
    return HttpResponse.json(
      { type: "about:blank", title: code, status, detail, code, ...extra },
      { status, headers: { "content-type": "application/problem+json" } },
    );
  }

  /** The stamp check every mutating endpoint performs. */
  stale(body: { branch?: string; head?: string }) {
    if (body.branch !== this.branch || body.head !== this.head) {
      return this.problem(409, "STALE", "the workspace moved on", {
        branch: this.branch,
        head: this.head,
      });
    }
    return null;
  }

  handlers(): HttpHandler[] {
    const record = async (request: Request) => {
      const body =
        request.method === "GET"
          ? null
          : await request
              .clone()
              .json()
              .catch(() => null);
      this.mutations.push({
        method: request.method,
        path: new URL(request.url).pathname,
        csrf: request.headers.get(this.csrfHeader),
        body,
      });
      return body as Record<string, string | undefined> | null;
    };
    const csrfOk = (request: Request) => request.headers.get(this.csrfHeader) === this.csrfToken;
    const authed = () => this.sessionOpen;

    return [
      http.get("/api/info", () => {
        this.infoReads += 1;
        return HttpResponse.json({
          service: "corej-rule-editor-rest",
          version: "0.1.0-SNAPSHOT",
          commit: "abc",
          repository: {
            url: "https://git.example.org/cumba/cumba-corej-rules.git",
            owner: "cumba",
            name: "cumba-corej-rules",
            forge: "gitea",
          },
          anonymousRead: this.anonymousRead && !this.anonymousOff,
          engine: this.engine.info,
        });
      }),
      http.get("/api/session/csrf", () =>
        HttpResponse.json({
          headerName: this.csrfHeader,
          parameterName: "_csrf",
          token: this.csrfToken,
        }),
      ),
      http.get("/api/session", () => {
        if (this.evictedCookie) {
          this.evictedCookie = false;
          return this.problem(401, "SESSION_EVICTED", "ended", {
            mode: "EDIT",
            reason: "USER_LIMIT",
          });
        }
        return authed()
          ? HttpResponse.json(this.session())
          : this.problem(401, "UNAUTHENTICATED", "log in first");
      }),
      http.post("/api/session/login", async ({ request }) => {
        const body = (await record(request)) as { login: string; token: string };
        if (!csrfOk(request)) return this.problem(403, "CSRF", "missing or invalid CSRF token");
        this.loginAttempts.push(body);
        if (this.loginAnswer === "FORGE_REFUSED")
          return this.problem(401, "FORGE_REFUSED", "refused");
        if (this.loginAnswer === "FORGE_UNAVAILABLE")
          return this.problem(502, "FORGE_UNAVAILABLE", "down");
        this.sessionOpen = true;
        this.csrfToken = `csrf-${++this.blobSeq}`;
        return HttpResponse.json(this.session());
      }),
      http.post("/api/session/logout", async ({ request }) => {
        await record(request);
        if (!csrfOk(request)) return this.problem(403, "CSRF", "missing or invalid CSRF token");
        this.sessionOpen = false;
        return new HttpResponse(null, { status: 204 });
      }),
      http.post("/api/session/notice/dismiss", async ({ request }) => {
        await record(request);
        if (!csrfOk(request)) return this.problem(403, "CSRF", "missing or invalid CSRF token");
        if (!authed()) return this.problem(401, "UNAUTHENTICATED", "log in first");
        this.notice = null;
        return new HttpResponse(null, { status: 204 });
      }),
      http.get("/api/status", () => {
        if (!this.reader()) return this.noReader();
        const answer = this.onStatus?.();
        if (answer) return answer;
        if (!authed()) {
          // the snapshot's view (rest RepositoryController, ANR-C7): never writable
          return HttpResponse.json({
            branch: this.defaultBranch,
            head: this.anonymousHead,
            defaultBranch: this.defaultBranch,
            readOnly: true,
            refKind: "BRANCH",
            workspace: false,
            anonymous: true,
            uncommitted: [],
            ignored: [],
            unpushed: {
              unpushed: false,
              hasTrackingRef: true,
              aheadCount: 0,
              behindCount: 0,
              commits: [],
            },
          });
        }
        return HttpResponse.json({
          anonymous: false,
          branch: this.branch,
          head: this.head,
          defaultBranch: this.defaultBranch,
          readOnly: this.mode === "READ_ONLY",
          refKind: this.refKind,
          workspace: this.workspace,
          uncommitted: this.uncommitted,
          ignored: [],
          unpushed: {
            unpushed: this.unpushedCommits.length > 0,
            hasTrackingRef: true,
            aheadCount: this.unpushedCommits.length,
            behindCount: 0,
            commits: this.unpushedCommits,
          },
        });
      }),
      http.get("/api/branches", () => {
        if (!authed()) return this.problem(401, "UNAUTHENTICATED", "log in first");
        return HttpResponse.json(this.branchesBody());
      }),
      http.post("/api/branches", async ({ request }) => {
        const body = (await record(request)) as { name: string; branch: string; head: string };
        if (!csrfOk(request)) return this.problem(403, "CSRF", "missing or invalid CSRF token");
        if (this.mode === "READ_ONLY") return this.problem(403, "READ_ONLY", "read-only session");
        const s = this.stale(body);
        if (s) return s;
        if (this.nextSwitchProblem) {
          const p = this.nextSwitchProblem;
          this.nextSwitchProblem = null;
          return this.problem(p.status, p.code, p.code, p.extra);
        }
        if (this.uncommitted.length > 0) {
          return this.problem(409, "DIRTY_TREE", "uncommitted changes", {
            paths: this.uncommitted.map((c) => c.path),
          });
        }
        this.branches = this.branches.map((b) => ({ ...b, current: false }));
        this.branches.push({
          name: body.name,
          kind: "LOCAL",
          head: "0000main",
          current: true,
          isDefault: false,
        });
        this.branch = body.name;
        this.head = "0000main";
        this.onCreateBranch?.();
        return HttpResponse.json(this.branchesBody());
      }),
      http.post("/api/branches/switch", async ({ request }) => {
        const body = (await record(request)) as {
          name: string;
          kind?: RefKindT;
          branch: string;
          head: string;
        };
        if (!csrfOk(request)) return this.problem(403, "CSRF", "missing or invalid CSRF token");
        const s = this.stale(body);
        if (s) return s;
        if (this.nextSwitchProblem) {
          const p = this.nextSwitchProblem;
          this.nextSwitchProblem = null;
          return this.problem(p.status, p.code, p.code, p.extra);
        }
        if (body.kind === "TAG") {
          // a tag is a view: nothing on disk changes, so a dirty tree does not matter
          const tag = this.tags.find((t) => t.name === body.name);
          if (!tag) return this.problem(404, "NOT_FOUND", "no such tag");
          this.tags = this.tags.map((t) => ({ ...t, current: t.name === body.name }));
          this.branches = this.branches.map((b) => ({ ...b, current: false }));
          this.branch = body.name;
          this.head = tag.head ?? "0000";
          this.refKind = "TAG";
          return HttpResponse.json(this.branchesBody());
        }
        if (this.uncommitted.length > 0) {
          return this.problem(409, "DIRTY_TREE", "uncommitted changes", {
            paths: this.uncommitted.map((c) => c.path),
          });
        }
        const target = this.branches.find((b) => b.name === body.name);
        if (!target) return this.problem(404, "NOT_FOUND", "no such branch");
        this.branches = this.branches.map((b) => ({
          ...b,
          kind: b.name === body.name ? "LOCAL" : b.kind,
          current: b.name === body.name,
        }));
        this.tags = this.tags.map((t) => ({ ...t, current: false }));
        this.branch = body.name;
        this.head = target.head ?? "0000";
        this.refKind = "BRANCH";
        return HttpResponse.json(this.branchesBody());
      }),
      http.post("/api/branches/delete", async ({ request }) => {
        const body = (await record(request)) as { name: string };
        if (!csrfOk(request)) return this.problem(403, "CSRF", "missing or invalid CSRF token");
        this.branches = this.branches.filter((b) => b.name !== body.name || b.kind !== "LOCAL");
        return HttpResponse.json(this.branchesBody());
      }),
      http.post("/api/branches/update-from-default", async ({ request }) => {
        const body = (await record(request)) as { branch: string; head: string };
        if (!csrfOk(request)) return this.problem(403, "CSRF", "missing or invalid CSRF token");
        const s = this.stale(body);
        if (s) return s;
        return HttpResponse.json({
          merge: { ref: "origin/main", status: "ALREADY_UP_TO_DATE", head: this.head },
          branch: this.branch,
          head: this.head,
        });
      }),
      http.post("/api/branches/update-from-remote", async ({ request }) => {
        const body = (await record(request)) as { branch: string; head: string };
        if (!csrfOk(request)) return this.problem(403, "CSRF", "missing or invalid CSRF token");
        const s = this.stale(body);
        if (s) return s;
        if (this.nextSwitchProblem) {
          const p = this.nextSwitchProblem;
          this.nextSwitchProblem = null;
          return this.problem(p.status, p.code, p.code, p.extra);
        }
        this.head = "merged44";
        return HttpResponse.json({
          merge: { ref: `origin/${this.branch}`, status: "MERGED", head: this.head },
          branch: this.branch,
          head: this.head,
        });
      }),
      http.post("/api/commit", async ({ request }) => {
        const body = (await record(request)) as { message: string; branch: string; head: string };
        if (!csrfOk(request)) return this.problem(403, "CSRF", "missing or invalid CSRF token");
        if (this.mode === "READ_ONLY") return this.problem(403, "READ_ONLY", "read-only session");
        const s = this.stale(body);
        if (s) return s;
        if (this.uncommitted.length === 0)
          return this.problem(409, "NOTHING_TO_COMMIT", "nothing to commit");
        const sha = `c${++this.blobSeq}`;
        const commit: CommitInfoT = { sha, message: body.message, author: "Alice Author" };
        this.unpushedCommits.push(commit);
        this.uncommitted = [];
        this.headFiles = new Map(this.files);
        this.head = sha;
        return HttpResponse.json({ commit, branch: this.branch, head: this.head });
      }),
      http.post("/api/discard", async ({ request }) => {
        const body = (await record(request)) as {
          paths?: string[];
          branch: string;
          head: string;
        } | null;
        if (!csrfOk(request)) return this.problem(403, "CSRF", "missing or invalid CSRF token");
        if (this.mode === "READ_ONLY") return this.problem(403, "READ_ONLY", "read-only session");
        if (!body?.paths)
          return this.problem(400, "BAD_REQUEST", "the confirmed paths are required");
        const s = this.stale(body);
        if (s) return s;
        const current = this.uncommitted.map((c) => c.path ?? "").sort();
        const confirmed = [...new Set(body.paths)].sort();
        if (current.join("\n") !== confirmed.join("\n")) {
          return this.problem(409, "STALE", "the uncommitted files changed", {
            paths: current,
            branch: this.branch,
            head: this.head,
          });
        }
        const discarded = this.uncommitted;
        for (const c of discarded) {
          const path = c.path ?? "";
          const original = this.headFiles.get(path);
          if (original) this.files.set(path, original);
          else this.files.delete(path);
        }
        this.uncommitted = [];
        return HttpResponse.json({ discarded, branch: this.branch, head: this.head });
      }),
      http.post("/api/push", async ({ request }) => {
        const body = (await record(request)) as { branch: string; head: string };
        if (!csrfOk(request)) return this.problem(403, "CSRF", "missing or invalid CSRF token");
        if (this.mode === "READ_ONLY") return this.problem(403, "READ_ONLY", "read-only session");
        const s = this.stale(body);
        if (s) return s;
        if (this.nextPushProblem) {
          const p = this.nextPushProblem;
          this.nextPushProblem = null;
          return this.problem(p.status, p.code, p.code, p.extra);
        }
        this.unpushedCommits = [];
        return HttpResponse.json({
          push: { branch: this.branch, head: this.head, status: "OK", created: false },
          pullRequestUrl: `https://git.example.org/cumba/cumba-corej-rules/compare/main...${this.branch}`,
        });
      }),
      http.get("/api/files", ({ request }) => {
        if (!this.reader()) return this.noReader();
        const path = new URL(request.url).searchParams.get("path") ?? "";
        const prefix = `${path}/`;
        const entries = [...this.files.keys()]
          .filter((p) => p.startsWith(prefix))
          .map((p) => p.slice(prefix.length))
          .map((rest) =>
            rest.includes("/")
              ? { name: rest.split("/")[0], directory: true, size: 0 }
              : {
                  name: rest,
                  directory: false,
                  size: this.files.get(path + "/" + rest)!.content.length,
                },
          );
        if (entries.length === 0)
          return this.problem(404, "NOT_FOUND", `no directory ${path}`, { path });
        const { branch, head } = this.view();
        return HttpResponse.json({ path, entries, branch, head });
      }),
      http.get("/api/templates/rule", ({ request }) => {
        if (!authed()) return this.problem(401, "UNAUTHENTICATED", "log in first");
        const q = new URL(request.url).searchParams;
        const id = q.get("id") ?? "";
        const openIds = q.getAll("openIds");
        const standard = q.get("standard") ?? undefined;
        const version = q.get("version") ?? undefined;
        this.templateRequests.push({ id, openIds, standard, version });
        if ((standard === undefined) !== (version === undefined))
          return this.problem(400, "BAD_REQUEST", "standard and version come together");
        if (this.nextTemplateProblem) {
          const p = this.nextTemplateProblem;
          this.nextTemplateProblem = null;
          return this.problem(p.status, p.code, p.detail);
        }
        const family = id.slice(0, id.indexOf("-"));
        const checkPath = `rules-src/checks/${family}/${id}.yaml`;
        if (this.files.has(checkPath) || openIds.includes(id))
          return this.problem(409, "RULE_EXISTS", `A rule ${id} exists: ${checkPath}.`);
        const standards =
          standard && version
            ? `Standards:\n- Organization:\n  Standards:\n  - Name: "${standard}"\n    Version: "${version}"\n`
            : "";
        return HttpResponse.json({
          family,
          checkPath,
          checkText: `Core:\n  Id: "${id}"\n  Status:\nDescription:\n${standards}`,
          docsPath: `rules-src/docs/${family}/${id}.yaml`,
          docsText: `Core: "${id}"\nCitations:\n`,
          scenarioDir: `src/test/resources/net/cumba/corej/core/ruletestsuites/${family.toLowerCase()}/${id}`,
          warnings: this.templateWarnings,
        });
      }),
      http.post("/api/templates/strip", async ({ request }) => {
        if (!csrfOk(request)) return this.problem(403, "CSRF", "missing or invalid CSRF token");
        const { text } = (await request.json()) as { text: string };
        this.strips.push(text);
        if (this.holdStrip) await this.holdStrip;
        // the stand-in strip: a key line with no value and nothing deeper below it
        const lines = text.split("\n");
        const indent = (l: string) => l.length - l.trimStart().length;
        const kept: string[] = [];
        let removed = 0;
        lines.forEach((l, i) => {
          const next = lines.slice(i + 1).find((n) => n.trim() !== "");
          const empty =
            /^\s*[\w-]+:\s*$/.test(l) && (next === undefined || indent(next) <= indent(l));
          if (empty) removed++;
          else kept.push(l);
        });
        return HttpResponse.json({ text: removed > 0 ? kept.join("\n") : text, removed });
      }),
      http.get("/api/files/content", ({ request }) => {
        if (!this.reader()) return this.noReader();
        const path = new URL(request.url).searchParams.get("path") ?? "";
        const f = this.files.get(path);
        if (!f) return this.problem(404, "NOT_FOUND", `no file ${path}`, { path });
        const { branch, head } = this.view();
        return HttpResponse.json({ path, content: f.content, blob: f.blob, branch, head });
      }),
      http.put("/api/files/content", async ({ request }) => {
        const body = (await record(request)) as {
          path: string;
          content: string;
          blob?: string;
          branch: string;
          head: string;
        };
        if (!csrfOk(request)) return this.problem(403, "CSRF", "missing or invalid CSRF token");
        if (!authed()) return this.problem(401, "UNAUTHENTICATED", "log in first");
        if (this.nextWriteProblem) {
          const p = this.nextWriteProblem;
          this.nextWriteProblem = null;
          return this.problem(p.status, p.code, p.detail ?? p.code, p.extra);
        }
        if (this.mode === "READ_ONLY") return this.problem(403, "READ_ONLY", "read-only session");
        if (this.refKind === "TAG")
          return this.problem(
            409,
            "TAG_VIEW",
            "Tags are read-only. Create a branch to change this content.",
          );
        if (this.branch === this.defaultBranch)
          return this.problem(409, "DEFAULT_BRANCH", "default branch is read-only");
        const s = this.stale(body);
        if (s) return s;
        const existing = this.files.get(body.path);
        if ((existing?.blob ?? null) !== (body.blob ?? null)) {
          return this.problem(409, "STALE", "blob changed", {
            branch: this.branch,
            head: this.head,
          });
        }
        // an author's first write makes the workspace, and with it the server drops its notice
        this.workspace = true;
        this.notice = null;
        const blob = `w${++this.blobSeq}`;
        this.files.set(body.path, { content: body.content, blob });
        if (!this.uncommitted.some((c) => c.path === body.path)) {
          this.uncommitted.push({ path: body.path, kind: existing ? "MODIFIED" : "UNTRACKED" });
        }
        return HttpResponse.json({ path: body.path, blob, branch: this.branch, head: this.head });
      }),
      http.get("/api/explorer", () => {
        if (!this.reader()) return this.noReader();
        this.explorerReads += 1;
        return HttpResponse.json(this.explorer());
      }),
      http.get("/api/search", ({ request }) => {
        if (!this.reader()) return this.noReader();
        const params = new URL(request.url).searchParams;
        this.searches.push(Object.fromEntries(params.entries()));
        const q = (params.get("q") ?? "").toLowerCase();
        const hits = [...this.files.entries()]
          .filter(
            ([p, f]) => p.startsWith("rules-src/checks/") && f.content.toLowerCase().includes(q),
          )
          .map(([p, f]) => {
            const m = /^rules-src\/checks\/([^/]+)\/([^/]+)\.yaml$/.exec(p)!;
            const line = f.content.split("\n").findIndex((l) => l.toLowerCase().includes(q));
            return {
              id: m[2],
              family: m[1],
              path: p,
              docsPath: `rules-src/docs/${m[1]}/${m[2]}.yaml`,
              description: "desc",
              snippets: [{ file: "check", line: line + 1, text: f.content.split("\n")[line] }],
            };
          });
        const { branch, head } = this.view();
        return HttpResponse.json({
          branch,
          head,
          query: q,
          hits,
          total: hits.length,
          truncated: false,
        });
      }),
      ...this.packageHandlers(record, csrfOk),
      ...this.engine.handlers(),
    ];
  }

  /** The next packages problem, once; null when none is set. */
  private takePackagesProblem(): Response | null {
    const p = this.nextPackagesProblem;
    if (!p) return null;
    this.nextPackagesProblem = null;
    return this.problem(p.status, p.code, p.detail ?? p.code, p.extra);
  }

  /** The three packages endpoints, shaped to the snapshot (rest `PackageController`). */
  private packageHandlers(
    record: (request: Request) => Promise<Record<string, string | undefined> | null>,
    csrfOk: (request: Request) => boolean,
  ): HttpHandler[] {
    return [
      http.get("/api/packages", () => {
        if (!this.reader()) return this.noReader();
        this.packageReads += 1;
        const p = this.takePackagesProblem();
        if (p) return p;
        const { branch, head } = this.view();
        return HttpResponse.json({
          branch,
          head,
          families: this.packageFamilies,
          packages: this.packages,
          standardsBlob: this.standardsBlob ?? undefined,
          standards: this.standards,
          standardsProblem: this.standardsProblem ?? undefined,
        });
      }),
      http.put("/api/packages/standards", async ({ request }) => {
        const body = (await record(request)) as unknown as {
          branch?: string;
          head?: string;
          blob?: string;
          standard?: string;
          primary?: string[];
          companionByVersion?: Record<string, string[]>;
          create?: { family?: string; version?: string };
        };
        if (!csrfOk(request)) return this.problem(403, "CSRF", "missing or invalid CSRF token");
        if (!this.sessionOpen) return this.problem(401, "UNAUTHENTICATED", "log in first");
        if (this.mode === "READ_ONLY") return this.problem(403, "READ_ONLY", "read-only session");
        const p = this.takePackagesProblem();
        if (p) return p;
        if (!body.standard || !body.primary)
          return this.problem(
            400,
            "BAD_REQUEST",
            "branch, head, standard and primary are required",
          );
        const s = this.stale(body);
        if (s) return s;
        if ((body.blob ?? null) !== this.standardsBlob) {
          return this.problem(409, "STALE", "the file changed", {
            branch: this.branch,
            head: this.head,
          });
        }
        const standard = body.standard;
        const create = body.create;
        let created: PackageInfoT | null = null;
        if (create) {
          if (!this.packageFamilies.includes(create.family ?? "")) {
            return this.problem(400, "PACKAGE_INVALID", `no family ${create.family}`, {
              problems: [
                { code: "UNKNOWN_FAMILY", message: `the families are ${this.packageFamilies}` },
              ],
            });
          }
          const enc = (t: string) => t.toLowerCase().replace(/[. ]/g, "-");
          const file = `rules-${enc(create.family!)}-${enc(standard)}-${enc(create.version!)}.json`;
          if (this.packages.some((x) => x.file === file)) {
            return this.problem(409, "PACKAGE_EXISTS", `The package ${file} exists.`, { file });
          }
          created = {
            family: create.family,
            standard,
            version: create.version,
            file,
            ruleCount: 0,
            standards: [],
            released: create.family !== "DRAFT",
            uncommitted: true,
          };
        }
        const entry: StandardsEntryT = {
          primary: body.primary,
          companionByVersion: body.companionByVersion ?? {},
          note: this.standards[standard]?.note,
        };
        const changed = JSON.stringify(this.standards[standard]) !== JSON.stringify(entry);
        if (changed) {
          this.standards = { ...this.standards, [standard]: entry };
          this.standardsBlob = `ps${++this.blobSeq}`;
          const path = "rules-src/package-standards.json";
          if (!this.uncommitted.some((c) => c.path === path))
            this.uncommitted.push({ path, kind: "MODIFIED" });
        }
        const declared = (version: string) => {
          const dashed = version.toLowerCase().replace(/[. ]/g, "-");
          return [
            ...entry.primary!.map((t) => ({ id: t.replace("{version}", dashed), role: "primary" })),
            ...(entry.companionByVersion?.[dashed] ?? []).map((t) => ({
              id: t,
              role: "companion",
            })),
          ];
        };
        const affected = [
          ...(created ? [created] : []),
          ...this.packages.filter((x) => x.standard === standard),
        ].map((x) => ({ ...x, standards: declared(x.version ?? "") }));
        return HttpResponse.json({
          path: "rules-src/package-standards.json",
          blob: this.standardsBlob ?? "",
          branch: this.branch,
          head: this.head,
          changed,
          affected,
        });
      }),
      http.post("/api/packages/export", async ({ request }) => {
        const body = (await record(request)) as unknown as {
          packages?: PackageRefT[];
          includeDraft?: boolean;
        };
        if (!csrfOk(request)) return this.problem(403, "CSRF", "missing or invalid CSRF token");
        if (!this.reader()) return this.noReader();
        this.exports.push({ packages: body.packages ?? [], includeDraft: !!body.includeDraft });
        const p = this.takePackagesProblem();
        if (p) return p;
        if (!body.packages) return this.problem(400, "BAD_REQUEST", "packages is required");
        const chosen = this.packages.filter((x) =>
          body.packages!.some(
            (r) => r.family === x.family && r.standard === x.standard && r.version === x.version,
          ),
        );
        const kept = chosen.filter((x) => body.includeDraft || x.released);
        const excluded = chosen.filter((x) => !kept.includes(x)).map((x) => x.file ?? "");
        const report: ExportReportT = this.exportReport ?? {
          packages: kept.length,
          rules: kept.reduce((n, x) => n + (x.ruleCount ?? 0), 0),
          excluded,
          excludedCount: excluded.length,
          parked: [],
          parkedCount: 0,
          loadErrors: [],
          loadErrorCount: 0,
        };
        // a zip's local-file-header magic: the SPA never opens it, it only hands it on
        return new HttpResponse(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
          status: 200,
          headers: {
            "content-type": "application/zip",
            "content-disposition": `attachment; filename="rules-${this.branch.replace(/[^A-Za-z0-9._-]/g, "-")}-${this.head.slice(0, 7)}.zip"`,
            "x-export-report": JSON.stringify(report),
          },
        });
      }),
    ];
  }

  private branchesBody() {
    return {
      current: this.branch,
      defaultBranch: this.defaultBranch,
      head: this.head,
      branches: this.branches,
      tags: this.tags,
    };
  }
}

/** The one fake every test shares; `setup.ts` resets it before each test. */
export const fake = new FakeWorkspace();

/** The brand's optional logo file: none by default (`setup.ts` runs MSW with onUnhandledFrame: "error"). */
export const brandHandlers: HttpHandler[] = [
  http.get("/brand/brand.json", () => HttpResponse.json({})),
];

export const handlers: HttpHandler[] = [...fake.handlers(), ...brandHandlers];

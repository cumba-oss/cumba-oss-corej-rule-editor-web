# cumba-oss-corej-rule-editor-web

The web half of the coreJ **rule editor** — a rule review and test tool for a coreJ rule
corpus such as [`cumba-oss-corej-rules`](https://github.com/cumba-oss/cumba-oss-corej-rules).
Part of the [cumba-oss](https://github.com/cumba-oss) set, licensed under AGPL-3.0-only
([LICENSE](LICENSE)). The API it talks to is
[`cumba-oss-corej-rule-editor-rest`](https://github.com/cumba-oss/cumba-oss-corej-rule-editor-rest),
in its own repository; this is the published twin of the internal `cumba-corej-rule-editor-web`,
kept source-identical.

**Phase 2** built the engine-free half: login, the IDE layout (Explorer · tabs · editor · bottom
panel), the name filter and the search dialog, a plain-YAML CodeMirror editor with folding and
the list keymap, branch picker, Save → "Push now?", Commit + Push, the exit guard, read-only
mode. **Phase 3** adds everything that needs the authoring API behind the rest app: analysis
on change with the greyed derived fields, completion and tooltips, the lint gutter and the
Problems / Related tabs, the semantic search filters, the scenario grid, new scenarios, Run +
Results + JSON, "take actual as expected", and the engine-version banner.

⚠⚠ **A Java-free Vite/TypeScript SPA**, shaped like `cumba-oss-corej-web`: the pom exists only
to drive frontend-maven-plugin, the gate is `npm run verify`, and the CI workflows must **never
be re-synced from the Java workflows** of the other cumba-oss repositories.

## Behaviour (PLAN-rule-editor §5)

| the user does | the SPA does | the server rule it relies on |
|---|---|---|
| logs in with a login name + personal access token | `POST /api/session/login` with the CSRF token; the mode (`EDIT` / `READ_ONLY`) comes back with the session | the **token** decides the mode (§5.1.3); `429 RATE_LIMITED` beyond the per-client login limit is worded; so is `503 SESSIONS_FULL` (the server's session limit for the mode, named, is reached — try again later) |
| opens a rule from the Explorer or the search | `GET /api/files/content` into a tab; the tab remembers the blob id | path allow-list |
| edits | the buffer is the check file byte for byte; the Problems tab shows YAML syntax errors | — |
| Ctrl+S / Save | `PUT /api/files/content` with `{branch, head, blob}`; then **"Push now?"** (*Commit + Push* / *Later*) | `409 STALE` ⇒ the tab is rebased on the current file, the edit kept, "save again"; `409 DEFAULT_BRANCH` ⇒ the branch picker opens; `403 READ_ONLY` ⇒ reported |
| Ctrl+S in read-only mode | explains that edits are not saved — no request is sent (O12: edit and run without saving) | the server would refuse anyway |
| Commit + Push (header, badge = uncommitted files + unpushed commits) | `POST /api/commit` (message pre-filled from the rule ids) then `POST /api/push`; shows the forge's "create PR" link | `409 NON_FAST_FORWARD` ⇒ *Update from remote branch*; a `MERGE_CONFLICT` is reported with its paths |
| switches or creates a branch | `POST /api/branches[/switch]`; open tabs close | `409 DIRTY_TREE` ⇒ a dialog names the files and offers *Commit locally* / *Discard* / *Cancel*; *Discard* asks again naming every file that will lose its saved changes, then `POST /api/discard` with those paths; open tabs of discarded files reload (a deleted new file's tab closes) and the switch is retried. `409 STALE` (the files changed meanwhile) ⇒ nothing discarded, the confirmation shows the current list |
| leaves with work behind | `beforeunload` while anything is unsaved, uncommitted or unpushed; logout and branch switch open a dialog that **names** the buffers, files and commits | — |
| the session expires mid-edit, or the server's session limit ends it | a `401` keeps every buffer, re-authenticates in a dialog and retries the save; after `401 SESSION_EVICTED` (an idle session ended for another author, or the user's own least recently used session ended at the per-user limit; rest README § *Session and CSRF*) — whichever request saw it first — the dialog says the session was ended by the session limit | the session id changes at login; the SPA drops its CSRF token and re-reads it |
| edits a rule (phase 3) | 400 ms after the last keystroke `POST /api/analyse` with the buffer (and the docs buffer when its tab is open and dirty); diagnostics become lint markers (range, else the YAML path through `pathToRange`) and Problems rows; a DOCS diagnostic opens / points into the docs tab. An answer for buffers that changed meanwhile — even back by an undo — is dropped; while an analysis is pending or failed the markers stay where the editor mapped them through the edits and Problems marks its list stale ("No problems." only for a fresh analysis). A docs tab whose rule tab is closed is analysed with the rule as saved | analysis is in-process, size-capped (`413 TOO_LARGE`) |
| reads a rule | `Sensitivity` and `Output_Variables` are greyed **block widgets** where the packaged shape puts them (O5): read-only, never in the document, never saved or copied, line numbers true; `Output_Variables` shows the EFFECTIVE list, the authored subset marked, the buffer's `!X` exclusions struck through; an empty effective list says "none listed — at run time the engine reports the columns the Check reads"; a rule that failed to load lists its `Output_Variables` as authored, said so; `Authorities` only via *Show Authorities*; the widgets dim and say "stale" while an analysis is pending or failed | derived by `RuleInsight` on the server |
| types / hovers | completion: keys and enum values from the branch's `GET /api/engine/schema` (404 ⇒ no key completion), variables from the analysis' scope universe (SDTM in `--` form, tagged with datasets / versions), functions with signatures (`GET /api/engine/functions`), `$binding` names; tooltips per §5.4: key descriptions, Scope ⇒ resolved datasets, variables and `--X` ⇒ concrete expansions, `&NAME&`, functions, C-codes (`GET /api/engine/ct`), `Core.Id` ⇒ related rules, `$binding` ⇒ its expression | CDISC Library content comes only from the metadata store; without one the notice says completion is limited |
| opens the Scenarios tab | `GET /api/scenarios?rule=` rows (name, expect, count, datasets, last run this session); click (or Space) selects the run target, double-click (or Enter) opens a tab; the rows re-read after any scenario save, an update from the remote branch and a discard; *New from rule* / *Clone* open **unsaved** tabs in the suite directory; sidecars open as plain text | the suite directory is read from the workspace |
| edits a scenario | Text and Grid views of one document — the text is the truth. Grid: one sub-tab per dataset (`POST /api/cdt/parse`), missing sentinels (`.`, `._`, `.A`…) shown distinctly, every edit is `POST /api/cdt/splice` of the text the grid was parsed from, the block addressed by its position (a scenario may hold two blocks of one name); a `CDT_UNREPRESENTABLE` answer is shown and nothing changes. Splices are one at a time: while one is in flight (or the grid shows the parse of older text) the grid and the header are read-only, the previous parse stays on screen (focus kept), and an answer lands only if the text is still the one it was computed from. The first splice of a block with comment lines asks first (a splice drops them). The expectations header edits the `#test … expect=` (the parser's tokens: `violation`, `noViolation`, `skipped`, `executionError`), `#expectViolationCount`, `#expectViolationAt` lines in place; a new `#expectViolationAt` line is written once it has text. Grid keys (`PLAN-rule-editor-keyboard-ledger`): arrows, Tab, Home / End (with Ctrl / Cmd: the grid's first / last cell); Enter or F2 edits, typing, a paste or an IME composition replaces the cell; Delete / Backspace clear the cell or range to `.`; Shift+arrows, Shift+click and Ctrl/Cmd+A select a range; Ctrl/Cmd+C copies it as spreadsheet TSV, Ctrl/Cmd+X cuts it; a pasted TSV block is written from the range's top-left in one splice or refused as a whole (wider than the columns, ragged, a line break in a cell); Ctrl/Cmd+Z / Ctrl/Cmd+Y undo / redo the last grid splice, one step | the engine's own `CdtDocument` rewrites one block, nothing else |
| runs (F5 / Run) | the active rule's **buffer** against the selected scenario's **buffer**, `POST /api/run`; one run at a time per session; the report is kept per rule with the scenario and the branch it ran (another branch's report is hidden); Results (the scenario's name, verdict line, checks, one row per finding led by the dataset it was found in, SKIPPED / ERROR reasons), JSON (the v2 report, read-only, foldable, copy / download); `RUN_IN_PROGRESS` (one run per user), `RUN_BUSY`, `WORKSPACE_BUSY`, `RATE_LIMITED`, `TIMEOUT`, `INTERRUPTED` (the run was interrupted, e.g. server shutdown), `WORKER_FAILED`, `RULE_ERRORS` are reported plainly | runs execute in a child JVM worker with a timeout and a queue limit |
| takes actual as expected | offered only while the scenario the report ran is the selected one, on its branch, and neither that scenario's buffer nor the rule's changed since the run (else "run again"); the run's proposed `#expectViolation*` lines — and the `#test` line when the proposal changes its `expect=` — are shown as a **diff** against THAT scenario's buffer; only on confirmation `POST /api/cdt/expectations` (with `expect` when the `#test` line changes) rewrites the buffer (not the file) — never automatically | a re-run or a branch switch before the confirmation refuses the write |
| creates a rule (*New rule in <family>*, every family; hidden in read-only mode and in a tag view) | the user types the id (the field starts with the family prefix; nothing is minted); `GET /api/templates/rule?id=&openIds=` checks the family's grammar, that the id is neither taken nor open in an unsaved tab, and warns when the id is named in other corpus files; the dialog's hint *"Reserve the id in your id registry first."* means your own record of the ids you allocated (the corpus keeps none). Create opens the check, the docs and a first scenario as **unsaved** tabs from the general template; the first save offers to strip the fields still empty (`POST /api/templates/strip`) and states the analysis' problems first | `400` grammar miss, `403 READ_ONLY`, `409 RULE_EXISTS`, `409 TAG_VIEW` |
| switches to a branch on another language level | a banner on ANY mismatch between the branch's `rules-src/LANGUAGE-LEVEL` and the engine's level, naming both: higher ⇒ "this branch needs a newer editor", lower ⇒ "this branch predates the engine — update from default"; a branch without `rules-src/LANGUAGE-LEVEL` counts as level 0 (predates) (O13) | `GET /api/info` `engine.languageLevel`, `GET /api/explorer` `languageLevel` |
| opens the **Packages** tab (beside *Rules*, PLAN-feature-rule-editor-packaging) | `GET /api/packages`: the packages of the branch view — committed and uncommitted — grouped by family, each with its file name, rule count, declared library standards, a *not released* marker (DRAFT) and an *uncommitted* marker; reloaded with the Explorer (every save, branch switch, moved head) and by ⟳; a yellow notice when `rules-src/package-standards.json` cannot be read. Each package's menu: *New rule in this package*, *Add existing rules…* (both hidden in read-only mode and on a tag), *Export…* | a package is not a folder: a `(family, standard, version)` triple the rules' `Standards` name, parked rules left out — the corpus generator's own discovery (authoring `PackageAssembler`); anonymously readable while the snapshot is served |
| creates a package (*New package*, edit mode) | a wizard: family (the existing ones only — a new family is a corpus change by hand), standard (the names `package-standards.json` keys offered), version, primary library products (`{version}` = the dash-form version) and the version's companion products, prefilled from the standard's existing entry; an existing package is named with a link to *Add existing rules*. *Review the affected packages* shows every package of that standard with what it declares now and after saving (the entry is per **standard**, shared by every family and version of it); *Save and create* is `PUT /api/packages/standards` with `create{family, version}`; then *New rule in this package* / *Add existing rules…* / *Done*. The package appears in the list once a rule names it | the file is written only through that endpoint, in its own format (`PUT /api/files/content` refuses it); it is then uncommitted like a saved rule and goes with the next commit. `409 PACKAGE_EXISTS`, `409 STALE` (the listing reloads), `400 PACKAGE_INVALID` (its problem list), `READ_ONLY`, `TAG_VIEW`, `DEFAULT_BRANCH`, `WORKSPACE_BUSY` are worded |
| *New rule in this package* | the New rule dialog with the package: `GET /api/templates/rule?id=&standard=&version=` fills the template's first `Standards` entry (`Name` + `Version`; a TIG leg package as `Name: "TIG"` + its `Substandard`) | the id check and `RULE_EXISTS` as for any new rule |
| *Add existing rules…* | picks rules of the package's family (filter by name); each opens — or, already open, its buffer is edited — with the package's `Standards` entry added, **unsaved**: the author reviews and saves each. A rule already naming the package is left alone; one whose `Standards` has no list to add to opens unchanged, to add the entry by hand; a notification sums up which | an ordinary save afterwards — nothing is written from the dialog |
| exports (*Export…*, every mode, read-only and anonymous too) | the Export dialog: choose packages (all / clear), the switch *Include DRAFT packages* (off = the release shape, which leaves the not-released families out), *Export* → `POST /api/packages/export` read as a blob; on success *Download rules-<branch>-<head>.zip* beside the `X-Export-Report` summary (packages, rules, the DRAFT packages left out, parked rules, rules with a load error of their own — shipped, they report it when run); on `400 PACKAGE_INVALID` the problem list (`[code] rule · file: message`), the left-out and parked lists and no zip. `RUN_BUSY`, `RUN_IN_PROGRESS` (one run or export per user), `RATE_LIMITED` (anonymous), `WORKSPACE_BUSY` and `EXPORT_ABORTED` by its `reason` (`TIMEOUT`, `TOO_LARGE`, `WORKER_FAILED`, `INTERRUPTED`) are worded | the zip is `packages.json` + the package files + `LICENSE`, the release shape minus the `source/` bundle and without the `corpus` provenance key, assembled and validated by the corpus build's own code (authoring `PackageExporter`) plus an engine load, in a child worker of the run pool |

The default branch is listed in the picker but marked read-only: the server refuses writes,
commits and pushes to it (changes reach it through a PR). The picker also lists the repository's
**tags**, to review: a tag opens for every session and is never writable (`409 TAG_VIEW` ⇒ the
picker opens to create a branch).

### Workspaces and retention

A session **without write access costs the server no storage**: it views a branch or tag of the
shared repository (the badge reads *read-only · viewing <ref>*; the view follows its ref, so the
Explorer reloads when a status or file read shows another head). An author's workspace is made by
their **first save** (*Preparing your workspace…*). **A workspace with unsaved (uncommitted or
unpushed) work is deleted after 7 days without use; that work is lost. Push your work to keep
it.** — stated under the push actions with the time THIS server is configured for
(`GET /api/info` → `workspaceRetention.withWork`; 7 days is the default, and nothing is stated on a
server that never deletes unsaved work); a workspace without unsaved work goes after 1 day by
default and comes back with the next save. After the server removed a workspace (retention, or to make room for
another author) the next login shows a notice naming the lost work and continues on the branch the
workspace was on; a save stamped for another branch is refused (`409 WORKSPACE_EVICTED`) and the
user chooses *Reload on <branch>* (the open tabs move along) or *Stay*. `503 WORKSPACE_CAPACITY`
(the server holds as many author workspaces as it allows) keeps the edits in the tab. A
`401 FORGE_REFUSED` on any read or write — the forge no longer lets the token read — returns to
the login view; a `401 SESSION_EVICTED` does not — like an expired session it keeps every buffer,
and Save re-authenticates in the dialog (a read's `401` is a notice). The settings and the storage model are in the rest README, § *Storage*.

*Discard* restores changed files to the last commit and deletes new ones; it never touches
commits or other branches (the rest README, § Server-side rules).

### Anonymous read

When the rest app serves **anonymous read** (`editor.anonymous.enabled`, a public repository;
`GET /api/info` → `anonymousRead: true`), a visitor without a session lands straight in the editor,
read-only, on the **default branch** as the server's snapshot holds it — not on the login page
(`PLAN-feature-rule-editor-anonymous-read-ui.md`). With the mode off, the login page stays the
landing page.

- **What a visitor sees and does:** the badge reads *anonymous · read-only · <default branch>*; the
  branch button is disabled (the snapshot is that one branch); a **Log in** button stands where
  the user name and *Log out* are. The Explorer, the search, opening rules and scenarios, the
  analysis, **Run** with its report, and the packages with **Export** all work. *New rule*,
  *New package*, Commit + Push and the branch picker are not offered; buffers can be edited, and
  **Save asks to log in** (*Log in to save*). The view state comes from `GET /api/status`, which
  the server answers without a session with the snapshot's view (`anonymous: true`).
- **The limits** are the server's anonymous ones (rest README, § Anonymous read): searches,
  runs and exports per minute and per address (`429 RATE_LIMITED`), one run or export at a time
  (`409 RUN_IN_PROGRESS`), a run pool of its own (`503 RUN_BUSY`), a run and export timeout —
  each worded for the search, the run or the export that hit it.
- **The snapshot moves on** at most every refresh interval of the server: the view re-reads its
  status when the window gets the focus, and after a run compares the head the run read. A moved
  head reloads the Explorer and the caches and says *"The default branch moved on — the view now
  shows <head>."*
- **Logging in keeps the work:** the editor stays as it is — open tabs and unsaved edits are
  kept — and then loads the user's own view (their branch or workspace). A save that asked for the
  login is retried with the session; the default branch is never writable, so the first save
  answers `409 DEFAULT_BRANCH` and opens the branch picker — the edits move to the new branch.
  *Log out* shows the loader while `/api/info` is re-read; with anonymous read on it returns to a
  fresh anonymous view. A session that appears behind the anonymous view (another tab logged in:
  a status or Explorer read answers `anonymous: false`) is adopted after `GET /api/session`
  confirms it — never shown before. The adoption is a login: an open login dialog closes (a save
  that asked for it is retried with the session) and the mode-off banner goes; a login of this tab
  that lands first wins. The landing page shows the anonymous view only when `/api/session`
  answered `401` (any other problem: the login page).
- **Anonymous read going off** (the server's probe found the repository no longer public):
  every read answers `401 ANONYMOUS_READ_OFF`; the editor stays, its buffers stay, and the login
  dialog says *"This instance no longer serves anonymous reading. Log in to continue."* — closing
  it leaves a banner with the same text and a Log in button. A status or Explorer read answering
  `401 UNAUTHENTICATED` (a restart without the mode) is taken the same way; the login's own `401`
  stays in its form. The next successful status read removes the banner, and a later loss asks
  again.
- **A session that expires while anonymous read is on** is answered by the snapshot, not by a
  `401`: a status or Explorer read of a logged-in view that comes back `anonymous: true` is
  treated as the session lost — the view left as it was, and the login dialog, worded from
  `GET /api/session` (`401 SESSION_EVICTED` names the session limit, else *Session expired*). A
  file opened or a search run in that moment (its answer from another head or branch) waits for
  the status: a lost session opens no tab and shows no hits; a status that finds the view on the
  search's branch (the session moved there) shows them.
- **CSRF:** the token of a visitor lives in a pre-login session that ends after 15 minutes idle.
  In the anonymous view (and for the login itself) a `403 CSRF` is retried **once** with a fresh
  token — the server's CSRF filter rejected the request before it did anything; concurrent
  refusals share one fresh token fetch. In a logged-in view a `403 CSRF` means the session timed
  out: it is never retried (that would quietly continue on the anonymous snapshot);
  `/api/session` is re-read and a `401` there opens the re-login dialog.

## Layout of the code

| directory | what |
|---|---|
| `src/api/` | `client.ts` — openapi-fetch client, the CSRF middleware, RFC 9457 problem mapping; `editor.ts` — one function per endpoint; `schema.d.ts` — **generated** from `openapi.snapshot.json`; `types.ts` — DTO aliases |
| `src/state/tabs.ts` | the tab reducer (pure): one tab per path, dirty = buffer ≠ the text last written, path classification (a new rule's check, docs and scenario come from the server's template, `GET /api/templates/rule`, through `NewRuleDialog`) |
| `src/engine/` | `useEngine.ts` — the hooks: debounced analysis, catalogues, related, suite, runs; `diagnostics.ts` — diagnostics → markers; `schemaWalk.ts` — keys / enums / descriptions at a YAML path of the JSON schema; `cdt.ts` — the expectation lines, new-scenario text, the diff |
| `src/components/` | `EditorShell` (the IDE and every flow), `Explorer`, `SearchDialog`, `EditorTabs`, `CodeEditor`, `BottomPanel` (Scenarios / Results / JSON / Problems / Related), `ScenarioEditor` (Text / Grid, expectations header), `ScenarioDialogs` (new scenario, take-as-expected diff), `EngineBanner`, `BranchDialog`, `Dialogs` (push-now, commit+push, dirty tree, leave, re-auth, close dirty tab), `NewRuleDialog`, `PackagesPanel` (the Packages tab), `NewPackageDialog` (the New package wizard), `AddRulesDialog`, `ExportDialog` (+ `packageProblems.ts`, the problem codes worded), `Header`, `LoginForm` / `LoginView` |
| `src/components/editor/` | `yamlPath.ts` (cursor context), `ruleCompletion.ts`, `ruleTooltips.ts`, `derivedWidgets.ts` (the greyed fields as block widgets), `jsonFold.ts`, `yamlListEditing.ts`; `src/util/yamlFold.ts`, `pathToRange.ts`, `yaml.ts` are reused from the retired monorepo editor |
| `src/test/` | the MSW server, `FakeWorkspace` — an in-memory stand-in for the rest app shaped to its OpenAPI snapshot (session, files, branches, stamps, problem codes) — and `FakeEngine` (analysis shaped from the buffer, catalogues, a `.cdt` parser / splicer, runs) |

## The API contract

`openapi.snapshot.json` is a **copy** of `cumba-oss-corej-rule-editor-rest/openapi.snapshot.json`,
which that repo's `OpenApiSnapshotTest` pins to the served document. `npm run gen:api` regenerates
`src/api/schema.d.ts` from it; the Maven build runs `gen:api:check` and fails when the committed
`schema.d.ts` drifts from the snapshot. When the API changes: copy the new snapshot here, run
`npm run gen:api`, commit both.

## Branding and the light/dark switch

The look is a **deployment choice** (`databrowser-meta/plans/done/PLAN-web-branding-and-theme.md`):
a brand is a named folder under [`brands/`](brands/) — `brand.css` with the design tokens for
light **and** dark, an optional `brand.json` for a logo and a kicker, fonts and images. Two ship:
`neutral` (the default, today's look plus a dark scheme) and `p300` (the corej.p-300.com house
style). The SPA always loads `/brand/brand.css`; whatever serves it maps `/brand/` to the chosen
folder, selected **by name**: `BRAND=<name>` for `npm run dev` / `vite preview` and the nginx image,
`EDITOR_BRAND_NAME` when bundled into the rest jar. An unknown name refuses to start and lists the
available ones. The token contract and how to add a brand: [`brands/README.md`](brands/README.md).

The colour scheme follows the OS and the header's sun/moon toggle overrides it (a choice equal to
the OS preference is forgotten again, as on the websites); `public/theme-init.js` applies the stored
choice before the first paint. Code: `src/brand/` (the Mantine theme built from the tokens, the
CodeMirror theme, the toggle, the logo), `scripts/vite-brand-plugin.ts` (copies the brands into
`dist/`, serves `/brand/` in dev and preview, checks `BRAND`), `docker/25-cumba-brand.sh` (the same
check in the image).

## Building and running

```bash
npm ci
npm run dev        # Vite on :5173, /api proxied to the rest app on :8081; BRAND=p300 npm run dev
npm run verify     # prettier → eslint → tsc → vitest (coverage 85/85/70/85) → vite build
mvn verify         # the same through frontend-maven-plugin + the release zip (target/*.zip)
```

⭐ **Running both apps with Docker, step by step (clone → build → compose → login): [`DOCKER.md`](DOCKER.md).**

Deployment shapes (bundled into the rest jar, or behind a reverse proxy, or `docker-compose`):
[`assembly/README.md`](assembly/README.md) and the rest repo's README. `Dockerfile` builds the SPA
from the sources (a Node stage) into an nginx image with [`docker/nginx.conf`](docker/nginx.conf) — the reference for any
reverse proxy in front of the two apps (what it forwards, on one origin; a 4 MB request-body
cap; the SPA document's `Content-Security-Policy`, `X-Content-Type-Options: nosniff` and
`frame-ancestors 'none'` — the CSP was measured in a headless browser: no violation, CodeMirror
and Mantine styled); the compose file that
pairs it with the rest container lives in `cumba-oss-corej-rule-editor-rest`. The same recipe runs
for the internal twin on rootless Podman since 2026-10-08; these images have not been started yet.

CI: `.github/workflows/ci.yml` (GitHub Actions: the npm chain through frontend-maven-plugin,
one Maven pass, the release zip on every push, the `publish-image` job, a signed release asset
on a tag) and `.gitea/workflows/main.yml` (the same gate
on the internal Gitea) are copies of `cumba-oss-corej-web`'s — kept in step with those files,
never with the Java workflows; the two deliberately differ from each other (the header of
`ci.yml` lists the five inversions).

## Container image

CI publishes **`docker.io/p300/corej-rule-editor-web`** to Docker Hub, for linux/amd64 and linux/arm64. The
`publish-image` job of `.github/workflows/ci.yml` builds [`Dockerfile.runtime`](Dockerfile.runtime)
from the release zip the build job produced — the zip's dist under nginx, with `docker/nginx.conf`
and `docker/25-cumba-brand.sh` — so the image carries the release's bytes and no Maven or npm runs
inside the image build.

| pushed by      | tags                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------ |
| a tag `vX.Y.Z` | `X.Y.Z` and `latest` — `latest` only ever means a release                                        |
| a push to main | `X.Y.Z-SNAPSHOT`, the pom's `<revision>` (moves with main), and `sha-<short commit>` (immutable) |

The self-building [`Dockerfile`](Dockerfile) and the rest repo's `docker-compose.yml` stay for local
builds from the sources ([`DOCKER.md`](DOCKER.md)); the two runtime stages are kept in step.

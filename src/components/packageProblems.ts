import type { ProblemError } from "../api/client";
import type { PackageProblemT } from "../api/types";

/** Why an export's worker stopped (`503 EXPORT_ABORTED`'s `reason`), in the user's words. */
const ABORT_REASONS: Record<string, string> = {
  TIMEOUT: "it ran past the server's run time limit. Export fewer packages at a time.",
  TOO_LARGE: "it grew past the server's size limit. Export fewer packages at a time.",
  WORKER_FAILED: "the export worker failed. Try again; if it fails again, tell the operator.",
  INTERRUPTED: "the server stopped it (it is shutting down or restarting). Try again shortly.",
};

/**
 * A packages request's problem worded by its `code` (PLAN-feature-rule-editor-packaging P4):
 * what happened and what to do. An unknown code falls back to the server's own detail, with the
 * code beside it so a report can name it.
 */
export function packageProblemText(problem: ProblemError): string {
  switch (problem.code) {
    case "STALE":
      return "The branch or rules-src/package-standards.json changed since the list was read. It was reloaded: review the affected packages again, then save.";
    case "PACKAGE_EXISTS": {
      const file = typeof problem.extra.file === "string" ? problem.extra.file : "This package";
      return `${file} exists already: a rule names it. Add rules to it instead.`;
    }
    case "PACKAGE_INVALID":
      return problem.detail || "The server refused the packages.";
    case "READ_ONLY":
      return "Your token cannot push: package standards are not saved in read-only mode.";
    case "TAG_VIEW":
      return "Tags are read-only. Create a branch to declare a package's standards.";
    case "DEFAULT_BRANCH":
      return "The default branch is read-only. Create a branch for the new package.";
    case "WORKSPACE_EVICTED":
    case "WORKSPACE_CAPACITY":
      return `${problem.detail} Nothing was written.`;
    case "WORKSPACE_BUSY":
      return "The workspace is busy with another request. Try again in a moment.";
    case "RUN_BUSY":
      return "Every run slot of the server is busy, and its queue is full. Try the export again in a moment.";
    case "RUN_IN_PROGRESS":
      return "A run or an export of yours is still in progress. Wait for it to finish, then export.";
    case "RATE_LIMITED":
      return "Too many runs and exports from this address in the last minute. Wait a minute, or log in.";
    case "EXPORT_ABORTED": {
      const reason = typeof problem.extra.reason === "string" ? problem.extra.reason : "";
      return `The export did not finish: ${ABORT_REASONS[reason] ?? `${problem.detail} (${reason || "no reason given"}).`}`;
    }
    case "UNAUTHENTICATED":
    case "SESSION_EVICTED":
      return "Your session ended. Log in again.";
    case "NETWORK":
      return `The server could not be reached: ${problem.detail}`;
    default:
      return `${problem.detail} (${problem.code})`;
  }
}

/** The `problems` of a `400 PACKAGE_INVALID`, read defensively (a missing list is empty). */
export function packageProblemsOf(problem: ProblemError): PackageProblemT[] {
  const raw = problem.extra.problems;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null)
    .map((p) => ({
      code: typeof p.code === "string" ? p.code : "",
      ruleId: typeof p.ruleId === "string" ? p.ruleId : null,
      file: typeof p.file === "string" ? p.file : null,
      message: typeof p.message === "string" ? p.message : "",
    }));
}

/**
 * What to do about one problem of a `400 PACKAGE_INVALID`, by its code, where the server's message
 * alone does not say why; "" for a code whose message says it all.
 */
const PROBLEM_HINTS: Record<string, string> = {
  FAMILY_DIRECTORY:
    "The export copies only the selected families' directories, so a rule is exported only from its own family's directory.",
};

/** The hint for a problem's code ({@link PROBLEM_HINTS}), or "" when it needs none. */
export function problemHint(code: string): string {
  return Object.hasOwn(PROBLEM_HINTS, code) ? PROBLEM_HINTS[code] : "";
}

/** The location of one problem: its rule and file, whichever it names. */
export function problemWhere(p: PackageProblemT): string {
  return [p.ruleId, p.file].filter(Boolean).join(" · ");
}

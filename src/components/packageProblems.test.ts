import { describe, expect, it } from "vitest";
import type { ProblemError } from "../api/client";
import { setAnonymousView } from "../api/client";
import {
  ANONYMOUS_READ_OFF_TEXT,
  limitProblemText,
  packageProblemsOf,
  packageProblemText,
  problemHint,
  problemWhere,
} from "./packageProblems";

function problem(code: string, extra: Record<string, unknown> = {}, detail = "the detail") {
  return { status: 400, code, detail, extra } satisfies ProblemError;
}

describe("packageProblemText", () => {
  it("words every code the packages endpoints answer by the code, not the detail", () => {
    expect(packageProblemText(problem("STALE"))).toMatch(/changed since the list was read/);
    expect(
      packageProblemText(problem("PACKAGE_EXISTS", { file: "rules-cdisc-sdtmig-3-4.json" })),
    ).toBe("rules-cdisc-sdtmig-3-4.json exists already: a rule names it. Add rules to it instead.");
    expect(packageProblemText(problem("PACKAGE_EXISTS"))).toMatch(/^This package exists/);
    expect(packageProblemText(problem("PACKAGE_INVALID"))).toBe("the detail");
    expect(packageProblemText(problem("PACKAGE_INVALID", {}, ""))).toMatch(/refused/);
    expect(packageProblemText(problem("READ_ONLY"))).toMatch(/read-only mode/);
    expect(packageProblemText(problem("TAG_VIEW"))).toMatch(/Tags are read-only/);
    expect(packageProblemText(problem("DEFAULT_BRANCH"))).toMatch(/default branch/);
    expect(packageProblemText(problem("WORKSPACE_EVICTED"))).toBe(
      "the detail Nothing was written.",
    );
    expect(packageProblemText(problem("WORKSPACE_CAPACITY"))).toMatch(/Nothing was written/);
    expect(packageProblemText(problem("WORKSPACE_BUSY"))).toMatch(/busy/);
    expect(packageProblemText(problem("RUN_BUSY"))).toMatch(/run slot .* busy/);
    expect(packageProblemText(problem("RUN_IN_PROGRESS"))).toMatch(/still in progress/);
    expect(packageProblemText(problem("RATE_LIMITED"))).toMatch(/Wait a minute/);
    expect(packageProblemText(problem("UNAUTHENTICATED"))).toMatch(/Log in again/);
    expect(packageProblemText(problem("SESSION_EVICTED"))).toMatch(/Log in again/);
    expect(packageProblemText(problem("NETWORK", {}, "offline"))).toMatch(/offline/);
    expect(packageProblemText(problem("SOMETHING_NEW"))).toBe("the detail (SOMETHING_NEW)");
  });

  it("names why an export was aborted, from its reason", () => {
    const aborted = (reason?: string) =>
      packageProblemText(problem("EXPORT_ABORTED", reason ? { reason } : {}, "stopped"));
    expect(aborted("TIMEOUT")).toMatch(/run time limit/);
    expect(aborted("TOO_LARGE")).toMatch(/size limit/);
    expect(aborted("WORKER_FAILED")).toMatch(/worker failed/);
    expect(aborted("INTERRUPTED")).toMatch(/shutting down/);
    expect(aborted("ODD")).toBe("The export did not finish: stopped (ODD).");
    expect(aborted()).toBe("The export did not finish: stopped (no reason given).");
  });
});

describe("packageProblemText for a visitor of the anonymous view (ANR-C2)", () => {
  it("never says a session ended to a visitor who never had one", () => {
    expect(packageProblemText(problem("UNAUTHENTICATED"), true)).toBe(
      "This needs a login. Log in to continue.",
    );
    expect(packageProblemText(problem("SESSION_EVICTED"), true)).toBe(
      "This needs a login. Log in to continue.",
    );
    expect(packageProblemText(problem("ANONYMOUS_READ_OFF"), true)).toBe(ANONYMOUS_READ_OFF_TEXT);
    expect(ANONYMOUS_READ_OFF_TEXT).toBe(
      "This instance no longer serves anonymous reading. Log in to continue.",
    );
  });

  it("in a session view ANONYMOUS_READ_OFF is a session that ended (an expired cookie)", () => {
    expect(packageProblemText(problem("ANONYMOUS_READ_OFF"), false)).toBe(
      "Your session ended. Log in again.",
    );
    expect(packageProblemText(problem("UNAUTHENTICATED"), false)).toBe(
      "Your session ended. Log in again.",
    );
  });

  it("takes the view the client shows when none is given", () => {
    setAnonymousView(true);
    expect(packageProblemText(problem("UNAUTHENTICATED"))).toMatch(/^This needs a login/);
    setAnonymousView(false);
    expect(packageProblemText(problem("UNAUTHENTICATED"))).toMatch(/^Your session ended/);
  });
});

describe("limitProblemText (ANR-C4)", () => {
  it("words each limit for the action that hit it; the export keeps its texts", () => {
    expect(limitProblemText(problem("RATE_LIMITED"), "search")).toBe(
      "Too many searches from this address in the last minute. Wait a minute, or log in.",
    );
    expect(limitProblemText(problem("RATE_LIMITED"), "run")).toBe(
      "Too many runs and exports from this address in the last minute. Wait a minute, or log in.",
    );
    expect(limitProblemText(problem("RUN_BUSY"), "run")).toBe(
      "Every run slot of the server is busy, and its queue is full. Try the run again in a moment.",
    );
    expect(limitProblemText(problem("RUN_IN_PROGRESS"), "run")).toBe(
      "A run or an export of yours is still in progress. Wait for it to finish, then run.",
    );
    // the export's own wording, unchanged by the extraction
    expect(packageProblemText(problem("RUN_BUSY"))).toBe(
      "Every run slot of the server is busy, and its queue is full. Try the export again in a moment.",
    );
    expect(packageProblemText(problem("RUN_IN_PROGRESS"))).toBe(
      "A run or an export of yours is still in progress. Wait for it to finish, then export.",
    );
    expect(packageProblemText(problem("RATE_LIMITED"))).toBe(
      "Too many runs and exports from this address in the last minute. Wait a minute, or log in.",
    );
  });

  it("is null for any other problem", () => {
    expect(limitProblemText(problem("STALE"), "run")).toBeNull();
    expect(limitProblemText(problem("UNAUTHENTICATED"), "search")).toBeNull();
  });
});

describe("packageProblemsOf", () => {
  it("reads the problems list defensively", () => {
    expect(packageProblemsOf(problem("PACKAGE_INVALID"))).toEqual([]);
    const list = packageProblemsOf(
      problem("PACKAGE_INVALID", {
        problems: [
          { code: "INCOMPLETE_STANDARDS", ruleId: "CDISC-X", file: null, message: "no version" },
          { message: 3 },
          "junk",
        ],
      }),
    );
    expect(list).toEqual([
      { code: "INCOMPLETE_STANDARDS", ruleId: "CDISC-X", file: null, message: "no version" },
      { code: "", ruleId: null, file: null, message: "" },
    ]);
    expect(problemWhere(list[0])).toBe("CDISC-X");
    expect(problemWhere({ code: "", ruleId: "R", file: "f.json", message: "" })).toBe("R · f.json");
  });
});

describe("problemHint", () => {
  it("says what to do about a rule filed under another family's directory, and nothing else", () => {
    expect(problemHint("FAMILY_DIRECTORY")).toMatch(/only the selected families' directories/);
    expect(problemHint("LOAD_FAILED")).toBe("");
    expect(problemHint("toString")).toBe("");
  });
});

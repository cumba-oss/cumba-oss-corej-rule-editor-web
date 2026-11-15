// The planted controls of scripts/check-notices.ts: each of its rules seen red on a break planted
// into a real notice, which scripts/notices.mjs writes here from this tree's lock file and
// node_modules (run as a process, so the check under test still imports nothing of it).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { NOTICE_FILE, problems, shipped } from "./check-notices.ts";

const REPO = path.resolve(__dirname, "..");
const LOCK = JSON.parse(fs.readFileSync(path.join(REPO, "package-lock.json"), "utf8"));
const RULE = `${"-".repeat(78)}\n`;
let dir: string;
let notice: string;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-notices-"));
  const out = path.join(dir, NOTICE_FILE);
  const run = spawnSync(process.execPath, [path.join(REPO, "scripts/notices.mjs"), out], {
    encoding: "utf8",
  });
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
  notice = fs.readFileSync(out, "utf8");
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** The `name@version` the lock ships of a package. */
function key(name: string): string {
  const found = [...shipped(LOCK).keys()].find((k) => k.startsWith(`${name}@`));
  expect(found, name).toBeDefined();
  return found as string;
}

/** One package's entry of the notice. */
function entry(name: string): string {
  const found = notice.split(RULE).find((p) => p.startsWith(`Package: ${key(name)}\n`));
  expect(found, name).toBeDefined();
  return found as string;
}

/** The notice with one package's entry replaced (or deleted, when `replace` returns null). */
function planted(name: string, replace: (entry: string) => string | null): string {
  const start = `Package: ${key(name)}\n`;
  const parts = notice.split(RULE);
  expect(parts.filter((p) => p.startsWith(start))).toHaveLength(1);
  return parts
    .map((p) => (p.startsWith(start) ? replace(p) : p))
    .filter((p) => p !== null)
    .join(RULE);
}

function check(text: string | null): string[] {
  return problems(text, LOCK, REPO);
}

describe("check-notices", () => {
  it("passes the notice the build writes, naming every shipped package", () => {
    expect(check(notice)).toEqual([]);
    for (const k of shipped(LOCK).keys()) {
      expect(notice).toContain(`Package: ${k}\n`);
    }
    expect(shipped(LOCK).has(key("vite"))).toBe(true);
    expect(shipped(LOCK).has(key("rolldown"))).toBe(true);
  });

  it("sees a missing file", () => {
    expect(check(null)).toEqual([`${NOTICE_FILE} is missing`]);
  });

  it("sees a deleted entry", () => {
    expect(check(planted("react", () => null))).toEqual([
      `the npm package ${key("react")} has no entry in ${NOTICE_FILE}`,
    ]);
  });

  it("sees an entry for a package the lock does not ship", () => {
    const extra = entry("react").replace(`Package: ${key("react")}`, "Package: left-pad@1.3.0");
    expect(check(`${notice}${RULE}${extra}`)).toEqual([
      `${NOTICE_FILE} names left-pad@1.3.0, which the web application does not ship`,
    ]);
  });

  it("sees an emptied licence", () => {
    expect(check(planted("react-dom", (e) => e.replace(/^Licence: .*$/m, "Licence: ")))).toEqual([
      `${NOTICE_FILE}: ${key("react-dom")} names no licence`,
    ]);
  });

  it("sees a text cut short", () => {
    const cut = planted("tslib", (e) => e.slice(0, e.indexOf("\n\n") + 200));
    expect(check(cut)).toEqual([
      expect.stringMatching(
        new RegExp(`^${NOTICE_FILE}: ${key("tslib")} has no licence text \\(\\d+\\)$`),
      ),
    ]);
  });

  it("sees a template text", () => {
    const template = planted("clsx", (e) =>
      e.replace(/^Copyright .*$/m, "Copyright (c) <year> <copyright holders>"),
    );
    expect(check(template)).toContain(
      `${NOTICE_FILE}: ${key("clsx")} carries the template placeholder <year>`,
    );
  });

  it("sees an MIT text without its copyright line", () => {
    const bare = planted("scheduler", (e) => e.replace(/^Copyright .*\n/gm, ""));
    expect(check(bare)).toContain(`${NOTICE_FILE}: ${key("scheduler")} holds no copyright notice`);
  });

  it("sees another package's text in an entry", () => {
    const reactText = entry("react");
    const swapped = planted("yaml", (e) =>
      e.slice(0, e.indexOf("File: ")).concat(reactText.slice(reactText.indexOf("File: "))),
    );
    const found = check(swapped);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(
      new RegExp(`^${NOTICE_FILE}: ${key("yaml")} holds none of its package's copyright lines`),
    );
  });
});

// Checks the built SPA's third-party notice (PACK O review RV-FINAL, F-F) against package-lock.json
// ON ITS OWN: it does not import scripts/notices.mjs, which writes the file, so a wrong package
// selection or a dropped text in the generator reds here instead of passing with it.
//
// Rules: the file exists; every package of the lock's production set (neither `dev` nor
// `devOptional`) and of BUILD_RUNTIME has its entry, and every entry is such a package; each entry
// names its licence and holds a licence text (not cut short, no template placeholder); a licence
// that grants only with "the above copyright notice" (MIT, BSD, 0BSD, ISC) comes with a copyright
// line; and an entry holds at least one of the copyright lines its installed package's own
// licence files carry (so a text is that package's, not another's).
//
// Run by `npm run notices:check`, the last step of `npm run verify` - after `npm run build`, on
// the dist/ the release zip is assembled from. Usage: node scripts/check-notices.ts [dist].
// Its planted controls: scripts/check-notices.test.ts.
import * as fs from "node:fs";
import * as path from "node:path";
import * as process from "node:process";
import { fileURLToPath } from "node:url";

/** The notice file, at the site root. */
export const NOTICE_FILE = "THIRD-PARTY-NOTICES.txt";

/** Build tools whose runtime code the bundle carries (scripts/notices.mjs names the same). */
export const BUILD_RUNTIME = ["rolldown", "vite"];

/** Below this an entry holds no licence text (the shortest, tslib's 0BSD, has ~640 bytes). */
export const MIN_TEXT = 500;

/** Licences that grant only with "the above copyright notice" (by name, anywhere in it). */
const NOTICE_LICENCE = /\b(mit|bsd|0bsd|isc)\b/i;

/** A template's placeholder for the copyright line it leaves to be filled in. */
const TEMPLATE = /<year>|\[year\]|<owner>|<copyright holders?>|\[fullname\]|<organization>/i;

/** A copyright line: one that begins with "Copyright", "(c)" or "©" - not the word in the terms. */
const NOTICE_LINE = /^\s*(copyright\b|\(c\)|©)/i;

/** A licence file an installed package ships. */
const OWN_FILE = /licen[cs]e|copying|notice/i;

const PACKAGE = "Package: ";
const LICENCE = "Licence: ";
const MODULES = "node_modules/";

type LockEntry = { version?: string; dev?: boolean; devOptional?: boolean };

/** A package the notice must name. */
export type Shipped = { key: string; path: string };

/**
 * The packages the notice must name, by `name@version`: the lock's production set and the build
 * runtime.
 */
export function shipped(lock: { packages: Record<string, LockEntry> }): Map<string, Shipped> {
  const out = new Map<string, Shipped>();
  for (const [p, entry] of Object.entries(lock.packages)) {
    if (p === "") {
      continue;
    }
    const name = p.substring(p.lastIndexOf(MODULES) + MODULES.length);
    const runtime = p === MODULES + name && BUILD_RUNTIME.includes(name);
    if ((entry.dev || entry.devOptional) && !runtime) {
      continue;
    }
    const key = `${name}@${entry.version ?? ""}`;
    if (!out.has(key)) {
      out.set(key, { key, path: p });
    }
  }
  return out;
}

/** The copyright lines of an installed package's own licence files (none for an override). */
function ownNotices(packageDir: string): string[] {
  if (!fs.existsSync(packageDir)) {
    return [];
  }
  const lines: string[] = [];
  for (const f of fs.readdirSync(packageDir)) {
    const file = path.join(packageDir, f);
    if (OWN_FILE.test(f) && fs.statSync(file).isFile()) {
      for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        if (NOTICE_LINE.test(line)) {
          lines.push(line.trim());
        }
      }
    }
  }
  return lines;
}

/**
 * Every broken rule of a notice.
 *
 * @param notice the notice file's text, or null when the file is missing.
 * @param lock the parsed package-lock.json.
 * @param moduleRoot the directory holding node_modules (for the packages' own copyright lines).
 */
export function problems(
  notice: string | null,
  lock: { packages: Record<string, LockEntry> },
  moduleRoot: string,
): string[] {
  if (notice === null) {
    return [`${NOTICE_FILE} is missing`];
  }
  const entries = new Map<string, { licence: string; text: string[] }>();
  let current: { licence: string; text: string[] } | null = null;
  for (const line of notice.split(/\r?\n/)) {
    if (line.startsWith(PACKAGE)) {
      current = { licence: "", text: [] };
      entries.set(line.substring(PACKAGE.length).trim(), current);
    } else if (current !== null && line.startsWith(LICENCE) && current.licence === "") {
      current.licence = line.substring(LICENCE.length).trim();
    } else if (current !== null && !line.startsWith("File: ") && !line.startsWith("-----")) {
      current.text.push(line);
    }
  }
  const out = new Set<string>();
  const expected = shipped(lock);
  for (const key of expected.keys()) {
    if (!entries.has(key)) {
      out.add(`the npm package ${key} has no entry in ${NOTICE_FILE}`);
    }
  }
  for (const [key, entry] of entries) {
    const pkg = expected.get(key);
    if (pkg === undefined) {
      out.add(`${NOTICE_FILE} names ${key}, which the web application does not ship`);
    }
    if (entry.licence === "") {
      out.add(`${NOTICE_FILE}: ${key} names no licence`);
    }
    const text = entry.text.join("\n").trim();
    if (text.length < MIN_TEXT) {
      out.add(`${NOTICE_FILE}: ${key} has no licence text (${text.length})`);
    }
    const template = TEMPLATE.exec(text);
    if (template !== null) {
      out.add(`${NOTICE_FILE}: ${key} carries the template placeholder ${template[0]}`);
    }
    const lines = entry.text.map((l) => l.trim());
    if (NOTICE_LICENCE.test(entry.licence) && !lines.some((l) => NOTICE_LINE.test(l))) {
      out.add(`${NOTICE_FILE}: ${key} holds no copyright notice`);
    }
    if (pkg !== undefined) {
      const own = ownNotices(path.join(moduleRoot, pkg.path));
      if (own.length > 0 && !own.some((l) => lines.includes(l))) {
        out.add(`${NOTICE_FILE}: ${key} holds none of its package's copyright lines (${own[0]})`);
      }
    }
  }
  return [...out];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const file = path.resolve(root, process.argv[2] ?? "dist", NOTICE_FILE);
  const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
  const found = problems(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null, lock, root);
  if (found.length > 0) {
    for (const p of found) {
      console.error(`[notices:check] ${p}`);
    }
    console.error(`[notices:check] ${found.length} problem(s) in ${file}`);
    process.exit(1);
  }
  console.log(`[notices:check] ${file}: ${shipped(lock).size} packages, each with its licence`);
}

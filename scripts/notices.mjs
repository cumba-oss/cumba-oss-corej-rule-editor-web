// Writes the third-party notice of the built SPA (PACK O review RV-FINAL, F-F): the minified bundle
// in dist/assets/ carries the code of the npm packages it was built from, without their copyright
// and permission notices (the minifier drops the banners), so the site ships them in this file -
// dist/THIRD-PARTY-NOTICES.txt, at the site root of the release zip and of the container image.
// Ported from cumba-file-server's lib/cumba-file-server-web/scripts/notices.mjs (cff21c6).
//
// The packages are package-lock.json's production set (every entry neither `dev` nor
// `devOptional`) plus BUILD_RUNTIME: the build tools whose own runtime code the bundle carries
// (vite's module-preload polyfill and preload helper, rolldown's chunk runtime - measured on a
// source-mapped build). Each entry names the package, its version and its declared licence, then
// the full text of every licence file the installed package ships (LICENSE / LICENCE / COPYING /
// NOTICE, and a THIRD-PARTY-LICENSE beside them: rolldown's credits the esbuild and rollup code its
// runtime derives from), read from node_modules, never fetched. A package that ships none takes
// its upstream licence file from notice-overrides/<name>.txt (tracked, its source named in
// notice-overrides/README.md); a package with neither fails the build, naming it, as does an
// override a package no longer needs.
//
// scripts/check-notices.ts checks the written file against the lock file on its own (npm run
// notices:check, the last step of npm run verify). Usage: node scripts/notices.mjs [output]
// (default dist/THIRD-PARTY-NOTICES.txt).
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const moduleRoot = resolve(here, "..");

/** Build tools whose runtime code the bundle carries; check-notices.ts names the same. */
const BUILD_RUNTIME = ["rolldown", "vite"];

/** A licence file of a package: [THIRD-PARTY-]LICENSE, LICENCE, COPYING, NOTICE, any suffix. */
const LICENCE_FILE = /^(third[-_]party[-_])?(licen[cs]e|copying|notice)([-._].*)?$/i;

/** Where a licence file stops being the package's own licence (vite: its bundled dependencies). */
const OWN_PART_ENDS = /^# Licenses of bundled dependencies/m;

/**
 * The packages of the notice, in the lock's order: path in node_modules, name, version, licence.
 *
 * @param {Record<string, {version?: string, license?: string, dev?: boolean, devOptional?: boolean}>} packages
 *   the lock file's `packages`.
 */
function noticePackages(packages) {
  const out = [];
  for (const [path, entry] of Object.entries(packages)) {
    if (path === "") {
      continue;
    }
    const name = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
    const runtime = path === `node_modules/${name}` && BUILD_RUNTIME.includes(name);
    if ((entry.dev || entry.devOptional) && !runtime) {
      continue;
    }
    out.push({ path, name, version: entry.version ?? "", licence: entry.license ?? "" });
  }
  for (const name of BUILD_RUNTIME) {
    if (!out.some((p) => p.path === `node_modules/${name}`)) {
      throw new Error(`the build runtime package ${name} is not in package-lock.json`);
    }
  }
  return out;
}

/**
 * The licence texts of one installed package: each licence file, or its override.
 *
 * @param {string} aDir the package's directory.
 * @param {string} aName the package's name.
 * @param {string} aOverrides the overrides' directory.
 */
function licenceTexts(aDir, aName, aOverrides) {
  const files = readdirSync(aDir)
    .filter((f) => LICENCE_FILE.test(f) && statSync(join(aDir, f)).isFile())
    .sort();
  const override = join(aOverrides, `${aName.replaceAll("/", "__")}.txt`);
  if (files.length === 0) {
    if (!existsSync(override)) {
      throw new Error(
        `${aName} ships no licence file: add its upstream one as ${override} (and its source to the README there)`,
      );
    }
    return [
      { file: `upstream licence file (notice-overrides)`, text: readFileSync(override, "utf8") },
    ];
  }
  if (existsSync(override)) {
    throw new Error(`${aName} ships its licence file now: delete ${override}`);
  }
  return files.map((f) => {
    const text = readFileSync(join(aDir, f), "utf8");
    const end = text.search(OWN_PART_ENDS);
    return { file: f, text: end > 0 ? text.slice(0, end) : text };
  });
}

/**
 * The notice text.
 *
 * @param {string} aRoot the module's directory (package-lock.json, node_modules, notice-overrides).
 */
function notice(aRoot) {
  const lock = JSON.parse(readFileSync(join(aRoot, "package-lock.json"), "utf8"));
  const rule = "-".repeat(78);
  const parts = [
    "Third-party software in this web application",
    "",
    "This web application is built from the npm packages below, and its minified bundle (assets/)",
    "carries their code. Each is listed with the licence its package declares and the full text of",
    "the licence files it ships.",
    "",
  ];
  for (const p of noticePackages(lock.packages)) {
    parts.push(rule, `Package: ${p.name}@${p.version}`, `Licence: ${p.licence}`);
    for (const t of licenceTexts(join(aRoot, p.path), p.name, join(aRoot, "notice-overrides"))) {
      parts.push(`File: ${t.file}`, "", t.text.trimEnd(), "");
    }
  }
  return `${parts.join("\n")}\n`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = resolve(moduleRoot, process.argv[2] ?? "dist/THIRD-PARTY-NOTICES.txt");
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, notice(moduleRoot));
  console.log(`[notices] ${output}`);
}

// docker/20-cumba-api-base.envsh (PLAN-rule-editor-split-origin.md SO2 / SO3): SOURCED by the nginx
// image's entrypoint, it refuses an API_BASE_URL or API_UPSTREAM_URL the split deployment cannot
// use, writes config.js, exports the normalised API_BASE_URL and appends it to the envsubst filter
// - before the template is rendered. Driven through sh the way the image runs it: sourced under
// `set -eu`, and inside a copy of the image's entrypoint loop.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const REPO = path.resolve(__dirname, "..");
const SCRIPT = path.join(REPO, "docker/20-cumba-api-base.envsh");
const WINDOWS = process.platform === "win32";
/** `sh` on the PATH: the script is driven through it (never on Windows). */
const HAS_SH = !WINDOWS && spawnSync("sh", ["-c", "exit 0"]).status === 0;
/** What the end-to-end loop needs besides sh: `sort -V`, awk and envsubst (gettext). */
const HAS_LOOP_TOOLS =
  HAS_SH &&
  spawnSync("sh", ["-c", "printf 'a\\n' | sort -V && command -v awk && command -v envsubst"])
    .status === 0;
const API = "https://editor-api.example.com";
const UPSTREAM = "https://editor-api.example.com";
const FILTER = "API_UPSTREAM_URL|API_UPSTREAM_CA_FILE|BRAND";
let dir: string;
let html: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "api-base-entrypoint-"));
  html = path.join(dir, "html");
  fs.mkdirSync(html);
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/**
 * Sources the script under `set -eu` (the image's 15-local-resolvers.envsh leaves both set) and
 * prints what it left behind: the two exports, as a later script sees them, and any helper.
 */
function source(env: Record<string, string | undefined>, root = html) {
  const full: Record<string, string> = { PATH: process.env.PATH ?? "", CUMBA_HTML_ROOT: root };
  for (const [k, v] of Object.entries(env)) if (v !== undefined) full[k] = v;
  const probe = [
    "set -eu",
    '. "$1"',
    'sh -c \'printf "base=[%s]\\nfilter=[%s]\\n" "${API_BASE_URL-unset}" "${NGINX_ENVSUBST_FILTER-unset}"\'',
    "set | grep '^cumba_api_' || true",
    "command -v cumba_api_fail || true",
  ].join("\n");
  const result = spawnSync("sh", ["-c", probe, "sh", SCRIPT], { env: full, encoding: "utf8" });
  return { rc: result.status, out: result.stdout, err: result.stderr };
}

/** A split deployment's environment: `aBase` as API_BASE_URL, an https upstream, the filter. */
function split(aBase: string) {
  return source({ API_BASE_URL: aBase, API_UPSTREAM_URL: UPSTREAM, NGINX_ENVSUBST_FILTER: FILTER });
}

/** config.js as the browser runs it: the apiBaseUrl it sets, or undefined if there is none. */
function configJs(root = html): unknown {
  const file = path.join(root, "config.js");
  if (!fs.existsSync(file)) return undefined;
  const win: { __CUMBA_EDITOR_CONFIG__?: { apiBaseUrl?: unknown } } = {};
  new Function("window", fs.readFileSync(file, "utf8"))(win);
  return win.__CUMBA_EDITOR_CONFIG__?.apiBaseUrl;
}

describe("docker/20-cumba-api-base.envsh", () => {
  it("is committed executable (the entrypoint ignores a non-executable script)", () => {
    if (!WINDOWS) expect(fs.statSync(SCRIPT).mode & 0o111).toBe(0o111);
    // An EMPTY listing fails: a guard that matches nothing went vacuous.
    const tracked = spawnSync("git", ["ls-files", "-s", "docker/20-cumba-api-base.envsh"], {
      cwd: REPO,
      encoding: "utf8",
    });
    expect(tracked.status).toBe(0);
    expect(tracked.stdout.trim()).not.toBe("");
    expect(tracked.stdout.startsWith("100755 ")).toBe(true);
  });

  it.skipIf(!HAS_SH)("keeps the API on this origin when API_BASE_URL is empty or unset", () => {
    for (const none of ["", undefined]) {
      // the image default upstream is fine here: nothing is split
      const r = source({
        API_BASE_URL: none,
        API_UPSTREAM_URL: "http://rule-editor-rest:8081",
        NGINX_ENVSUBST_FILTER: FILTER,
      });
      expect(r, String(none)).toMatchObject({ rc: 0, err: "" });
      expect(r.out).toContain("base=[]\n");
      expect(r.out).toContain("cumba api base: the API is on this origin");
      expect(configJs()).toBe("");
    }
  });

  it.skipIf(!HAS_SH)(
    "accepts an https origin (http for localhost only), strips one trailing / and exports it",
    () => {
      for (const [given, normalised] of [
        [API, API],
        [`${API}/`, API],
        ["https://editor-api.example.com:8443", "https://editor-api.example.com:8443"],
        ["https://api_1.internal", "https://api_1.internal"],
        ["https://10.0.0.7:8443", "https://10.0.0.7:8443"],
        ["https://[2001:db8::1]:8443/", "https://[2001:db8::1]:8443"],
        ["http://localhost:8081", "http://localhost:8081"],
        ["http://127.0.0.1/", "http://127.0.0.1"],
      ]) {
        const r = split(given);
        expect(r, given).toMatchObject({ rc: 0, err: "" });
        // the value a later script (envsubst) sees, the CSP's - not only config.js's (RV-O11 R1)
        expect(r.out, given).toContain(`base=[${normalised}]\n`);
        expect(r.out).toContain(`cumba api base: the SPA calls the API at ${normalised}`);
        expect(configJs(), given).toBe(normalised);
      }
    },
  );

  it.skipIf(!HAS_SH)("refuses anything but empty or scheme://host[:port]", () => {
    const cases: [string, string][] = [
      ["editor-api.example.com", "must be empty (the API on this origin) or https://"],
      ["HTTPS://editor-api.example.com", "must be empty (the API on this origin) or https://"],
      ["ftp://editor-api.example.com", "must be empty (the API on this origin) or https://"],
      ["//editor-api.example.com", "must be empty (the API on this origin) or https://"],
      ["https://", "must be empty (the API on this origin) or https://"],
      [`${API}/api`, "has a path, query or fragment"],
      [`${API}//`, "has a path, query or fragment"],
      [`${API}/x/`, "has a path, query or fragment"],
      [`${API}?a=1`, "has a path, query or fragment"],
      [`${API}#f`, "has a path, query or fragment"],
      ["https://user@editor-api.example.com", "carries user information"],
      ["https://:8443", "has no valid host[:port]"],
      ["https://editor-api.example.com:", "has no valid host[:port]"],
      ["https://editor-api.example.com:x", "has no valid host[:port]"],
      ["https://editor api.example.com", "has no valid host[:port]"],
      ['https://editor-api.example.com"', "has no valid host[:port]"],
      ["https://editor-api.example.com;x", "has no valid host[:port]"],
      ["https://editor-api.example.com'", "has no valid host[:port]"],
      ["https://-editor-api.example.com", "has no valid host[:port]"],
      ["https://::1", "has no valid host[:port]"],
      ["https://editor-api.example.com:0", "port 0, outside 1-65535"],
      ["https://editor-api.example.com:65536", "port 65536, outside 1-65535"],
      ["http://editor-api.example.com", "is plain http"],
      ["http://[::1]:8081", "is plain http"],
      ["http://localhost.example.com", "is plain http"],
      // review RV-O11-M M1: the regex matches line by line - a newline must not slip through
      [`${API}\n`, "holds a control character"],
      [`${API}\nx" always; add_header X-Injected 1`, "holds a control character"],
      [`${API}\r`, "holds a control character"],
      [`https://editor-api.example.com\t:8443`, "holds a control character"],
    ];
    for (const [bad, message] of cases) {
      const r = split(bad);
      expect(r.rc, bad).toBe(1);
      expect(r.err, bad).toContain(message);
      expect(r.err, bad).toContain("cumba api base: API_BASE_URL");
      expect(configJs(), bad).toBeUndefined(); // nothing written before the refusal
    }
  });

  it.skipIf(!HAS_SH)(
    "refuses, with an https API_BASE_URL, an upstream that is not https or is the image default (SO3)",
    () => {
      for (const [upstream, message] of [
        [undefined, "must be https://<the API host>[:port]"],
        ["", "must be https://<the API host>[:port]"],
        ["ftp://editor-api.example.com", "must be https://<the API host>[:port]"],
        ["http://rule-editor-rest:8081", "not the image default http://rule-editor-rest:8081"],
        ["http://rule-editor-rest:8081/", "not the image default http://rule-editor-rest:8081"],
        ["http://editor-api.example.com", "API_BASE_URL is https, so API_UPSTREAM_URL"],
      ] as [string | undefined, string][]) {
        const r = source({
          API_BASE_URL: API,
          API_UPSTREAM_URL: upstream,
          NGINX_ENVSUBST_FILTER: FILTER,
        });
        expect(r.rc, String(upstream)).toBe(1);
        expect(r.err, String(upstream)).toContain(message);
        expect(r.err, String(upstream)).toContain("the image default http://rule-editor-rest:8081");
        expect(configJs()).toBeUndefined();
      }
    },
  );

  // RV-O13-M-A L3: SO2 allows a plain-http API_BASE_URL for localhost / 127.0.0.1 (a local split
  // test); SO3 used to demand an https upstream beside it all the same, which made that shape
  // unusable. Beside a plain-http localhost API_BASE_URL a plain-http upstream starts; the image
  // default and a non-http(s) value are still refused.
  it.skipIf(!HAS_SH)(
    "accepts, beside an http://localhost API_BASE_URL, a plain-http upstream that is not the image default (SO3)",
    () => {
      for (const [base, upstream] of [
        ["http://localhost:8081", "http://host.docker.internal:8081"],
        ["http://127.0.0.1:8081", "http://192.168.1.20:8081"],
        ["http://localhost:8081", "https://editor-api.example.com"],
      ]) {
        const r = source({
          API_BASE_URL: base,
          API_UPSTREAM_URL: upstream,
          NGINX_ENVSUBST_FILTER: FILTER,
        });
        expect(r, `${base} + ${upstream}`).toMatchObject({ rc: 0, err: "" });
        expect(configJs(), upstream).toBe(base);
      }
      for (const [upstream, message] of [
        ["http://rule-editor-rest:8081", "not the image default http://rule-editor-rest:8081"],
        ["", "must be https://<the API host>[:port] (plain http only beside an http://localhost"],
        ["ftp://localhost:8081", "must be https://<the API host>[:port]"],
      ]) {
        fs.rmSync(path.join(html, "config.js"), { force: true }); // written by the accepted cases
        const r = source({
          API_BASE_URL: "http://localhost:8081",
          API_UPSTREAM_URL: upstream,
          NGINX_ENVSUBST_FILTER: FILTER,
        });
        expect(r.rc, upstream).toBe(1);
        expect(r.err, upstream).toContain(message);
        expect(configJs(), upstream).toBeUndefined();
      }
    },
  );

  it.skipIf(!HAS_SH)(
    "appends API_BASE_URL to the envsubst filter once, never to an empty one",
    () => {
      expect(split(API).out).toContain(`filter=[${FILTER}|API_BASE_URL]\n`);
      const again = source({ NGINX_ENVSUBST_FILTER: `${FILTER}|API_BASE_URL` });
      expect(again.out).toContain(`filter=[${FILTER}|API_BASE_URL]\n`);
      // an empty filter already substitutes every variable; unset stays unset
      expect(source({ NGINX_ENVSUBST_FILTER: "" }).out).toContain("filter=[]\n");
      expect(source({}).out).toContain("filter=[unset]\n");
    },
  );

  it.skipIf(!HAS_SH)("runs under set -eu with nothing set, and leaves no helper behind", () => {
    const r = source({});
    expect(r).toMatchObject({ rc: 0, err: "" });
    expect(r.out).toContain("base=[]\n");
    // nothing named cumba_api_* - neither a variable nor the function
    expect(r.out).not.toMatch(/cumba_api_/);
  });

  it.skipIf(!HAS_SH)("rewrites config.js at every start, nothing kept from an earlier one", () => {
    expect(split(API).rc).toBe(0);
    expect(configJs()).toBe(API);
    expect(split("").rc).toBe(0);
    expect(configJs()).toBe("");
    expect(fs.readdirSync(html)).toEqual(["config.js"]); // no temporary file left
  });

  it.skipIf(!HAS_SH)("keeps the shipped default on an unwritable root, refuses a set value", () => {
    const missing = path.join(dir, "missing");
    const same = source({ NGINX_ENVSUBST_FILTER: FILTER }, missing);
    expect(same.rc).toBe(0);
    expect(same.out).toContain("is not writable; the shipped same-origin default stays");
    const set = source({ API_BASE_URL: API, API_UPSTREAM_URL: UPSTREAM }, missing);
    expect(set.rc).toBe(1);
    expect(set.err).toContain("cannot write");
  });
});

describe("in the image's entrypoint", () => {
  /** The image's own names in /docker-entrypoint.d (nginx:1.30.7-alpine, measured 2026-11-19). */
  const IMAGE = [
    "10-listen-on-ipv6-by-default.sh",
    "15-local-resolvers.envsh",
    "20-envsubst-on-templates.sh",
    "30-tune-worker-processes.sh",
  ];
  const OURS = ["20-cumba-api-base.envsh", "20-cumba-upstream.sh", "25-cumba-brand.sh"];

  it.skipIf(!HAS_LOOP_TOOLS)("sorts before the upstream check and the render (sort -V)", () => {
    const names = [...IMAGE, ...OURS].map((n) => `/docker-entrypoint.d/${n}`);
    const sorted = spawnSync("sort", ["-V"], {
      input: names.reverse().join("\n") + "\n",
      encoding: "utf8",
    }).stdout.trim();
    expect(sorted.split("\n").map((p) => path.basename(p))).toEqual([
      "10-listen-on-ipv6-by-default.sh",
      "15-local-resolvers.envsh",
      "20-cumba-api-base.envsh",
      "20-cumba-upstream.sh",
      "20-envsubst-on-templates.sh",
      "25-cumba-brand.sh",
      "30-tune-worker-processes.sh",
    ]);
  });

  /**
   * The image's /docker-entrypoint.sh loop (nginx:1.30.7-alpine, logging dropped) over a directory
   * holding: the image's set -eu resolver step, this script, the real upstream check, and the
   * image's envsubst step rendering docker/nginx.conf - so what reaches the CSP is measured.
   */
  function entrypoint(env: Record<string, string>) {
    const d = path.join(dir, "docker-entrypoint.d");
    fs.mkdirSync(d);
    const conf = path.join(dir, "default.conf");
    const ca = path.join(dir, "ca.crt");
    fs.writeFileSync(ca, "-----BEGIN CERTIFICATE-----\n");
    fs.writeFileSync(path.join(d, "15-local-resolvers.envsh"), "set -eu\nreturn 0\n", {
      mode: 0o755,
    });
    fs.copyFileSync(SCRIPT, path.join(d, "20-cumba-api-base.envsh"));
    fs.copyFileSync(
      path.join(REPO, "docker/20-cumba-upstream.sh"),
      path.join(d, "20-cumba-upstream.sh"),
    );
    fs.writeFileSync(
      path.join(d, "20-envsubst-on-templates.sh"),
      [
        "#!/bin/sh",
        "set -e",
        'filter="${NGINX_ENVSUBST_FILTER:-}"',
        `defined_envs=$(printf '\${%s} ' $(awk -v filter="$filter" 'END { for (name in ENVIRON) { print ( name ~ filter ) ? name : "" } }' < /dev/null))`,
        `envsubst "$defined_envs" < "${path.join(REPO, "docker/nginx.conf")}" > "${conf}"`,
      ].join("\n") + "\n",
    );
    for (const f of fs.readdirSync(d)) fs.chmodSync(path.join(d, f), 0o755);
    const loop = [
      "set -e",
      `find "${d}/" -follow -type f -print | sort -V | while read -r f; do`,
      '    case "$f" in',
      '        *.envsh) if [ -x "$f" ]; then . "$f"; fi ;;',
      '        *.sh) if [ -x "$f" ]; then "$f"; fi ;;',
      "    esac",
      "done",
      "echo entrypoint-done",
    ].join("\n");
    const full: Record<string, string> = {
      PATH: process.env.PATH ?? "",
      CUMBA_HTML_ROOT: html,
      API_UPSTREAM_CA_FILE: ca,
      BRAND: "neutral",
      NGINX_ENVSUBST_FILTER: FILTER,
      ...env,
    };
    const r = spawnSync("sh", ["-c", loop], { env: full, encoding: "utf8" });
    const rendered = fs.existsSync(conf) ? fs.readFileSync(conf, "utf8") : undefined;
    const csp = /add_header Content-Security-Policy "default-src 'self';[^"]*"/.exec(
      rendered ?? "",
    )?.[0];
    return { rc: r.status, out: r.stdout, err: r.stderr, rendered, csp };
  }

  it.skipIf(!HAS_LOOP_TOOLS)("renders the normalised origin into connect-src", () => {
    const r = entrypoint({ API_BASE_URL: `${API}/`, API_UPSTREAM_URL: UPSTREAM });
    expect(r.rc, r.err).toBe(0);
    expect(r.out).toContain("entrypoint-done");
    expect(r.csp).toContain(`connect-src 'self' ${API}; object-src`);
    expect(r.rendered).not.toContain("${API_BASE_URL}");
    expect(r.rendered).toContain(`proxy_pass ${UPSTREAM};`);
    expect(configJs()).toBe(API);
  });

  it.skipIf(!HAS_LOOP_TOOLS)("renders 'self' alone in the same-origin default", () => {
    const r = entrypoint({ API_BASE_URL: "", API_UPSTREAM_URL: "http://rule-editor-rest:8081" });
    expect(r.rc, r.err).toBe(0);
    expect(r.csp).toContain("connect-src 'self' ; object-src");
    expect(r.rendered).not.toContain("${API_BASE_URL}");
  });

  it.skipIf(!HAS_LOOP_TOOLS)("stops a value with a newline before the render (M1)", () => {
    const r = entrypoint({ API_BASE_URL: `${API}\n`, API_UPSTREAM_URL: UPSTREAM });
    expect(r.rc).not.toBe(0);
    expect(r.err).toContain("holds a control character");
    expect(r.rendered).toBeUndefined();
    expect(configJs()).toBeUndefined();
  });

  it.skipIf(!HAS_LOOP_TOOLS)("stops the start on a refusal, before the render", () => {
    const r = entrypoint({ API_BASE_URL: `${API}/api`, API_UPSTREAM_URL: UPSTREAM });
    expect(r.rc).not.toBe(0);
    expect(r.err).toContain("has a path, query or fragment");
    expect(r.out).not.toContain("entrypoint-done");
    expect(r.rendered).toBeUndefined();
    expect(configJs()).toBeUndefined();
  });
});

describe("the image, the template and the page are wired to it", () => {
  const read = (f: string) => fs.readFileSync(path.join(REPO, f), "utf8");
  /** A file's lines without # comments (Dockerfile, nginx), blanks collapsed. */
  const code = (f: string) =>
    read(f)
      .split("\n")
      .map((l) => l.replace(/#.*$/, "").trim().replace(/\s+/g, " "))
      .filter((l) => l !== "");

  it.each(["Dockerfile.runtime", "Dockerfile"])(
    "%s copies the script executable, sorted name intact, and defaults API_BASE_URL empty",
    (name) => {
      const lines = code(name);
      expect(lines).toContain(
        "COPY --chmod=0755 docker/20-cumba-api-base.envsh /docker-entrypoint.d/20-cumba-api-base.envsh",
      );
      expect(lines).toContain('API_BASE_URL="" \\');
    },
  );

  it("names no substituted variable in a comment (envsubst renders comments too)", () => {
    const comments = read("docker/nginx.conf")
      .split("\n")
      .filter((l) => l.trimStart().startsWith("#") && l.includes("${"));
    expect(comments).toEqual([]);
  });

  it("allows API_BASE_URL in the SPA's connect-src, and nowhere else", () => {
    const lines = code("docker/nginx.conf");
    const uses = lines.filter((l) => l.includes("${API_BASE_URL}"));
    expect(uses.length).toBe(1);
    expect(uses[0]).toMatch(/^add_header Content-Security-Policy "default-src 'self';/);
    expect(uses[0]).toContain("connect-src 'self' ${API_BASE_URL}; object-src 'none';");
  });

  it("loads config.js before the bundle", () => {
    const page = read("index.html");
    const config = page.indexOf('<script src="%BASE_URL%config.js" vite-ignore></script>');
    expect(config).toBeGreaterThan(0);
    expect(config).toBeLessThan(page.indexOf('<script type="module" src="/src/main.tsx">'));
  });
});

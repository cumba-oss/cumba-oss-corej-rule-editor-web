// docker/20-cumba-upstream.sh driven through sh (PLAN-oss-deploy-compose §2.3): it refuses to start
// the container on an API upstream that nginx would proxy wrongly or not at all, and the image and
// the nginx template are wired to it. Shared byte-identical by the four web repos (the brand kit,
// check_web_brand_identity.py), so nothing here names one repo's default upstream.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const REPO = path.resolve(__dirname, "..");
const SCRIPT = path.join(REPO, "docker/20-cumba-upstream.sh");
const WINDOWS = process.platform === "win32";
/** `sh` on the PATH: the script is driven through it (never on Windows). */
const HAS_SH = !WINDOWS && spawnSync("sh", ["-c", "exit 0"]).status === 0;
let dir: string;
let ca: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "upstream-entrypoint-"));
  ca = path.join(dir, "private-ca.crt");
  fs.writeFileSync(ca, "-----BEGIN CERTIFICATE-----\n");
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function run(env: Record<string, string | undefined>) {
  const full: Record<string, string> = { PATH: process.env.PATH ?? "" };
  for (const [k, v] of Object.entries(env)) if (v !== undefined) full[k] = v;
  const result = spawnSync("sh", [SCRIPT], { env: full, encoding: "utf8" });
  return { rc: result.status, out: result.stdout, err: result.stderr };
}

/** The image's environment with `aUrl`: the CA file is the temporary one unless overridden. */
function upstream(aUrl: string | undefined, aCa?: string) {
  return run({ API_UPSTREAM_URL: aUrl, API_UPSTREAM_CA_FILE: aCa ?? ca });
}

describe("docker/20-cumba-upstream.sh", () => {
  it("is committed executable (the entrypoint ignores a non-executable script)", () => {
    if (!WINDOWS) expect(fs.statSync(SCRIPT).mode & 0o111).toBe(0o111);
    // An EMPTY listing fails: a guard that matches nothing went vacuous.
    const tracked = spawnSync("git", ["ls-files", "-s", "docker/20-cumba-upstream.sh"], {
      cwd: REPO,
      encoding: "utf8",
    });
    expect(tracked.status).toBe(0);
    expect(tracked.stdout.trim()).not.toBe("");
    expect(tracked.stdout.startsWith("100755 ")).toBe(true);
  });

  it.skipIf(!HAS_SH)("accepts scheme://host[:port], for http and https", () => {
    for (const ok of [
      "http://rest:8080",
      "http://rule_editor-rest.internal:8081",
      "http://127.0.0.1:8081",
      "http://[::1]:8081",
      "http://[2001:db8::1]",
      "https://api.example.com",
      "https://api.example.com:8443",
    ]) {
      const r = upstream(ok);
      expect(r, ok).toMatchObject({ rc: 0, err: "" });
      expect(r.out, ok).toContain(`cumba upstream: proxying /api to ${ok}`);
    }
    expect(upstream("https://api.example.com").out).toContain(`verified against ${ca}`);
  });

  it.skipIf(!HAS_SH)("refuses a leftover API_UPSTREAM, naming API_UPSTREAM_URL", () => {
    for (const old of ["rest:8080", ""]) {
      const r = run({
        API_UPSTREAM: old,
        API_UPSTREAM_URL: "http://rest:8080",
        API_UPSTREAM_CA_FILE: ca,
      });
      expect(r.rc, old).toBe(1);
      expect(r.err).toContain("renamed to API_UPSTREAM_URL");
    }
  });

  it.skipIf(!HAS_SH)("refuses an empty or unset URL and any scheme but http / https", () => {
    for (const empty of ["", undefined]) {
      const r = upstream(empty);
      expect(r.rc).toBe(1);
      expect(r.err).toContain("API_UPSTREAM_URL is empty");
    }
    for (const bad of ["rest:8080", "ftp://rest", "HTTP://rest", "//rest", "ws://rest:8080"]) {
      const r = upstream(bad);
      expect(r.rc, bad).toBe(1);
      expect(r.err, bad).toContain("must start with http:// or https://");
    }
  });

  it.skipIf(!HAS_SH)("refuses any path, query or fragment, a bare trailing / included", () => {
    // a URI part in proxy_pass replaces the matched location prefix: /api/x would arrive as /x
    for (const bad of [
      "http://rest:8080/",
      "http://rest/api",
      "https://api.example.com/x/",
      "http://rest?x=1",
      "http://rest#f",
    ]) {
      const r = upstream(bad);
      expect(r.rc, bad).toBe(1);
      expect(r.err, bad).toContain("has a path, query or fragment");
    }
    const user = upstream("http://user@rest:8080");
    expect(user.rc).toBe(1);
    expect(user.err).toContain("user information");
  });

  it.skipIf(!HAS_SH)("refuses a missing or malformed host and a port out of range", () => {
    for (const bad of [
      "http://",
      "http://:8080",
      "http://rest:",
      "http://rest:http",
      "http://rest:8080:1",
      "http://::1",
      "http://rest name",
      "http://rest;include x",
      "http://-rest",
      "http://rest.",
    ]) {
      const r = upstream(bad);
      expect(r.rc, bad).toBe(1);
      expect(r.err, bad).toContain("has no valid host[:port]");
    }
    for (const port of ["0", "65536", "99999"]) {
      const r = upstream(`http://rest:${port}`);
      expect(r.rc, port).toBe(1);
      expect(r.err, port).toContain(`port ${port}, outside 1-65535`);
    }
    expect(upstream("http://rest:65535").rc).toBe(0);
    expect(upstream("http://rest:1").rc).toBe(0);
  });

  it.skipIf(!HAS_SH)("refuses an empty, blank or relative CA file whatever the scheme", () => {
    // empty would render "proxy_ssl_trusted_certificate ;" and nginx would not start
    for (const url of ["http://rest:8080", "https://api.example.com"]) {
      for (const bad of ["", "  ", "certs/ca.crt", "/a b.crt", "/a;b", "/a{b}"]) {
        const r = upstream(url, bad);
        expect(r.rc, `${url} ${JSON.stringify(bad)}`).toBe(1);
        expect(r.err).toContain("must be an absolute file path");
      }
    }
  });

  it.skipIf(!HAS_SH)("refuses a line break in either value (it would inject configuration)", () => {
    // the other checks match line by line: a valid first line must not carry a second one
    for (const bad of [
      "http://rest:8080\n;include /etc/passwd",
      "http://rest\r",
      "\nhttp://rest",
    ]) {
      const r = upstream(bad);
      expect(r.rc, JSON.stringify(bad)).toBe(1);
      expect(r.err).toContain("API_UPSTREAM_URL contains a line break");
    }
    for (const bad of [`${ca}\n;include /etc/passwd`, `${ca}\r`]) {
      for (const url of ["http://rest:8080", "https://api.example.com"]) {
        const r = upstream(url, bad);
        expect(r.rc, JSON.stringify(bad)).toBe(1);
        expect(r.err).toContain("API_UPSTREAM_CA_FILE contains a line break");
      }
    }
  });

  it.skipIf(!HAS_SH)("checks that the CA file exists for https only", () => {
    const missing = path.join(dir, "missing.crt");
    const r = upstream("https://api.example.com", missing);
    expect(r.rc).toBe(1);
    expect(r.err).toContain("is not a readable file");
    expect(upstream("https://api.example.com", dir).rc).toBe(1);
    // inert for http: nginx loads the bundle only for an https upstream
    expect(upstream("http://rest:8080", missing).rc).toBe(0);
  });
});

describe("the image and the nginx template are wired to it", () => {
  const dockerfiles = ["Dockerfile.runtime", "Dockerfile"].filter((f) =>
    fs.existsSync(path.join(REPO, f)),
  );
  const template = fs.readFileSync(path.join(REPO, "docker/nginx.conf"), "utf8");
  /** The configuration's lines, comments dropped and blanks collapsed. */
  const config = template
    .split("\n")
    .map((l) => l.replace(/#.*$/, "").trim().replace(/\s+/g, " "))
    .filter((l) => l !== "");

  it("finds the runtime Dockerfile (a guard that reads nothing went vacuous)", () => {
    expect(dockerfiles).toContain("Dockerfile.runtime");
  });

  it.each(dockerfiles)(
    "%s copies the check executable and renders both variables, never API_UPSTREAM",
    (name) => {
      const text = fs.readFileSync(path.join(REPO, name), "utf8");
      const code = text
        .split("\n")
        .filter((l) => !l.trimStart().startsWith("#"))
        .join("\n");
      expect(code).toContain(
        "COPY --chmod=0755 docker/20-cumba-upstream.sh /docker-entrypoint.d/20-cumba-upstream.sh",
      );
      expect(code).toContain("API_UPSTREAM_CA_FILE=/etc/ssl/certs/ca-certificates.crt");
      const filter = /NGINX_ENVSUBST_FILTER="([^"]*)"/.exec(code)?.[1] ?? "";
      expect(filter.split("|").sort()).toEqual([
        "API_UPSTREAM_CA_FILE",
        "API_UPSTREAM_URL",
        "BRAND",
      ]);
      expect(code).not.toMatch(/\bAPI_UPSTREAM\b(?!_)/);
      // the image's default upstream passes the check
      const def = /ARG API_UPSTREAM_URL=(\S+)/.exec(code)?.[1];
      expect(def).toMatch(/^http:\/\//);
      if (HAS_SH) {
        expect(
          run({
            API_UPSTREAM_URL: def,
            API_UPSTREAM_CA_FILE: "/etc/ssl/certs/ca-certificates.crt",
          }).rc,
        ).toBe(0);
      }
    },
  );

  it("proxies every location to ${API_UPSTREAM_URL} with the upstream's Host", () => {
    const passes = config.filter((l) => l.startsWith("proxy_pass "));
    expect(passes.length).toBe(4);
    for (const p of passes) expect(p).toBe("proxy_pass ${API_UPSTREAM_URL};");
    expect(template).not.toMatch(/\$\{API_UPSTREAM\}/);
    // §2.3 (RV-O10 R2): the upstream's own host[:port] as Host, the browser's in X-Forwarded-Host
    expect(config.filter((l) => l === "proxy_set_header Host $proxy_host;").length).toBe(4);
    expect(config.filter((l) => l === "proxy_set_header X-Forwarded-Host $fwd_host;").length).toBe(
      4,
    );
    expect(config.filter((l) => /^proxy_set_header Host /.test(l)).length).toBe(4);
  });

  it("maps the browser's scheme and host, an outer proxy's winning", () => {
    const text = config.join("\n");
    expect(text).toContain(
      'map $http_x_forwarded_proto $fwd_proto {\ndefault $http_x_forwarded_proto;\n"" $scheme;\n}',
    );
    // the browser's $http_host WITH its port, never $host (no port)
    expect(text).toContain(
      'map $http_x_forwarded_host $fwd_host {\ndefault $http_x_forwarded_host;\n"" $http_host;\n}',
    );
    expect(
      config.filter((l) => l === "proxy_set_header X-Forwarded-Proto $fwd_proto;").length,
    ).toBe(4);
  });

  it("verifies an https upstream once, at server level", () => {
    for (const line of [
      "proxy_ssl_server_name on;",
      "proxy_ssl_verify on;",
      "proxy_ssl_verify_depth 3;",
      "proxy_ssl_trusted_certificate ${API_UPSTREAM_CA_FILE};",
    ]) {
      expect(config.filter((l) => l === line).length, line).toBe(1);
    }
  });
});

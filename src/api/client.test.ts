import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { http, HttpResponse } from "msw";
import { server } from "../test/server";
import { fake } from "../test/handlers";
import {
  anonymousView,
  api,
  call,
  onUnauthorized,
  resetCsrf,
  setAnonymousView,
  toProblem,
  type ProblemError,
} from "./client";
import * as editor from "./editor";

describe("toProblem", () => {
  it("reads status, code, detail and the extra properties of an RFC 9457 body", () => {
    const p = toProblem(
      {
        type: "about:blank",
        title: "Conflict",
        status: 409,
        detail: "moved",
        code: "STALE",
        head: "h2",
      },
      new Response(null, { status: 409 }),
    );
    expect(p).toEqual({ status: 409, code: "STALE", detail: "moved", extra: { head: "h2" } });
  });

  it("falls back to the response for a non-problem body", () => {
    const p = toProblem("<html>", new Response(null, { status: 502, statusText: "Bad Gateway" }));
    expect(p.status).toBe(502);
    expect(p.code).toBe("HTTP_502");
    expect(p.detail).toBe("Bad Gateway");
    const q = toProblem(undefined, new Response(null, { status: 500 }));
    expect(q.detail).toBe("Request failed (500)");
  });
});

describe("call", () => {
  it("returns data on success and a problem on failure", async () => {
    const ok = await call(api.GET("/api/info"));
    expect(ok.data?.service).toBe("corej-rule-editor-rest");
    fake.sessionOpen = false;
    const bad = await call(api.GET("/api/status"));
    expect(bad.problem?.code).toBe("UNAUTHENTICATED");
    expect(bad.problem?.status).toBe(401);
  });

  it("turns a thrown fetch into a NETWORK problem", async () => {
    server.use(http.get("/api/info", () => HttpResponse.error()));
    const r = await call(api.GET("/api/info"));
    expect(r.problem?.code).toBe("NETWORK");
    expect(r.problem?.status).toBe(0);
  });
});

describe("CSRF middleware", () => {
  it("fetches the token once and sends it on every mutating request, not on GETs", async () => {
    await editor.status();
    await editor.commit("m", { branch: "feature/x", head: "aaaa111" });
    await editor.push({ branch: "feature/x", head: "aaaa111" });
    expect(fake.mutations.map((m) => m.csrf)).toEqual(["csrf-1", "csrf-1"]);
  });

  it("re-fetches the token after login rotates the session", async () => {
    const first = await editor.login("alice", "t");
    expect(first.data?.login).toBe("alice");
    // login rotated the server-side token; the next mutation must carry the new one
    await editor.logout();
    const [loginCall, logoutCall] = fake.mutations;
    expect(loginCall.csrf).toBe("csrf-1");
    expect(logoutCall.csrf).toBe(fake.csrfToken);
    expect(logoutCall.csrf).not.toBe("csrf-1");
  });

  it("re-reads the token before a re-login: the cached one died with the ended session", async () => {
    await editor.commit("m", { branch: "feature/x", head: "aaaa111" }); // caches csrf-1
    // the session ended (idle timeout, or the session limit); the server's next session has
    // another token, and the re-login must not post the dead one
    fake.csrfToken = "csrf-after-the-session-ended";
    const again = await editor.login("alice", "t");
    expect(again.problem).toBeUndefined();
    expect(again.data?.login).toBe("alice");
  });

  it("does not cache a failed token fetch", async () => {
    resetCsrf();
    server.use(http.get("/api/session/csrf", () => HttpResponse.error(), { once: true }));
    const failed = await editor.push({ branch: "feature/x", head: "aaaa111" });
    expect(failed.problem?.code).toBe("NETWORK");
    const retried = await editor.push({ branch: "feature/x", head: "aaaa111" });
    expect(retried.data?.push?.status).toBe("OK");
  });

  it("is refused by the server when the token is wrong (403 CSRF)", async () => {
    fake.csrfToken = "rotated-elsewhere"; // the SPA still holds csrf-1 from the fixture
    server.use(
      http.get("/api/session/csrf", () =>
        HttpResponse.json({ headerName: "X-CSRF-TOKEN", parameterName: "_csrf", token: "csrf-1" }),
      ),
    );
    const r = await editor.commit("m", { branch: "feature/x", head: "aaaa111" });
    expect(r.problem?.code).toBe("CSRF");
    expect(r.problem?.status).toBe(403);
  });
});

/** A CSRF endpoint that hands out the given tokens in turn (the last one from then on). */
function csrfTokens(...tokens: string[]) {
  let i = 0;
  server.use(
    http.get("/api/session/csrf", () =>
      HttpResponse.json({
        headerName: "X-CSRF-TOKEN",
        parameterName: "_csrf",
        token: tokens[Math.min(i++, tokens.length - 1)],
      }),
    ),
  );
}

const SDTMIG = [{ family: "CDISC", standard: "SDTMIG", version: "3.4" }];

describe("the CSRF retry (PLAN-feature-rule-editor-anonymous-read-ui.md ANR-C1)", () => {
  it("in the anonymous view a 403 CSRF is retried once with a fresh token, and then succeeds", async () => {
    fake.sessionOpen = false;
    fake.anonymousRead = true;
    setAnonymousView(true);
    expect(anonymousView()).toBe(true);
    expect((await editor.exportPackages(SDTMIG, false)).problem).toBeUndefined(); // caches csrf-1
    // the pre-login session behind the token idled out: the server has another token now
    fake.csrfToken = "csrf-after-idle";
    const again = await editor.exportPackages(SDTMIG, false);
    expect(again.problem).toBeUndefined();
    expect(again.data?.zip).toBeInstanceOf(Blob);
    const exports = fake.mutations.filter((m) => m.path === "/api/packages/export");
    expect(exports.map((m) => m.csrf)).toEqual(["csrf-1", "csrf-1", "csrf-after-idle"]);
    // the retried request is the same request: its body survived the first send
    expect(exports[2].body).toEqual(exports[1].body);
    expect(fake.exports).toHaveLength(2);
  });

  it("concurrent 403 CSRF answers share ONE fresh token fetch (review RV-ANR-CR web R3)", async () => {
    fake.sessionOpen = false;
    fake.anonymousRead = true;
    setAnonymousView(true);
    expect((await editor.exportPackages(SDTMIG, false)).problem).toBeUndefined(); // caches csrf-1
    fake.csrfToken = "csrf-after-idle";
    let reads = 0;
    server.use(
      http.get("/api/session/csrf", () => {
        reads += 1;
        return HttpResponse.json({
          headerName: "X-CSRF-TOKEN",
          parameterName: "_csrf",
          token: fake.csrfToken,
        });
      }),
    );
    const [a, b] = await Promise.all([
      editor.exportPackages(SDTMIG, false),
      editor.exportPackages(SDTMIG, false),
    ]);
    expect(a.problem).toBeUndefined();
    expect(b.problem).toBeUndefined();
    // the second refusal kept the token the first one fetched: one fetch, never one each
    expect(reads).toBe(1);
    const exports = fake.mutations.filter((m) => m.path === "/api/packages/export");
    // (the two retries may reach the server in either order)
    expect(exports.map((m) => m.csrf).sort()).toEqual([
      "csrf-1",
      "csrf-1",
      "csrf-1",
      "csrf-after-idle",
      "csrf-after-idle",
    ]);
    expect(fake.exports).toHaveLength(3);
  });

  it("never retries twice: the second 403 CSRF stands", async () => {
    fake.sessionOpen = false;
    fake.anonymousRead = true;
    setAnonymousView(true);
    fake.csrfToken = "the-server-token";
    csrfTokens("stale-1", "stale-2", "stale-3");
    const r = await editor.exportPackages(SDTMIG, false);
    expect(r.problem).toMatchObject({ status: 403, code: "CSRF" });
    const exports = fake.mutations.filter((m) => m.path === "/api/packages/export");
    expect(exports.map((m) => m.csrf)).toEqual(["stale-1", "stale-2"]);
  });

  it("never retries a 403 FORBIDDEN, nor a request outside a mutation", async () => {
    setAnonymousView(true);
    let posts = 0;
    server.use(
      http.post("/api/packages/export", () => {
        posts += 1;
        return HttpResponse.json(
          { status: 403, code: "FORBIDDEN", detail: "no" },
          { status: 403, headers: { "content-type": "application/problem+json" } },
        );
      }),
    );
    const r = await editor.exportPackages(SDTMIG, false);
    expect(r.problem).toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(posts).toBe(1);
  });

  it("retries the login in a session view too: its token died with the ended session", async () => {
    expect(anonymousView()).toBe(false);
    fake.csrfToken = "csrf-live";
    csrfTokens("csrf-dead", "csrf-live");
    const r = await editor.login("alice", "tok");
    expect(r.problem).toBeUndefined();
    expect(r.data?.login).toBe("alice");
    const logins = fake.mutations.filter((m) => m.path === "/api/session/login");
    expect(logins.map((m) => m.csrf)).toEqual(["csrf-dead", "csrf-live"]);
  });

  it("in a session view a 403 CSRF whose session is gone becomes a 401: never a retry (M2)", async () => {
    const heard: ProblemError[] = [];
    const stop = onUnauthorized((p) => heard.push(p));
    await editor.commit("m", { branch: "feature/x", head: "aaaa111" }); // caches csrf-1
    // the session timed out: no session, so no token — and with anonymous read on, a retry
    // would have answered from the default branch's snapshot
    fake.sessionOpen = false;
    fake.anonymousRead = true;
    fake.csrfToken = "pre-login-token";
    const r = await editor.push({ branch: "feature/x", head: "aaaa111" });
    stop();
    expect(r.problem).toMatchObject({ status: 401, code: "UNAUTHENTICATED" });
    expect(fake.mutations.filter((m) => m.path === "/api/push")).toHaveLength(1);
    expect(heard.map((p) => p.code)).toEqual(["UNAUTHENTICATED"]);
  });

  it("in a session view a 403 CSRF of a live session stays a 403, and the next request reads a fresh token", async () => {
    await editor.commit("m", { branch: "feature/x", head: "aaaa111" }); // caches csrf-1
    fake.csrfToken = "rotated";
    const r = await editor.push({ branch: "feature/x", head: "aaaa111" });
    expect(r.problem).toMatchObject({ status: 403, code: "CSRF" });
    expect(fake.mutations.filter((m) => m.path === "/api/push")).toHaveLength(1);
    const next = await editor.push({ branch: "feature/x", head: "aaaa111" });
    expect(next.problem).toBeUndefined();
    expect(fake.mutations.at(-1)!.csrf).toBe("rotated");
  });
});

describe("the 401 listener (ANR-C2)", () => {
  it("hears every 401 a call answers, before the caller; nothing else; and stops when told", async () => {
    const heard: string[] = [];
    const stop = onUnauthorized((p) => heard.push(`${p.status} ${p.code}`));
    fake.sessionOpen = false;
    await editor.status();
    fake.anonymousRead = true;
    fake.anonymousOff = true;
    await editor.explorer();
    await editor.readFile("rules-src/checks/FDA/FDA-SD1142.yaml");
    fake.anonymousOff = false;
    expect((await editor.explorer()).problem).toBeUndefined();
    expect((await editor.branches()).problem?.code).toBe("UNAUTHENTICATED");
    expect(heard).toEqual([
      "401 UNAUTHENTICATED",
      "401 ANONYMOUS_READ_OFF",
      "401 ANONYMOUS_READ_OFF",
      "401 UNAUTHENTICATED",
    ]);
    stop();
    expect((await editor.branches()).problem?.status).toBe(401);
    expect(heard).toHaveLength(4);
  });

  it("tells the listener which request the 401 answered (review RV-ANR-CR web R1)", async () => {
    const heard: string[] = [];
    const stop = onUnauthorized((p, r) => heard.push(`${r.method} ${r.path} ${p.code}`));
    fake.sessionOpen = false;
    await editor.status();
    fake.loginAnswer = "FORGE_REFUSED";
    await editor.login("alice", "wrong");
    // a 401 that did not pass the client's middleware names no request
    await call(Promise.resolve({ error: { code: "UNAUTHENTICATED" }, response: unauthorized() }));
    stop();
    expect(heard).toEqual([
      "GET /api/status UNAUTHENTICATED",
      "POST /api/session/login FORGE_REFUSED",
      "  UNAUTHENTICATED",
    ]);
  });
});

function unauthorized(): Response {
  return new Response(JSON.stringify({ status: 401, code: "UNAUTHENTICATED" }), {
    status: 401,
    headers: { "content-type": "application/problem+json" },
  });
}

describe("editor api helpers", () => {
  it("writeFile sends the stamp and the blob, and omits a null blob", async () => {
    const created = await editor.writeFile("rules-src/checks/CDISC/CDISC-NEW.yaml", "x", null, {
      branch: "feature/x",
      head: "aaaa111",
    });
    expect(created.data?.blob).toMatch(/^w/);
    const body = fake.mutations[0].body as Record<string, unknown>;
    expect(body).toMatchObject({
      path: "rules-src/checks/CDISC/CDISC-NEW.yaml",
      branch: "feature/x",
    });
    expect("blob" in body).toBe(false);
    const stale = await editor.writeFile("rules-src/checks/CDISC/CDISC-NEW.yaml", "y", "wrong", {
      branch: "feature/x",
      head: "aaaa111",
    });
    expect(stale.problem?.code).toBe("STALE");
  });

  it("covers the remaining endpoints against the fake", async () => {
    expect((await editor.session()).data?.mode).toBe("EDIT");
    expect((await editor.branches()).data?.branches?.length).toBe(3);
    expect((await editor.listDirectory("rules-src/checks/CDISC")).data?.entries?.length).toBe(1);
    expect((await editor.readFile("rules-src/checks/FDA/FDA-SD1142.yaml")).data?.blob).toBe(
      "b1142",
    );
    expect((await editor.explorer()).data?.families?.map((f) => f.name)).toEqual(["CDISC", "FDA"]);
    expect((await editor.search("CG0270")).data?.hits?.[0]?.id).toBe("CDISC-CG0270");
    const stamp = { branch: "feature/x", head: "aaaa111" };
    expect((await editor.updateFromDefault(stamp)).data?.merge?.status).toBe("ALREADY_UP_TO_DATE");
    expect((await editor.updateFromRemote(stamp)).data?.merge?.status).toBe("MERGED");
    expect((await editor.deleteBranch("feature/x")).data?.branches?.length).toBe(2);
    const created = await editor.createBranch("feature/new", {
      branch: "feature/x",
      head: "merged44",
    });
    expect(created.data?.current).toBe("feature/new");
    expect(
      (await editor.switchBranch("main", { branch: "feature/new", head: "0000main" })).data
        ?.current,
    ).toBe("main");
  });
});

describe("the API origin from config.js (PLAN-rule-editor-split-origin.md)", () => {
  const API = "https://editor-api.example.com";

  /**
   * A fresh client module under `apiBaseUrl` (the client is cached at module level), msw handlers
   * on both origins, and each request as the client hands it to fetch: its URL, credentials mode
   * and CSRF header. (Read at fetch, not in the handler: msw's copy of the request drops the
   * credentials mode.)
   */
  async function clientWith(apiBaseUrl: unknown) {
    window.__CUMBA_EDITOR_CONFIG__ = { apiBaseUrl } as CumbaEditorConfig;
    const seen: { url: string; credentials: RequestCredentials; csrf: string | null }[] = [];
    vi.restoreAllMocks(); // one spy at a time: a second would wrap the first
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      seen.push({
        url: request.url,
        credentials: request.credentials,
        csrf: request.headers.get("X-CSRF-TOKEN"),
      });
      return fetch(input, init);
    });
    for (const origin of [API, "http://localhost"]) {
      server.use(
        http.get(`${origin}/api/info`, () =>
          HttpResponse.json({ service: "corej-rule-editor-rest", version: "t" }),
        ),
        http.get(`${origin}/api/session/csrf`, ({ request }) =>
          HttpResponse.json({
            headerName: "X-CSRF-TOKEN",
            parameterName: "_csrf",
            token: `token-of-${new URL(request.url).host}`,
          }),
        ),
        http.post(`${origin}/api/session/logout`, () => new HttpResponse(null, { status: 204 })),
      );
    }
    vi.resetModules();
    const fresh = await import("./client");
    return { fresh, seen, warn };
  }

  afterEach(() => {
    delete window.__CUMBA_EDITOR_CONFIG__;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("sends every request to the configured origin, with credentials", async () => {
    const { fresh, seen } = await clientWith(API);
    expect((await fresh.call(fresh.api.GET("/api/info"))).data?.service).toBe(
      "corej-rule-editor-rest",
    );
    expect((await fresh.call(fresh.api.POST("/api/session/logout"))).problem).toBeUndefined();
    // the CSRF token is read from the API origin too, with the session cookie, and attached
    expect(seen).toEqual([
      { url: `${API}/api/info`, credentials: "include", csrf: null },
      { url: `${API}/api/session/csrf`, credentials: "include", csrf: null },
      {
        url: `${API}/api/session/logout`,
        credentials: "include",
        csrf: "token-of-editor-api.example.com",
      },
    ]);
  });

  it("takes only the origin of a configured URL", async () => {
    const { fresh, seen } = await clientWith(`${API}/`);
    await fresh.call(fresh.api.GET("/api/info"));
    expect(seen.map((s) => s.url)).toEqual([`${API}/api/info`]);
  });

  it("stays on the page's origin, credentials untouched, when the config names none", async () => {
    for (const none of [undefined, "", "not a url", "ftp://editor-api.example.com", 42]) {
      const { fresh, seen } = await clientWith(none);
      await fresh.call(fresh.api.GET("/api/info"));
      await fresh.call(fresh.api.POST("/api/session/logout"));
      expect(seen, String(none)).toEqual([
        { url: "http://localhost/api/info", credentials: "same-origin", csrf: null },
        { url: "http://localhost/api/session/csrf", credentials: "same-origin", csrf: null },
        {
          url: "http://localhost/api/session/logout",
          credentials: "same-origin",
          csrf: "token-of-localhost",
        },
      ]);
    }
  });

  it("warns once per client on a set value it cannot use, never on an empty one", async () => {
    for (const bad of ["not a url", "https://1.2.3.4.5", "ftp://editor-api.example.com", 42]) {
      const { fresh, warn } = await clientWith(bad);
      await fresh.call(fresh.api.GET("/api/info"));
      await fresh.call(fresh.api.GET("/api/info"));
      expect(warn, String(bad)).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain(`apiBaseUrl ${JSON.stringify(bad)}`);
    }
    for (const none of [undefined, ""]) {
      const { fresh, warn } = await clientWith(none);
      await fresh.call(fresh.api.GET("/api/info"));
      expect(warn, String(none)).not.toHaveBeenCalled();
    }
  });

  it("sends no credentials when the configured origin is the page's own", async () => {
    const { fresh, seen } = await clientWith("http://localhost/");
    await fresh.call(fresh.api.GET("/api/info"));
    expect(seen).toEqual([
      { url: "http://localhost/api/info", credentials: "same-origin", csrf: null },
    ]);
  });
});

describe("public/config.js", () => {
  it("ships the same-origin default, the global the client reads", () => {
    const source = readFileSync(resolve(__dirname, "../../public/config.js"), "utf8");
    const win: { __CUMBA_EDITOR_CONFIG__?: CumbaEditorConfig } = {};
    new Function("window", source)(win);
    expect(win.__CUMBA_EDITOR_CONFIG__).toEqual({ apiBaseUrl: "" });
  });
});

import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../test/server";
import { fake } from "../test/handlers";
import { sessionEviction } from "./client";
import * as editor from "./editor";

// PLAN-feature-rule-editor-packaging P4: the three packages endpoints and the template prefill.

describe("dispositionFileName / parseExportReport", () => {
  it("reads the file name of a Content-Disposition, else rules.zip", () => {
    expect(editor.dispositionFileName('attachment; filename="rules-main-abc1234.zip"')).toBe(
      "rules-main-abc1234.zip",
    );
    expect(editor.dispositionFileName("attachment; filename*=UTF-8''rules%20x.zip")).toBe(
      "rules x.zip",
    );
    expect(editor.dispositionFileName("attachment; filename=%E0%A4%A.zip")).toBe("%E0%A4%A.zip");
    expect(editor.dispositionFileName("attachment")).toBe("rules.zip");
    expect(editor.dispositionFileName(null)).toBe("rules.zip");
  });

  it("parses the X-Export-Report header, and never throws on a bad one", () => {
    expect(
      editor.parseExportReport(
        '{"packages":2,"rules":14,"excluded":["rules-draft-x-1.json"],"excludedCount":51,"parked":["A"],"parkedCount":60,"loadErrors":[],"loadErrorCount":0}',
      ),
    ).toEqual({
      packages: 2,
      rules: 14,
      excluded: ["rules-draft-x-1.json"],
      excludedCount: 51,
      parked: ["A"],
      parkedCount: 60,
      loadErrors: [],
      loadErrorCount: 0,
    });
    // missing fields: empty lists, counts from the lists
    expect(editor.parseExportReport('{"parked":["A","B"],"excluded":["x.json"]}')).toMatchObject({
      packages: 0,
      excludedCount: 1,
      parkedCount: 2,
      loadErrorCount: 0,
    });
    expect(editor.parseExportReport("not json")).toBeNull();
    expect(editor.parseExportReport("null")).toBeNull();
    expect(editor.parseExportReport(null)).toBeNull();
  });
});

describe("packages endpoints", () => {
  it("lists the packages", async () => {
    const r = await editor.packages();
    expect(r.data?.families).toEqual(["CDISC", "DRAFT", "FDA"]);
    expect(r.data?.packages?.map((p) => p.file)).toContain("rules-cdisc-sdtmig-3-4.json");
    expect(r.data?.standardsBlob).toBe("ps1");
  });

  it("writes a standards entry with the stamp and the blob, CSRF included", async () => {
    const r = await editor.writeStandards(
      {
        standard: "SENDIG",
        primary: ["sendig/{version}"],
        companionByVersion: {},
        create: { family: "CDISC", version: "3.1.1" },
      },
      "ps1",
      { branch: fake.branch, head: fake.head },
    );
    expect(r.data?.changed).toBe(true);
    expect(r.data?.affected?.[0]?.file).toBe("rules-cdisc-sendig-3-1-1.json");
    const put = fake.mutations.find((m) => m.method === "PUT")!;
    expect(put.csrf).toBe(fake.csrfToken);
    expect(put.body).toEqual({
      standard: "SENDIG",
      primary: ["sendig/{version}"],
      companionByVersion: {},
      create: { family: "CDISC", version: "3.1.1" },
      blob: "ps1",
      branch: "feature/x",
      head: "aaaa111",
    });
    // a branch without the file sends no blob
    fake.standardsBlob = null;
    const none = await editor.writeStandards(
      { standard: "X", primary: ["x/{version}"], companionByVersion: {} },
      null,
      { branch: fake.branch, head: fake.head },
    );
    expect(none.problem).toBeUndefined();
    expect(fake.mutations.at(-1)!.body).not.toHaveProperty("blob");
  });

  it("exports: the zip as a blob, its name and its report from the headers", async () => {
    const r = await editor.exportPackages(
      [
        { family: "CDISC", standard: "SDTMIG", version: "3.4" },
        { family: "DRAFT", standard: "SDTMIG", version: "3.4" },
      ],
      false,
    );
    expect(r.problem).toBeUndefined();
    expect(r.data!.zip).toBeInstanceOf(Blob);
    expect(new Uint8Array(await r.data!.zip.arrayBuffer())).toEqual(
      new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
    );
    expect(r.data!.fileName).toBe("rules-feature-x-aaaa111.zip");
    expect(r.data!.report).toEqual({
      packages: 1,
      rules: 12,
      excluded: ["rules-draft-sdtmig-3-4.json"],
      excludedCount: 1,
      parked: [],
      parkedCount: 0,
      loadErrors: [],
      loadErrorCount: 0,
    });
    expect(fake.exports).toEqual([
      {
        packages: [
          { family: "CDISC", standard: "SDTMIG", version: "3.4" },
          { family: "DRAFT", standard: "SDTMIG", version: "3.4" },
        ],
        includeDraft: false,
      },
    ]);
    expect(fake.mutations.at(-1)!.csrf).toBe(fake.csrfToken);
  });

  it("an export without its headers still answers the zip", async () => {
    server.use(
      http.post(
        "/api/packages/export",
        () =>
          new HttpResponse(new Uint8Array([1]), { headers: { "content-type": "application/zip" } }),
        { once: true },
      ),
    );
    const r = await editor.exportPackages([], true);
    expect(r.data?.fileName).toBe("rules.zip");
    expect(r.data?.report).toBeNull();
  });

  it("a refused export is a normalised problem with its list; SESSION_EVICTED is still captured", async () => {
    fake.nextPackagesProblem = {
      status: 400,
      code: "PACKAGE_INVALID",
      detail: "the export is refused: 1 problem",
      extra: {
        problems: [{ code: "PARK", ruleId: "R1", file: null, message: "m" }],
        excluded: [],
      },
    };
    const r = await editor.exportPackages(
      [{ family: "CDISC", standard: "S", version: "1" }],
      false,
    );
    expect(r.problem).toMatchObject({ status: 400, code: "PACKAGE_INVALID" });
    expect(r.problem!.extra.problems).toEqual([
      { code: "PARK", ruleId: "R1", file: null, message: "m" },
    ]);
    fake.nextPackagesProblem = { status: 401, code: "SESSION_EVICTED", extra: { mode: "EDIT" } };
    const evicted = await editor.exportPackages([], false);
    expect(evicted.problem?.code).toBe("SESSION_EVICTED");
    expect(sessionEviction()?.code).toBe("SESSION_EVICTED");
  });

  it("asks the template with the package prefill, and without it as before", async () => {
    const plain = await editor.ruleTemplate("CDISC-CG9001", []);
    expect(plain.data?.checkText).not.toContain("Standards:");
    const r = await editor.ruleTemplate("CDISC-CG9002", ["X"], {
      standard: "SDTMIG",
      version: "3.4",
    });
    expect(r.data?.checkText).toContain('  - Name: "SDTMIG"\n    Version: "3.4"\n');
    expect(fake.templateRequests).toEqual([
      { id: "CDISC-CG9001", openIds: [] },
      { id: "CDISC-CG9002", openIds: ["X"], standard: "SDTMIG", version: "3.4" },
    ]);
  });
});

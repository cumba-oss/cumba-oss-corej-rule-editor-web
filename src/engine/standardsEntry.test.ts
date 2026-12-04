import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import { addStandardsEntry, dashVersion, tigLegOf } from "./standardsEntry";

const RULE = [
  "Core:",
  '  Id: "CDISC-CG0270"',
  "Standards:",
  '- Organization: "CDISC"',
  "  Standards:",
  '  - Name: "SDTMIG"',
  '    Version: "3.3"',
  "    References:",
  '    - Origin: "SDTM and SDTMIG Conformance Rules"',
  "  # the IGs this rule checks",
  "Scope:",
  "  Classes:",
  "    Include:",
  '    - "ALL"',
  "",
].join("\n");

describe("tigLegOf / dashVersion", () => {
  it("knows the TIG legs and nothing else", () => {
    expect(tigLegOf("TIG-SDTM")).toBe("SDTM");
    expect(tigLegOf("tig-adam")).toBe("ADAM");
    expect(tigLegOf("TIG-XYZ")).toBeNull();
    expect(tigLegOf("SDTMIG")).toBeNull();
  });

  it("writes the dash form the standards file keys", () => {
    expect(dashVersion("3.1.2")).toBe("3-1-2");
    expect(dashVersion("1-0")).toBe("1-0");
    expect(dashVersion("MD 1.1")).toBe("md-1-1");
  });
});

describe("addStandardsEntry", () => {
  it("appends the entry to the first organisation's list, in its indentation, nothing else changed", () => {
    const out = addStandardsEntry(RULE, "SDTMIG", "3.4");
    expect(out.kind).toBe("added");
    if (out.kind !== "added") return;
    const expected = RULE.replace(
      '    - Origin: "SDTM and SDTMIG Conformance Rules"\n',
      '    - Origin: "SDTM and SDTMIG Conformance Rules"\n  - Name: "SDTMIG"\n    Version: "3.4"\n',
    );
    expect(out.text).toBe(expected);
    // and the result names the package: a second add finds it
    expect(addStandardsEntry(out.text, "SDTMIG", "3.4")).toEqual({ kind: "present" });
  });

  it("writes a TIG leg package as Name TIG with the leg in Substandard", () => {
    const out = addStandardsEntry(RULE, "TIG-SEND", "1.0");
    expect(out.kind).toBe("added");
    if (out.kind !== "added") return;
    expect(out.text).toContain('  - Name: "TIG"\n    Version: "1.0"\n    Substandard: "SEND"\n');
    expect(addStandardsEntry(out.text, "TIG-SEND", "1.0")).toEqual({ kind: "present" });
    // another leg of the same TIG version is another package
    expect(addStandardsEntry(out.text, "TIG-SDTM", "1.0").kind).toBe("added");
  });

  it("finds an entry already there, an unquoted version included, in any organisation", () => {
    const text = RULE.replace('    Version: "3.3"', "    Version: 3.3");
    expect(addStandardsEntry(text, "SDTMIG", "3.3")).toEqual({ kind: "present" });
    const second = `${RULE}`.replace(
      "Scope:",
      '- Organization: "FDA"\n  Standards:\n  - Name: "SENDIG"\n    Version: "3.1.1"\nScope:',
    );
    expect(addStandardsEntry(second, "SENDIG", "3.1.1")).toEqual({ kind: "present" });
    // a name in another case is another standard for the packaging
    expect(addStandardsEntry(RULE, "sdtmig", "3.3").kind).toBe("added");
  });

  it("appends at the end of a file that ends inside the list, without a final line break", () => {
    const text =
      'Standards:\n- Organization: "COREJ"\n  Standards:\n  - Name: "SDTMIG"\n    Version: "3.4"';
    const out = addStandardsEntry(text, "SDTMIG", "3.3");
    expect(out).toEqual({
      kind: "added",
      text: `${text}\n  - Name: "SDTMIG"\n    Version: "3.3"\n`,
    });
  });

  it("writes the entry's keys in the column of the list's own items, a wide dash included", () => {
    const text =
      'Standards:\n- Organization: "CDISC"\n  Standards:\n  -   Name: "SDTMIG"\n      Version: "3.3"\nScope: {}\n';
    const out = addStandardsEntry(text, "SDTMIG", "3.4");
    expect(out).toEqual({
      kind: "added",
      text: text.replace("Scope:", '  -   Name: "SDTMIG"\n      Version: "3.4"\nScope:'),
    });
    if (out.kind !== "added") return;
    expect(parseDocument(out.text).errors).toHaveLength(0);
    expect(addStandardsEntry(out.text, "SDTMIG", "3.4")).toEqual({ kind: "present" });
  });

  it("escapes a quote or a backslash in the name and the version", () => {
    const out = addStandardsEntry(RULE, 'SDTM"IG\\x', '3.4"\\');
    expect(out.kind).toBe("added");
    if (out.kind !== "added") return;
    expect(out.text).toContain('  - Name: "SDTM\\"IG\\\\x"\n    Version: "3.4\\"\\\\"\n');
    expect(parseDocument(out.text).errors).toHaveLength(0);
    expect(addStandardsEntry(out.text, 'SDTM"IG\\x', '3.4"\\')).toEqual({ kind: "present" });
  });

  it("keeps a CRLF buffer's line ending", () => {
    const crlf = RULE.replace(/\n/g, "\r\n");
    const out = addStandardsEntry(crlf, "TIG-SEND", "1.0");
    expect(out.kind).toBe("added");
    if (out.kind !== "added") return;
    expect(out.text).toContain(
      '  - Name: "TIG"\r\n    Version: "1.0"\r\n    Substandard: "SEND"\r\n',
    );
    expect(out.text.replace(/\r\n/g, "")).not.toContain("\n");
    // and at the end of a file without a final line break
    const end =
      'Standards:\r\n- Organization: "COREJ"\r\n  Standards:\r\n  - Name: "SDTMIG"\r\n    Version: "3.4"';
    expect(addStandardsEntry(end, "SDTMIG", "3.3")).toEqual({
      kind: "added",
      text: `${end}\r\n  - Name: "SDTMIG"\r\n    Version: "3.3"\r\n`,
    });
  });

  it("refuses what it cannot append to, saying why", () => {
    expect(addStandardsEntry("Core: [", "SDTMIG", "3.4")).toMatchObject({
      kind: "unsupported",
      reason: "its YAML does not parse",
    });
    expect(addStandardsEntry("Core:\n  Id: x\n", "SDTMIG", "3.4")).toMatchObject({
      kind: "unsupported",
      reason: "it has no Standards list",
    });
    expect(
      addStandardsEntry(
        'Standards:\n- Organization: "CDISC"\n  Standards: [{Name: SDTMIG, Version: "3.3"}]\n',
        "SDTMIG",
        "3.4",
      ),
    ).toMatchObject({ kind: "unsupported" });
    expect(
      addStandardsEntry('Standards:\n- Organization: "CDISC"\n', "SDTMIG", "3.4"),
    ).toMatchObject({ kind: "unsupported" });
  });
});

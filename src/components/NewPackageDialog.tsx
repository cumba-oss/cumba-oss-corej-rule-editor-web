import { useState } from "react";
import {
  Alert,
  Anchor,
  Autocomplete,
  Button,
  Group,
  List,
  Modal,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
} from "@mantine/core";
import type { ProblemError } from "../api/client";
import * as editor from "../api/editor";
import type {
  PackageInfoT,
  PackageProblemT,
  PackageRefT,
  PackagesT,
  StandardsWrittenT,
} from "../api/types";
import { dashVersion } from "../engine/standardsEntry";
import { packageProblemsOf, packageProblemText, problemWhere } from "./packageProblems";

interface Props {
  opened: boolean;
  /** The panel's listing: the families, the packages and the standards entries with their blob. */
  listing: PackagesT | null;
  onClose: () => void;
  /** The listing is stale (`409 STALE`): the panel reads it again. */
  onReload: () => void;
  onWritten: (written: StandardsWrittenT) => void;
  /** The wizard's last step: a new rule in the package, from the prefilled template. */
  onNewRule: (pkg: PackageRefT) => void;
  /** The wizard's last step: existing rules of the family, each gaining the package's entry. */
  onAddRules: (pkg: PackageRefT) => void;
  onAuthLost: (problem: ProblemError, retry: () => void) => boolean;
}

/** A standard name the packaging and the template prefill accept (the server's pattern). */
const STANDARD = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$/;
/** A package version the wizard creates: letters and digits, `.` or `-` between them. */
const VERSION = /^[A-Za-z0-9]+([.-][A-Za-z0-9]+)*$/;
/** A library product token in the slash form (`sdtmig/{version}`, `tig/1-0/sdtm`). */
const PRODUCT = /^[A-Za-z0-9{][A-Za-z0-9{}._-]*(\/[A-Za-z0-9{}._-]+)+$/;

/** A file-name token, as `RulePackageManifest.enc` writes it. */
function enc(token: string): string {
  return token.toLowerCase().replace(/[. ]/g, "-");
}

/** The package file a triple is stored as: `rules-<family>-<standard>-<version>.json`. */
export function packageFileName(family: string, standard: string, version: string): string {
  return `rules-${enc(family)}-${enc(standard)}-${enc(version)}.json`;
}

/** The package as a reference: the triple every packages request names it by. */
export function refOf(p: PackageInfoT): PackageRefT {
  return { family: p.family ?? "", standard: p.standard ?? "", version: p.version ?? "" };
}

/** Product tokens typed as a list: commas or spaces between them. */
export function tokens(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Whether the entry keyed `entry` declares the packages of `pkgStandard`, as the packaging looks
 * an entry up (`PackageStandardsMap.forPackage`, rest `PackageController.declares`): the entry
 * keyed exactly so, else the first whose key equals it ignoring case.
 */
export function declares(entry: string, pkgStandard: string, keys: string[]): boolean {
  if (keys.includes(pkgStandard)) return entry === pkgStandard;
  const first = keys.find((k) => k.toLowerCase() === pkgStandard.toLowerCase());
  return first === entry;
}

/** The library products an entry declares for one package version — the server's expansion. */
export function declaration(
  primary: string[],
  companions: Record<string, string[]>,
  version: string,
): string[] {
  const dashed = dashVersion(version);
  const expand = (t: string) => t.split("{version}").join(dashed).toLowerCase();
  return [
    ...primary.map(expand),
    ...(companions[dashed] ?? []).map((t) => `${expand(t)} (companion)`),
  ];
}

/** The panel's declaration of a package, in the same words as {@link declaration}. */
function declaredNow(p: PackageInfoT): string[] {
  return (p.standards ?? []).map((s) =>
    s.role === "companion" ? `${s.id} (companion)` : (s.id ?? ""),
  );
}

type Failure = { text: string; problems: PackageProblemT[]; exists: boolean };

/**
 * The New package wizard (PLAN-feature-rule-editor-packaging 5.4, PK-Q1 (a)): a package is a
 * `(family, standard, version)` the rules' `Standards` name, so the wizard declares its library
 * standards — the standard's entry of `rules-src/package-standards.json`, through the structured
 * write (PK-Q4) — and then offers the rules: a new one from the template prefilled with the
 * package, or existing ones gaining its entry. The family is one of the existing ones (PK-Q7: a
 * new family is a corpus change by hand). An entry serves every package of its standard, so the
 * packages it affects are listed BEFORE saving (PK-C4).
 */
export function NewPackageDialog(props: Props) {
  // the body mounts only while open, so its state starts afresh on every open without an effect
  return (
    <Modal opened={props.opened} onClose={props.onClose} title="New package" size="xl">
      {props.opened && props.listing && <WizardBody {...props} listing={props.listing} />}
    </Modal>
  );
}

function WizardBody({
  listing,
  onClose,
  onReload,
  onWritten,
  onNewRule,
  onAddRules,
  onAuthLost,
}: Props & { listing: PackagesT }) {
  const [step, setStep] = useState<"form" | "review" | "done">("form");
  const [family, setFamily] = useState<string | null>(null);
  const [standardTyped, setStandardTyped] = useState("");
  const [version, setVersion] = useState("");
  /** The user's text, or null while untouched: the existing entry's value shows instead. */
  const [primaryText, setPrimaryText] = useState<string | null>(null);
  const [companionText, setCompanionText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [written, setWritten] = useState<StandardsWrittenT | null>(null);

  const families = listing.families ?? [];
  const entries = listing.standards ?? {};
  const keys = Object.keys(entries);
  const typed = standardTyped.trim();
  // a standard typed in another case is the existing entry: one standard, one entry, one file name
  const standard =
    keys.find((k) => k === typed) ??
    keys.find((k) => k.toLowerCase() === typed.toLowerCase()) ??
    typed;
  const existing = keys.includes(standard) ? entries[standard] : undefined;
  const v = version.trim();
  const versionOk = VERSION.test(v);
  const dashed = versionOk ? dashVersion(v) : "";
  const primary = tokens(primaryText ?? (existing?.primary ?? []).join(", "));
  const companion = tokens(
    companionText ?? (versionOk ? (existing?.companionByVersion?.[dashed] ?? []) : []).join(", "),
  );
  const companionByVersion: Record<string, string[]> = { ...(existing?.companionByVersion ?? {}) };
  if (versionOk) {
    if (companion.length > 0) companionByVersion[dashed] = companion;
    else delete companionByVersion[dashed];
  }
  const file = family && typed && versionOk ? packageFileName(family, standard, v) : null;
  const taken = file ? (listing.packages ?? []).find((p) => p.file === file) : undefined;
  const created: PackageRefT | null =
    family && typed && versionOk ? { family, standard, version: v } : null;

  const errors = {
    family: family && !families.includes(family) ? "Choose one of the families." : null,
    standard:
      typed && !STANDARD.test(typed)
        ? "Letters, digits, '.', '_', '-' and spaces; at most 64 characters."
        : null,
    version: v && !versionOk ? "Letters and digits, '.' or '-' between them (3.4, 1-0)." : null,
    primary: primary.find((t) => !PRODUCT.test(t))
      ? "Library product tokens in the slash form: sdtmig/{version}, tig/1-0/sdtm."
      : null,
    companion: companion.find((t) => !PRODUCT.test(t))
      ? "Library product tokens in the slash form: sdtmig/3-4."
      : null,
  };
  const ready =
    !!created &&
    !taken &&
    primary.length > 0 &&
    Object.values(errors).every((e) => e === null) &&
    !listing.standardsProblem;

  // the packages the entry reaches: the new one first, then every package of the view whose
  // standard the entry declares (the server answers the same list after the write)
  const keysAfter = keys.includes(standard) ? keys : [...keys, standard];
  const affected = (listing.packages ?? []).filter((p) =>
    declares(standard, p.standard ?? "", keysAfter),
  );

  async function save() {
    if (!created) return;
    setBusy(true);
    setFailure(null);
    const r = await editor.writeStandards(
      {
        standard,
        primary,
        companionByVersion,
        create: { family: created.family ?? "", version: v },
      },
      listing.standardsBlob ?? null,
      { branch: listing.branch ?? "", head: listing.head ?? "" },
    );
    setBusy(false);
    if (!r.problem) {
      setWritten(r.data);
      setStep("done");
      onWritten(r.data);
      return;
    }
    const p = r.problem;
    if (onAuthLost(p, () => void save())) return;
    if (p.code === "STALE") onReload();
    setFailure({
      text: packageProblemText(p),
      problems: p.code === "PACKAGE_INVALID" ? packageProblemsOf(p) : [],
      exists: p.code === "PACKAGE_EXISTS",
    });
  }

  if (step === "done" && written && created) {
    return (
      <Stack gap="sm">
        <Alert color="green" title={`Package ${file} declared`}>
          {written.changed
            ? `Saved ${written.path}: it is uncommitted — commit it with the package's rules.`
            : `${written.path} already held this entry: nothing was written.`}{" "}
          The package appears in the Packages list as soon as a rule names it.
        </Alert>
        <AffectedTable
          rows={(written.affected ?? []).map((p) => ({
            file: p.file ?? "",
            rules: p.ruleCount ?? 0,
            now: declaredNow(p),
          }))}
          after={null}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Done
          </Button>
          <Button variant="light" onClick={() => onAddRules(created)}>
            Add existing rules…
          </Button>
          <Button onClick={() => onNewRule(created)}>New rule in this package</Button>
        </Group>
      </Stack>
    );
  }

  if (step === "review" && created) {
    return (
      <Stack gap="sm">
        <Text size="sm">
          Saving writes the entry of <b>{standard}</b> in rules-src/package-standards.json. The
          entry declares the library standards of <b>every</b> package of {standard}: these{" "}
          {affected.length + 1} packages.
        </Text>
        <AffectedTable
          rows={[
            { file: file ?? "", rules: 0, now: [], isNew: true },
            ...affected.map((p) => ({
              file: p.file ?? "",
              rules: p.ruleCount ?? 0,
              now: declaredNow(p),
              version: p.version ?? "",
            })),
          ]}
          after={(row) => declaration(primary, companionByVersion, row.version ?? v)}
        />
        {failure && <FailureAlert failure={failure} onAddRules={() => onAddRules(created)} />}
        <Group justify="flex-end">
          <Button variant="default" onClick={() => setStep("form")} disabled={busy}>
            Back
          </Button>
          <Button onClick={() => void save()} loading={busy} disabled={busy}>
            Save and create
          </Button>
        </Group>
      </Stack>
    );
  }

  return (
    <Stack gap="sm">
      {listing.standardsProblem && (
        <Alert color="yellow" title="package-standards.json cannot be read">
          {listing.standardsProblem} Fix the file first: the wizard edits it.
        </Alert>
      )}
      <Select
        label="Family"
        description="A package lives in an existing family; a new family is a corpus change by hand."
        data={families}
        value={family}
        onChange={setFamily}
        error={errors.family}
        allowDeselect={false}
      />
      <Autocomplete
        label="Standard"
        description="The Standards Name its rules give (SDTMIG, SENDIG-DART, TIG-SDTM for a TIG leg)."
        data={keys}
        value={standardTyped}
        onChange={setStandardTyped}
        error={errors.standard}
      />
      {typed && !errors.standard && (
        <Text size="xs" c="dimmed">
          {existing
            ? `${standard} has an entry in package-standards.json: it is shown below, and every package of ${standard} shares it.`
            : `${standard} has no entry yet: saving adds one.`}
        </Text>
      )}
      <TextInput
        label="Version"
        value={version}
        onChange={(e) => setVersion(e.currentTarget.value)}
        error={errors.version}
      />
      {taken && (
        <Alert color="yellow" title="This package exists">
          {taken.file} exists already ({taken.ruleCount ?? 0} rules).{" "}
          <Anchor component="button" size="sm" onClick={() => onAddRules(refOf(taken))}>
            Add existing rules to it…
          </Anchor>
        </Alert>
      )}
      <TextInput
        label="Primary library products"
        description="Commas between them; {version} stands for the package version in dash form (3.4 → 3-4)."
        value={primaryText ?? (existing?.primary ?? []).join(", ")}
        onChange={(e) => setPrimaryText(e.currentTarget.value)}
        error={errors.primary}
      />
      <TextInput
        label={`Companion products for version ${versionOk ? v : "…"}`}
        description="Optional: the products a run of this version also binds (ADaMIG → its SDTMIG)."
        value={
          companionText ??
          (versionOk ? (existing?.companionByVersion?.[dashed] ?? []) : []).join(", ")
        }
        onChange={(e) => setCompanionText(e.currentTarget.value)}
        error={errors.companion}
        disabled={!versionOk}
      />
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button
          onClick={() => {
            setFailure(null);
            setStep("review");
          }}
          disabled={!ready}
        >
          Review the affected packages
        </Button>
      </Group>
    </Stack>
  );
}

interface Row {
  file: string;
  rules: number;
  now: string[];
  isNew?: boolean;
  version?: string;
}

function AffectedTable({ rows, after }: { rows: Row[]; after: ((row: Row) => string[]) | null }) {
  return (
    <Table striped withTableBorder fz="xs" aria-label="affected packages">
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Package</Table.Th>
          <Table.Th>Rules</Table.Th>
          <Table.Th>Declares now</Table.Th>
          {after && <Table.Th>After saving</Table.Th>}
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {rows.map((row) => (
          <Table.Tr key={row.file}>
            <Table.Td>
              {row.file}
              {row.isNew ? " (new)" : ""}
            </Table.Td>
            <Table.Td>{row.rules}</Table.Td>
            <Table.Td>{row.now.join(", ") || "—"}</Table.Td>
            {after && <Table.Td>{after(row).join(", ") || "—"}</Table.Td>}
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function FailureAlert({ failure, onAddRules }: { failure: Failure; onAddRules: () => void }) {
  return (
    <Alert color="red" title="Not saved">
      <Stack gap={4}>
        <Text size="sm">{failure.text}</Text>
        {failure.problems.length > 0 && (
          <List size="xs" aria-label="problems">
            {failure.problems.map((p, i) => (
              <List.Item key={i}>
                {problemWhere(p) ? `${problemWhere(p)}: ` : ""}
                {p.message}
              </List.Item>
            ))}
          </List>
        )}
        {failure.exists && (
          <Anchor component="button" size="sm" onClick={onAddRules}>
            Add existing rules to it…
          </Anchor>
        )}
      </Stack>
    </Alert>
  );
}

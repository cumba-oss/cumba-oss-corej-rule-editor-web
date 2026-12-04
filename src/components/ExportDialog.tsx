import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Group,
  List,
  Loader,
  Modal,
  ScrollArea,
  Stack,
  Switch,
  Text,
} from "@mantine/core";
import type { ProblemError } from "../api/client";
import * as editor from "../api/editor";
import type { ExportReportT, PackageInfoT, PackageProblemT } from "../api/types";
import {
  packageProblemsOf,
  packageProblemText,
  problemHint,
  problemWhere,
} from "./packageProblems";

interface Props {
  /** The files selected when the dialog opens; null keeps it closed. */
  selected: string[] | null;
  /** The view's packages to choose from. */
  packages: PackageInfoT[];
  onClose: () => void;
  onAuthLost: (problem: ProblemError, retry: () => void) => boolean;
}

/** What the last export came to. */
type Outcome =
  | { kind: "ok"; fileName: string; url: string; report: ExportReportT | null }
  | {
      kind: "invalid";
      text: string;
      problems: PackageProblemT[];
      excluded: string[];
      parked: string[];
      loadErrors: PackageProblemT[];
    }
  | { kind: "error"; text: string };

/** A list of a `PACKAGE_INVALID`'s detail, read defensively. */
function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String) : [];
}

/**
 * The Export dialog (PLAN-feature-rule-editor-packaging 5.4, PK-Q3, PK-Q5, PK-Q6): choose
 * packages, switch DRAFT on or off, and export them as the release ships them — the zip downloads
 * from here, beside the server's report: on success the `X-Export-Report` summary (packages,
 * rules, the DRAFT packages left out, parked rules, rules with a load error of their own); on a
 * refusal the `PACKAGE_INVALID` problem list, and no zip. Every mode may export, read-only too.
 */
export function ExportDialog(props: Props) {
  return (
    <Modal
      opened={props.selected !== null}
      onClose={props.onClose}
      title="Export packages"
      size="lg"
    >
      {props.selected !== null && <ExportBody {...props} selected={props.selected} />}
    </Modal>
  );
}

function ExportBody({
  selected: initial,
  packages,
  onClose,
  onAuthLost,
}: Props & { selected: string[] }) {
  const [selected, setSelected] = useState<string[]>(initial);
  const [includeDraft, setIncludeDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const url = outcome?.kind === "ok" ? outcome.url : null;
  // the zip's object URL lives as long as its outcome is shown
  useEffect(() => {
    if (!url) return undefined;
    return () => URL.revokeObjectURL(url);
  }, [url]);

  const chosen = packages.filter((p) => selected.includes(p.file ?? ""));
  const draftChosen = chosen.filter((p) => !p.released);

  function toggle(file: string, on: boolean) {
    setSelected((s) => (on ? [...s, file] : s.filter((f) => f !== file)));
  }

  async function exportNow() {
    setBusy(true);
    setOutcome(null);
    const r = await editor.exportPackages(
      chosen.map((p) => ({ family: p.family, standard: p.standard, version: p.version })),
      includeDraft,
    );
    setBusy(false);
    if (!r.problem) {
      setOutcome({
        kind: "ok",
        fileName: r.data.fileName,
        url: URL.createObjectURL(r.data.zip),
        report: r.data.report,
      });
      return;
    }
    const p = r.problem;
    if (onAuthLost(p, () => void exportNow())) return;
    if (p.code === "PACKAGE_INVALID") {
      const parked = p.extra.parked;
      setOutcome({
        kind: "invalid",
        text: packageProblemText(p),
        problems: packageProblemsOf(p),
        excluded: strings(p.extra.excluded),
        parked:
          parked && typeof parked === "object" && !Array.isArray(parked)
            ? Object.keys(parked)
            : strings(parked),
        loadErrors: packageProblemsOf({ ...p, extra: { problems: p.extra.loadErrors } }),
      });
      return;
    }
    setOutcome({ kind: "error", text: packageProblemText(p) });
  }

  return (
    <Stack gap="sm">
      <Group justify="space-between">
        <Text size="sm">
          {chosen.length} of {packages.length} selected
        </Text>
        <Group gap="xs">
          <Button
            size="xs"
            variant="subtle"
            onClick={() => setSelected(packages.map((p) => p.file ?? ""))}
          >
            Select all
          </Button>
          <Button size="xs" variant="subtle" onClick={() => setSelected([])}>
            Clear
          </Button>
        </Group>
      </Group>
      <ScrollArea.Autosize mah={240} type="auto">
        <Stack gap={4}>
          {packages.map((p) => (
            <Checkbox
              key={p.file}
              size="xs"
              label={`${p.file} (${p.ruleCount ?? 0} rules)${p.released ? "" : " · not released"}`}
              checked={selected.includes(p.file ?? "")}
              onChange={(e) => toggle(p.file ?? "", e.currentTarget.checked)}
            />
          ))}
        </Stack>
      </ScrollArea.Autosize>
      <Switch
        label="Include DRAFT packages (not released)"
        description="Off: the release shape, which leaves the not-released families out."
        checked={includeDraft}
        onChange={(e) => setIncludeDraft(e.currentTarget.checked)}
      />
      {!includeDraft && draftChosen.length > 0 && (
        <Text size="xs" c="dimmed">
          {draftChosen.length} selected {draftChosen.length === 1 ? "package is" : "packages are"}{" "}
          not released: the release shape leaves {draftChosen.length === 1 ? "it" : "them"} out.
        </Text>
      )}
      {busy && (
        <Group gap="xs">
          <Loader size="xs" />
          <Text size="sm">Exporting: the server assembles, validates and loads the packages…</Text>
        </Group>
      )}
      {outcome && <OutcomeView outcome={outcome} />}
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>
          Close
        </Button>
        {outcome?.kind === "ok" && (
          <Button component="a" href={outcome.url} download={outcome.fileName} variant="light">
            Download {outcome.fileName}
          </Button>
        )}
        <Button
          onClick={() => void exportNow()}
          disabled={busy || chosen.length === 0}
          loading={busy}
        >
          Export
        </Button>
      </Group>
    </Stack>
  );
}

function Names({ title, names, total }: { title: string; names: string[]; total?: number }) {
  if (names.length === 0) return null;
  const more = (total ?? names.length) - names.length;
  return (
    <Text size="xs">
      {title}: {names.join(", ")}
      {more > 0 ? ` … and ${more} more` : ""}
    </Text>
  );
}

function OutcomeView({ outcome }: { outcome: Outcome }) {
  if (outcome.kind === "error") {
    return (
      <Alert color="red" title="The export did not run">
        {outcome.text}
      </Alert>
    );
  }
  if (outcome.kind === "invalid") {
    return (
      <Alert color="red" title="The export is refused">
        <Stack gap={4}>
          <Text size="sm">{outcome.text}</Text>
          <List size="xs" aria-label="export problems">
            {outcome.problems.map((p, i) => (
              <List.Item key={i}>
                [{p.code}] {problemWhere(p) ? `${problemWhere(p)}: ` : ""}
                {p.message}
                {problemHint(p.code) ? ` ${problemHint(p.code)}` : ""}
              </List.Item>
            ))}
          </List>
          <Names title="Left out (not released)" names={outcome.excluded} />
          <Names title="Parked rules (not executable, in no package)" names={outcome.parked} />
          <Names
            title="Rules with a load error of their own"
            names={outcome.loadErrors.map((p) => p.ruleId ?? p.message)}
          />
        </Stack>
      </Alert>
    );
  }
  const r = outcome.report;
  return (
    <Alert color="green" title="Export ready">
      <Stack gap={4}>
        <Text size="sm">
          {r
            ? `${r.packages} ${r.packages === 1 ? "package" : "packages"}, ${r.rules} ${r.rules === 1 ? "rule" : "rules"} in ${outcome.fileName}.`
            : `${outcome.fileName} (the server sent no report).`}
        </Text>
        {r && (
          <>
            <Names title="Left out (not released)" names={r.excluded} total={r.excludedCount} />
            <Names
              title="Parked rules (not executable, in no package)"
              names={r.parked}
              total={r.parkedCount}
            />
            <Names
              title="Rules with a load error of their own (shipped; they report it when run)"
              names={r.loadErrors}
              total={r.loadErrorCount}
            />
          </>
        )}
      </Stack>
    </Alert>
  );
}

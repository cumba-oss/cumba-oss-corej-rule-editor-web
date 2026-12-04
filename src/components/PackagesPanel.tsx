import { useEffect, useRef, useState } from "react";
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Group,
  Loader,
  Menu,
  ScrollArea,
  Stack,
  Text,
  Tooltip,
} from "@mantine/core";
import type { ProblemError } from "../api/client";
import * as editor from "../api/editor";
import type { PackageInfoT, PackageRefT, PackagesT } from "../api/types";
import { ExportDialog } from "./ExportDialog";
import { NewPackageDialog, refOf } from "./NewPackageDialog";
import { packageProblemText } from "./packageProblems";

interface Props {
  /**
   * Changes whenever the view's content may have changed (the shell passes the Explorer tree,
   * which reloads after every save, branch switch and moved head): the list reloads with it.
   */
  reloadKey: unknown;
  /**
   * Whether the session may write here: edit mode on a branch. Otherwise the New package wizard
   * and the per-package "new rule" / "add rules" are hidden — the server refuses them anyway
   * (`403 READ_ONLY`, `409 TAG_VIEW`). The export stays: every mode may export (PK-Q5).
   */
  canWrite: boolean;
  /** "New rule in this package": the New rule dialog with the package's `Standards` entry. */
  onNewRule: (pkg: PackageRefT) => void;
  /** "Add existing rules": pick rules of the family, each opened with the entry added. */
  onAddRules: (pkg: PackageRefT) => void;
  /** A standards write landed: `rules-src/package-standards.json` is now uncommitted. */
  onWritten: () => void;
  /**
   * A problem that ended the session: the shell re-authenticates (or logs out) and calls `retry`
   * after a login. Answers whether it took the problem.
   */
  onAuthLost: (problem: ProblemError, retry: () => void) => boolean;
}

/** The packages grouped by family, in the server's order (by file name). */
export function byFamily(packages: PackageInfoT[]): [string, PackageInfoT[]][] {
  const groups = new Map<string, PackageInfoT[]>();
  for (const p of packages) {
    const family = p.family ?? "";
    groups.set(family, [...(groups.get(family) ?? []), p]);
  }
  return [...groups.entries()];
}

/**
 * The Packages panel beside the Explorer (PLAN-feature-rule-editor-packaging 5.4): the packages
 * of the branch view — committed and uncommitted — each with its rule count, its declared library
 * standards, and markers for a family that is not released (DRAFT) and for uncommitted changes;
 * the New package wizard and the Export dialog start here.
 */
export function PackagesPanel({
  reloadKey,
  canWrite,
  onNewRule,
  onAddRules,
  onWritten,
  onAuthLost,
}: Props) {
  const [listing, setListing] = useState<PackagesT | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const [wizardOpen, setWizardOpen] = useState(false);
  /** The files the Export dialog opens with selected; null keeps it closed. */
  const [exporting, setExporting] = useState<string[] | null>(null);
  /** The newest request: an answer to an older one is stale and dropped. */
  const seq = useRef(0);
  const authLost = useRef(onAuthLost);
  useEffect(() => {
    authLost.current = onAuthLost;
  }, [onAuthLost]);

  useEffect(() => {
    const mine = ++seq.current;
    // `.then`: the state updates happen in the callback, never synchronously in the effect
    void editor.packages().then((r) => {
      if (mine !== seq.current) return;
      if (r.problem) {
        if (authLost.current(r.problem, () => setReloads((n) => n + 1))) return;
        setProblem(packageProblemText(r.problem));
        return;
      }
      setProblem(null);
      setListing(r.data);
    });
  }, [reloadKey, reloads]);

  const reload = () => setReloads((n) => n + 1);
  const packages = listing?.packages ?? [];

  return (
    <Stack gap="xs" h="100%" style={{ minHeight: 0 }}>
      <Group gap="xs" wrap="nowrap" px="xs" pt="xs">
        {canWrite && (
          <Button size="xs" variant="light" onClick={() => setWizardOpen(true)} disabled={!listing}>
            New package
          </Button>
        )}
        <Button
          size="xs"
          variant="light"
          onClick={() => setExporting([])}
          disabled={packages.length === 0}
        >
          Export…
        </Button>
        <Tooltip label="Reload the packages">
          <ActionIcon variant="subtle" onClick={reload} aria-label="Reload the packages">
            ⟳
          </ActionIcon>
        </Tooltip>
      </Group>
      {problem && (
        <Alert color="red" mx="xs" title="Packages">
          {problem}
        </Alert>
      )}
      {listing?.standardsProblem && (
        <Alert color="yellow" mx="xs" title="package-standards.json">
          {listing.standardsProblem}
        </Alert>
      )}
      <ScrollArea style={{ flex: 1, minHeight: 0 }} type="auto">
        {!listing ? (
          !problem && (
            <Group justify="center" p="md">
              <Loader size="sm" aria-label="Loading the packages" />
            </Group>
          )
        ) : (
          <Stack gap="xs" px="xs" pb="xs">
            {byFamily(packages).map(([family, members]) => (
              <Stack key={family} gap={2}>
                <Text size="sm" fw={600}>
                  {family}{" "}
                  <Text span c="dimmed" size="xs">
                    ({members.length})
                  </Text>
                </Text>
                {members.map((p) => (
                  <PackageRow
                    key={p.file}
                    pkg={p}
                    canWrite={canWrite}
                    onNewRule={() => onNewRule(refOf(p))}
                    onAddRules={() => onAddRules(refOf(p))}
                    onExport={() => setExporting([p.file ?? ""])}
                  />
                ))}
              </Stack>
            ))}
            {packages.length === 0 && (
              <Text size="xs" c="dimmed">
                No package: no rule of this view names a standard yet.
              </Text>
            )}
          </Stack>
        )}
      </ScrollArea>
      <NewPackageDialog
        opened={wizardOpen}
        listing={listing}
        onClose={() => setWizardOpen(false)}
        onReload={reload}
        onWritten={() => {
          reload();
          onWritten();
        }}
        onNewRule={(pkg) => {
          setWizardOpen(false);
          onNewRule(pkg);
        }}
        onAddRules={(pkg) => {
          setWizardOpen(false);
          onAddRules(pkg);
        }}
        onAuthLost={onAuthLost}
      />
      <ExportDialog
        selected={exporting}
        packages={packages}
        onClose={() => setExporting(null)}
        onAuthLost={onAuthLost}
      />
    </Stack>
  );
}

function PackageRow({
  pkg,
  canWrite,
  onNewRule,
  onAddRules,
  onExport,
}: {
  pkg: PackageInfoT;
  canWrite: boolean;
  onNewRule: () => void;
  onAddRules: () => void;
  onExport: () => void;
}) {
  const declared = (pkg.standards ?? [])
    .map((s) => (s.role === "companion" ? `${s.id} (companion)` : (s.id ?? "")))
    .join(", ");
  return (
    <Group gap={6} wrap="nowrap" pl="sm" align="flex-start" aria-label={`package ${pkg.file}`}>
      <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
        <Group gap={6} wrap="wrap">
          <Text size="sm" style={{ fontFamily: "var(--mantine-font-family-monospace)" }}>
            {pkg.standard} {pkg.version}
          </Text>
          <Badge size="xs" variant="light" color="blue">
            {pkg.ruleCount ?? 0} {pkg.ruleCount === 1 ? "rule" : "rules"}
          </Badge>
          {!pkg.released && (
            <Tooltip label="This family is not released: the release shape leaves it out">
              <Badge size="xs" variant="light" color="gray">
                not released
              </Badge>
            </Tooltip>
          )}
          {pkg.uncommitted && (
            <Tooltip label="Its rules or its declaration differ from HEAD">
              <Badge size="xs" variant="light" color="orange">
                uncommitted
              </Badge>
            </Tooltip>
          )}
        </Group>
        <Text size="xs" c="dimmed">
          {declared || "declares no library standard"}
        </Text>
      </Stack>
      <Menu position="bottom-end" withinPortal>
        <Menu.Target>
          <ActionIcon size="xs" variant="subtle" aria-label={`actions for ${pkg.file}`}>
            ⋯
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          {canWrite && <Menu.Item onClick={onNewRule}>New rule in this package</Menu.Item>}
          {canWrite && <Menu.Item onClick={onAddRules}>Add existing rules…</Menu.Item>}
          <Menu.Item onClick={onExport}>Export…</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </Group>
  );
}

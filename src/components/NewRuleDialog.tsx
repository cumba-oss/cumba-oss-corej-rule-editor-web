import { useState } from "react";
import { Alert, Button, Group, Modal, Stack, Text, TextInput } from "@mantine/core";
import * as editor from "../api/editor";
import type { RuleTemplateT } from "../api/types";

interface Props {
  /** The family the rule goes into; `null` keeps the dialog closed. */
  family: string | null;
  /**
   * "New rule in this package" (PLAN-feature-rule-editor-packaging): the package the template's
   * first `Standards` entry names; absent for a plain new rule.
   */
  prefill?: { standard: string; version: string } | null;
  /** The ids of the rules the Explorer shows. */
  existingIds: string[];
  /** The ids of the rules open in unsaved tabs: refused here, and sent to the server too. */
  openIds: string[];
  /** The server's template for the id, once it is accepted. */
  onCreate: (template: RuleTemplateT) => void;
  onCancel: () => void;
}

/** A rule id the corpus accepts: `<FAMILY>-<CODE>`, upper-case letters, digits, dashes, dots. */
export function validRuleId(id: string, family: string): string | null {
  const v = id.trim();
  if (!v) return "Enter an id.";
  if (!/^[A-Z0-9][A-Z0-9.-]*$/.test(v)) return "Use upper-case letters, digits, dashes and dots.";
  if (!v.startsWith(`${family}-`)) return `Ids in ${family} start with ${family}-.`;
  if (v.length === family.length + 1) return "Add the code after the dash.";
  return null;
}

/**
 * "New rule" from the family's context (PLAN-feature-rule-editor-add-rule-action 3.4): the id is
 * typed and checked — here against the Explorer and the open tabs, on the server against the
 * family's grammar and the view — then the server's general template opens. A warning of the
 * server (the id is named elsewhere in the corpus) is shown before the rule is created.
 */
export function NewRuleDialog({
  family,
  prefill,
  existingIds,
  openIds,
  onCreate,
  onCancel,
}: Props) {
  // The body is mounted only while open (Mantine unmounts closed modal content), so its state
  // starts from the family prefix on every open without an effect.
  return (
    <Modal
      opened={family !== null}
      onClose={onCancel}
      title={`New rule in ${family ?? ""}${prefill ? ` · ${prefill.standard} ${prefill.version}` : ""}`}
    >
      {family !== null && (
        <NewRuleBody
          family={family}
          prefill={prefill}
          existingIds={existingIds}
          openIds={openIds}
          onCreate={onCreate}
          onCancel={onCancel}
        />
      )}
    </Modal>
  );
}

function NewRuleBody({
  family: fam,
  prefill,
  existingIds,
  openIds,
  onCreate,
  onCancel,
}: Omit<Props, "family"> & { family: string }) {
  const [id, setId] = useState(`${fam}-`);
  /** The server's answer for the id it was asked about: its warnings wait for a second Create. */
  const [fetched, setFetched] = useState<{ id: string; template: RuleTemplateT } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const typed = id.trim();
  const error = validRuleId(id, fam);
  const taken = existingIds.includes(typed);
  const open = openIds.includes(typed);
  const pending = fetched?.id === typed ? fetched.template : null;
  const warnings = pending?.warnings ?? [];

  async function create() {
    if (pending) {
      onCreate(pending);
      return;
    }
    setBusy(true);
    const r = await editor.ruleTemplate(typed, openIds, prefill);
    setBusy(false);
    if (r.problem) {
      // a refused id opens nothing
      setProblem(r.problem.detail);
      return;
    }
    if ((r.data.warnings ?? []).length > 0) {
      setFetched({ id: typed, template: r.data });
      return;
    }
    onCreate(r.data);
  }

  return (
    <Stack gap="sm">
      <TextInput
        label="Rule id"
        value={id}
        onChange={(e) => {
          setId(e.currentTarget.value.toUpperCase());
          setProblem(null);
        }}
        error={
          taken
            ? "A rule with this id exists."
            : open
              ? "A rule with this id is open in an unsaved tab."
              : (problem ?? undefined)
        }
        data-autofocus
      />
      {error && !taken && !open && (
        <Text size="xs" c="dimmed">
          {error}
        </Text>
      )}
      {prefill && (
        <Text size="xs" c="dimmed">
          The rule names the package {prefill.standard} {prefill.version} in its Standards.
        </Text>
      )}
      {fam === "COREJ" && (
        <Text size="xs" c="dimmed">
          Reserve the id in your id registry first.
        </Text>
      )}
      {warnings.map((w) => (
        <Alert key={w} color="yellow" title="Check the id">
          {w}
        </Alert>
      ))}
      <Group justify="flex-end">
        <Button variant="default" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          disabled={error !== null || taken || open || busy}
          loading={busy}
          onClick={() => void create()}
        >
          {warnings.length > 0 ? "Create anyway" : "Create"}
        </Button>
      </Group>
    </Stack>
  );
}

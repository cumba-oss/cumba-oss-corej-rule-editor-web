import { useState } from "react";
import { Button, Checkbox, Group, Modal, ScrollArea, Stack, Text, TextInput } from "@mantine/core";
import type { PackageRefT, RuleT } from "../api/types";

interface Props {
  /** The package the rules join; null keeps the dialog closed. */
  pkg: PackageRefT | null;
  /** The rules of the package's family (the Explorer's). */
  rules: RuleT[];
  /** The chosen rules' check paths. */
  onAdd: (paths: string[]) => void;
  onCancel: () => void;
}

/**
 * "Add existing rules" of the New package wizard (PLAN-feature-rule-editor-packaging 5.4): choose
 * rules of the package's family; each then opens with the package's `Standards` entry added, as
 * an unsaved buffer the author reviews and saves — nothing is written from here.
 */
export function AddRulesDialog({ pkg, rules, onAdd, onCancel }: Props) {
  return (
    <Modal
      opened={pkg !== null}
      onClose={onCancel}
      title={pkg ? `Add rules to ${pkg.standard} ${pkg.version} (${pkg.family})` : ""}
    >
      {pkg !== null && <AddRulesBody rules={rules} onAdd={onAdd} onCancel={onCancel} />}
    </Modal>
  );
}

function AddRulesBody({ rules, onAdd, onCancel }: Omit<Props, "pkg">) {
  const [filter, setFilter] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const needle = filter.trim().toLowerCase();
  const shown = rules.filter((r) => (r.id ?? "").toLowerCase().includes(needle));
  return (
    <Stack gap="sm">
      <Text size="sm">
        Each chosen rule opens with the package&apos;s Standards entry added, unsaved: review it,
        then save.
      </Text>
      <TextInput
        size="xs"
        aria-label="Filter rules by name"
        placeholder="Filter rules by name"
        value={filter}
        onChange={(e) => setFilter(e.currentTarget.value)}
      />
      <ScrollArea.Autosize mah={280} type="auto">
        <Stack gap={4}>
          {shown.map((r) => (
            <Checkbox
              key={r.path}
              size="xs"
              label={r.id}
              checked={chosen.includes(r.path ?? "")}
              onChange={(e) => {
                const path = r.path ?? "";
                const on = e.currentTarget.checked;
                setChosen((c) => (on ? [...c, path] : c.filter((p) => p !== path)));
              }}
            />
          ))}
          {shown.length === 0 && (
            <Text size="xs" c="dimmed">
              No rule matches.
            </Text>
          )}
        </Stack>
      </ScrollArea.Autosize>
      <Group justify="flex-end">
        <Button variant="default" onClick={onCancel}>
          Cancel
        </Button>
        <Button disabled={chosen.length === 0} onClick={() => onAdd(chosen)}>
          {chosen.length > 0 ? `Open ${chosen.length} with the entry` : "Open with the entry"}
        </Button>
      </Group>
    </Stack>
  );
}

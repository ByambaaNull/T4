import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import {
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelectionState,
} from "~/modelSelection";
import { serverEnvironment } from "~/state/server";
import { useTextGenerationTargets } from "~/textGenerators";

const CodeModel = Schema.Struct({ instanceId: ProviderInstanceId, model: Schema.String });
export type CodeModel = typeof CodeModel.Type;

const CodeCompletion = Schema.Struct({
  enabled: Schema.Boolean,
  model: Schema.NullOr(CodeModel),
});
const CodeModels = Schema.Array(CodeModel);
const NO_MODELS: ReadonlyArray<CodeModel> = [];
const COMPLETION_OFF: typeof CodeCompletion.Type = { enabled: false, model: null };

export const sameCodeModel = (left: CodeModel, right: CodeModel) =>
  left.instanceId === right.instanceId && left.model === right.model;

/** The AIs that can edit code here, leaving out providers and models the person turned off. */
export function useCodeModels(environmentId: EnvironmentId, projectId: ProjectId | null) {
  const settings = useEnvironmentSettings(environmentId);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const { providers, entries } = useTextGenerationTargets({
    environmentId,
    settings,
    providers: (config?.providers ?? []).filter(
      (provider) => provider.supportsTextGeneration !== false,
    ),
    projectId,
    selections: [settings.textGenerationModelSelection],
  });
  const instanceEntries = entries.filter((entry) => entry.enabled && entry.isAvailable);
  const modelOptionsByInstance = getTextGenerationModelOptionsByInstance(settings, providers);
  const isUsable = ({ instanceId, model }: CodeModel) =>
    instanceEntries.some((entry) => entry.instanceId === instanceId) &&
    (modelOptionsByInstance.get(instanceId) ?? []).some((option) => option.slug === model);
  const preferred = resolveAppModelSelectionState(settings, providers, entries);
  const firstEntry = instanceEntries.find(
    (entry) => (modelOptionsByInstance.get(entry.instanceId)?.length ?? 0) > 0,
  );
  const firstModel = firstEntry && modelOptionsByInstance.get(firstEntry.instanceId)?.[0];
  const fallback: CodeModel | null = isUsable(preferred)
    ? { instanceId: preferred.instanceId, model: preferred.model }
    : firstEntry && firstModel
      ? { instanceId: firstEntry.instanceId, model: firstModel.slug }
      : null;
  const labelOf = ({ instanceId, model }: CodeModel) =>
    modelOptionsByInstance.get(instanceId)?.find((option) => option.slug === model)?.name ?? model;
  return { instanceEntries, modelOptionsByInstance, isUsable, fallback, labelOf };
}

export type CodeModels = ReturnType<typeof useCodeModels>;

export function useCodeEditSelection(models: CodeModels) {
  const [saved, setSaved] = useLocalStorage("t3code.codeEditModels", NO_MODELS, CodeModels);
  const usable = saved.filter(models.isUsable);
  const selected = usable.length > 0 ? usable : models.fallback ? [models.fallback] : NO_MODELS;
  return { selected, setSelected: setSaved };
}

export function useCodeCompletion(models: CodeModels) {
  const [saved, setSaved] = useLocalStorage(
    "t3code.codeCompletion",
    COMPLETION_OFF,
    CodeCompletion,
  );
  const model = saved.model && models.isUsable(saved.model) ? saved.model : models.fallback;
  return {
    enabled: saved.enabled && model !== null,
    model,
    setEnabled: (enabled: boolean) => setSaved({ enabled, model }),
    setModel: (next: CodeModel) => setSaved({ enabled: saved.enabled, model: next }),
  };
}

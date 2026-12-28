import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import {
  brandProviderInstanceEntries,
  deriveProviderInstanceEntries,
} from "../../providerInstances";
import { serverEnvironment } from "../../state/server";

/** An environment's AIs with the models the user turned on and off there. */
export function useAgentEntries(environmentId: EnvironmentId) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const derived = deriveProviderInstanceEntries(config?.providers ?? []);
  const entries = settings === null ? derived : brandProviderInstanceEntries(derived, settings);
  return entries.map((entry) => {
    const preferences = settings?.providerModelPreferences?.[entry.instanceId];
    return {
      ...entry,
      hiddenModels: preferences?.hiddenModels,
      modelOrder: preferences?.modelOrder,
    };
  });
}

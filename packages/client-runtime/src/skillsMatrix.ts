/** Every agent's skills on one environment, one entry per skill name, for Settings → Skills. */
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { InstalledSkills } from "@t3tools/contracts/agentTools";
import type { ServerProvider } from "@t3tools/contracts/server";
import { isSkillDisabled } from "@t3tools/shared/agentTools";

/** Agents T4 can give a skill to: each loads a folder of the user's own skills. */
export const COPY_TARGET_DRIVERS: ReadonlySet<string> = new Set([
  "claudeAgent",
  "codex",
  "opencode",
]);

export interface SkillAgent {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly label: string;
}

export interface SkillEntry {
  readonly name: string;
  readonly description: string | undefined;
  readonly agents: ReadonlyArray<SkillAgent>;
  readonly on: boolean;
  /** The agent to copy from; absent when no agent holds it as a folder on disk. */
  readonly copyFrom: ProviderInstanceId | undefined;
  readonly copyTo: ReadonlyArray<SkillAgent>;
  /** Where T4 put it from the skill market, so it can take it away again. */
  readonly fromMarket: ReadonlyArray<{
    readonly instanceId: ProviderInstanceId;
    readonly folder: string;
  }>;
}

type SkillProvider = Pick<ServerProvider, "instanceId" | "driver" | "displayName" | "enabled">;

const AGENT_NAMES: Readonly<Record<string, string>> = {
  claudeAgent: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
};

const isSkillFile = (path: string) => /[\\/]skill\.md$/i.test(path) && !path.includes("://");

export function listSkills(
  providers: ReadonlyArray<SkillProvider>,
  installed: ReadonlyArray<InstalledSkills>,
  disabledSkills: ReadonlyArray<string>,
): ReadonlyArray<SkillEntry> {
  const enabled = providers.filter((provider) => provider.enabled);
  const agentOf = (provider: SkillProvider): SkillAgent => ({
    instanceId: provider.instanceId,
    driver: provider.driver,
    label: provider.displayName ?? AGENT_NAMES[provider.driver] ?? provider.driver,
  });
  const targets = enabled
    .filter((provider) => COPY_TARGET_DRIVERS.has(provider.driver))
    .map(agentOf);
  const found = new Map<
    string,
    {
      name: string;
      description: string | undefined;
      agents: SkillAgent[];
      from?: ProviderInstanceId;
      fromMarket: Array<SkillEntry["fromMarket"][number]>;
    }
  >();
  for (const provider of enabled) {
    const own = installed.find((agent) => agent.instanceId === provider.instanceId);
    for (const skill of own?.skills ?? []) {
      const key = skill.name.toLowerCase();
      const entry = found.get(key) ?? {
        name: skill.name,
        description: undefined,
        agents: [],
        fromMarket: [],
      };
      if (skill.marketFolder !== undefined)
        entry.fromMarket.push({ instanceId: provider.instanceId, folder: skill.marketFolder });
      entry.description ??= skill.description;
      if (!entry.agents.some((agent) => agent.instanceId === provider.instanceId)) {
        entry.agents.push(agentOf(provider));
      }
      if (entry.from === undefined && isSkillFile(skill.path)) entry.from = provider.instanceId;
      found.set(key, entry);
    }
  }
  return [...found.values()]
    .map(({ name, description, agents, from, fromMarket }) => ({
      name,
      description,
      agents,
      on: !isSkillDisabled(disabledSkills, name),
      copyFrom: from,
      fromMarket,
      copyTo:
        from === undefined
          ? []
          : targets.filter(
              (target) => !agents.some((agent) => agent.instanceId === target.instanceId),
            ),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

/** The whole list to save: settings replace arrays, so the other names are kept as they are. */
export function withSkillSwitched(
  disabledSkills: ReadonlyArray<string>,
  name: string,
  on: boolean,
): ReadonlyArray<string> {
  const others = disabledSkills.filter((entry) => entry.toLowerCase() !== name.toLowerCase());
  return on ? others : [...others, name];
}

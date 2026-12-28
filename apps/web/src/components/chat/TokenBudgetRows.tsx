import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { TokenBudget } from "@t3tools/contracts/settings";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { useState } from "react";

import type { ProviderInstanceEntry } from "../../providerInstances";
import { useManagedPolicy } from "../../state/managedPolicy";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { DraftInput } from "../ui/draft-input";
import { toastManager } from "../ui/toast";

const MILLION = 1_000_000;
const DAY_MINUTES = 1_440;
const NO_BUDGETS: ReadonlyArray<TokenBudget> = [];

const wrapDay = (minutes: number) => ((minutes % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
const toLocalTime = (resetMinuteUtc: number) => {
  const minutes = wrapDay(resetMinuteUtc - new Date().getTimezoneOffset());
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
};
const fromLocalTime = (time: string): number | null => {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  return match === null
    ? null
    : wrapDay(Number(match[1]) * 60 + Number(match[2]) + new Date().getTimezoneOffset());
};

/** Services that report no limits themselves, so only the user knows their allowance. */
function budgetSources(agents: ReadonlyArray<ProviderInstanceEntry>) {
  return agents
    .filter((agent) => (agent.snapshot.usageLimits?.windows.length ?? 0) === 0)
    .flatMap((agent) => {
      if (agent.driverKind !== "opencode")
        return [{ instanceId: agent.instanceId, modelPrefix: "", label: agent.displayName }];
      const services = new Set(agent.models.map((model) => model.slug.split("/")[0] ?? ""));
      services.delete("opencode");
      return [...services].map((service) => ({
        instanceId: agent.instanceId,
        modelPrefix: `${service}/`,
        label: service,
      }));
    });
}

export function TokenBudgetRows(props: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<ProviderInstanceEntry>;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const canWrite = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const policy = useManagedPolicy(props.environmentId);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(props.environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const use = useEnvironmentQuery(
    serverEnvironment.tokenBudgets({ environmentId: props.environmentId, input: {} }),
    m,
  );
  const [saving, setSaving] = useState(false);
  const budgets = settings?.tokenBudgets ?? NO_BUDGETS;
  const sources = budgetSources(props.agents);
  if (sources.length === 0) return null;
  const same = (
    left: Pick<TokenBudget, "instanceId" | "modelPrefix">,
    right: Pick<TokenBudget, "instanceId" | "modelPrefix">,
  ) => left.instanceId === right.instanceId && left.modelPrefix === right.modelPrefix;
  const disabled =
    settings === null || !canWrite || saving || isManagedSettingPath(policy, "tokenBudgets");
  const amount = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });

  const save = async (
    source: Pick<TokenBudget, "instanceId" | "modelPrefix">,
    next: TokenBudget | null,
  ) => {
    const others = budgets.filter((budget) => !same(budget, source));
    setSaving(true);
    const result = await updateSettings({
      environmentId: props.environmentId,
      input: { patch: { tokenBudgets: next === null ? others : [...others, next] } },
    });
    setSaving(false);
    if (result._tag === "Failure")
      toastManager.add({
        type: "error",
        title: gt`Couldn't change the daily tokens`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    else use.refresh();
  };

  return (
    <div className="grid gap-3">
      <div>
        <div className="font-medium text-sm">
          <T>Daily tokens</T>
        </div>
        <div className="text-muted-foreground text-sm">
          <T>
            For AIs that don't report their limit. Type how many million tokens you get a day and
            when a new day starts. T4 counts only what it uses itself.
          </T>
        </div>
      </div>
      {sources.map((source) => {
        const budget = budgets.find((entry) => same(entry, source));
        const used = use.data?.find((entry) => same(entry, source))?.usedTokens;
        return (
          <div
            key={`${source.instanceId}:${source.modelPrefix}`}
            className="flex items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <div className="truncate text-sm">{source.label}</div>
              {budget !== undefined && used !== undefined ? (
                <div className="text-muted-foreground text-sm tabular-nums">
                  {gt`${{ left: amount.format(Math.max(0, budget.tokens - used)) }} of ${{ total: amount.format(budget.tokens) }} left`}
                </div>
              ) : null}
              {use.error !== null && budget !== undefined ? (
                <div className="text-destructive text-sm">{use.error}</div>
              ) : null}
            </div>
            <div className="flex shrink-0 gap-2">
              <div className="w-24">
                <DraftInput
                  type="number"
                  min={1}
                  placeholder={gt`Millions`}
                  aria-label={gt`Million tokens a day for ${{ agent: source.label }}`}
                  disabled={disabled}
                  value={budget === undefined ? "" : String(budget.tokens / MILLION)}
                  onCommit={(value) => {
                    const tokens = Math.round(Number(value) * MILLION);
                    void save(
                      source,
                      tokens > 0
                        ? {
                            instanceId: source.instanceId,
                            modelPrefix: source.modelPrefix,
                            tokens,
                            resetMinuteUtc: budget?.resetMinuteUtc ?? 0,
                          }
                        : null,
                    );
                  }}
                />
              </div>
              {budget === undefined ? null : (
                <div className="w-32">
                  <DraftInput
                    type="time"
                    aria-label={gt`New day starts for ${{ agent: source.label }}`}
                    disabled={disabled}
                    value={toLocalTime(budget.resetMinuteUtc)}
                    onCommit={(value) => {
                      const resetMinuteUtc = fromLocalTime(value);
                      if (resetMinuteUtc !== null) void save(source, { ...budget, resetMinuteUtc });
                    }}
                  />
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { TokenBudget, TokenBudgetUse } from "@t3tools/contracts/settings";

import { exhaustedUsageWindow, planUsageWindows, windowLimitsModel } from "./usageLimits.ts";

const DAY_MS = 86_400_000;

/** When the budget's current day began. */
export function budgetDayStart(budget: Pick<TokenBudget, "resetMinuteUtc">, now: number): number {
  const reset = budget.resetMinuteUtc * 60_000;
  return Math.floor((now - reset) / DAY_MS) * DAY_MS + reset;
}

export const budgetDayEnd = (budget: Pick<TokenBudget, "resetMinuteUtc">, now: number): number =>
  budgetDayStart(budget, now) + DAY_MS;

/** An agent such as OpenCode reaches several services; the part before "/" names the one that pays. */
export const budgetCovers = (
  budget: Pick<TokenBudget, "instanceId" | "modelPrefix">,
  selection: Pick<ModelSelection, "instanceId" | "model">,
): boolean =>
  budget.instanceId === selection.instanceId && selection.model.startsWith(budget.modelPrefix);

/** Percent left before the first limit that would stop this model, or null when nobody reports one. */
export function percentLeft(
  selection: Pick<ModelSelection, "instanceId" | "model">,
  provider: ServerProvider | undefined,
  budgets: ReadonlyArray<TokenBudgetUse>,
  now: number,
): number | null {
  if (exhaustedUsageWindow(provider, now, selection.model) !== undefined) return 0;
  const windows = planUsageWindows(provider?.driver, provider?.usageLimits?.windows ?? [])
    .filter(
      (window) =>
        window.overageAllowed !== true &&
        windowLimitsModel(window, selection.model) &&
        (window.modelIds === undefined || window.modelIds.includes(selection.model)) &&
        (window.providerIds === undefined ||
          window.providerIds.includes(selection.model.split("/")[0] ?? "")),
    )
    .map((window) =>
      window.resetsAt !== undefined && Date.parse(window.resetsAt) <= now
        ? 100
        : 100 - window.usedPercent,
    );
  const own = budgets
    .filter((budget) => budgetCovers(budget, selection))
    .map((budget) => 100 - (budget.usedTokens / budget.tokens) * 100);
  const left = [...windows, ...own];
  return left.length === 0 ? null : Math.max(0, Math.min(100, ...left));
}

/**
 * The candidate with the most left, compared by percent because subscriptions report no token
 * count. Candidates that report nothing come after those that do, and used-up ones never win.
 */
export function pickMostAvailable<
  Selection extends Pick<ModelSelection, "instanceId" | "model">,
>(input: {
  readonly candidates: ReadonlyArray<Selection>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly budgets: ReadonlyArray<TokenBudgetUse>;
  readonly now: number;
}): Selection | null {
  let best: { readonly selection: Selection; readonly left: number } | null = null;
  for (const selection of input.candidates) {
    const provider = input.providers.find((entry) => entry.instanceId === selection.instanceId);
    const left = percentLeft(selection, provider, input.budgets, input.now) ?? -1;
    if (left !== 0 && (best === null || left > best.left)) best = { selection, left };
  }
  return best?.selection ?? null;
}

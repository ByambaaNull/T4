import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { budgetDayEnd, budgetDayStart, pickMostAvailable } from "./tokenBudgets.ts";

const at = (iso: string) => Date.parse(iso);
const pick = (instance: string, model: string) => ({
  instanceId: ProviderInstanceId.make(instance),
  model,
});

describe("token budgets", () => {
  it("starts a new day at 8:00 in Ulaanbaatar, not at midnight there", () => {
    const budget = { resetMinuteUtc: 0 };
    const before = at("2026-12-27T07:59:59+08:00");
    const after = at("2026-12-27T08:00:00+08:00");
    expect(budgetDayStart(budget, before)).toBe(at("2026-12-26T08:00:00+08:00"));
    expect(budgetDayStart(budget, after)).toBe(after);
    expect(budgetDayEnd(budget, after)).toBe(at("2026-12-28T08:00:00+08:00"));
    expect(budgetDayStart({ resetMinuteUtc: 1380 }, at("2026-12-27T01:00:00Z"))).toBe(
      at("2026-12-26T23:00:00Z"),
    );
  });

  it("picks the most available AI, skips used-up ones and puts unknown ones last", () => {
    const now = at("2026-12-27T00:00:00Z");
    const provider = (instanceId: string, driver: string, usedPercent: number) =>
      ({
        instanceId,
        driver,
        models: [],
        usageLimits: { windows: [{ id: "weekly", kind: "weekly", label: "W", usedPercent }] },
      }) as unknown as ServerProvider;
    const seek = pick("opencode", "100milionseek/deepseek");
    const free = pick("opencode", "opencode/free");
    const codex = pick("codex", "gpt");
    const other = pick("other", "x");
    const budgets = (usedTokens: number) => [
      {
        instanceId: seek.instanceId,
        modelPrefix: "100milionseek/",
        tokens: 1_000,
        resetMinuteUtc: 0,
        usedTokens,
      },
    ];
    const choose = (candidates: ReadonlyArray<typeof seek>, used: number) =>
      pickMostAvailable({
        candidates,
        providers: [provider("codex", "codex", 40), provider("other", "x", 100)],
        budgets: budgets(used),
        now,
      });
    expect(choose([other, codex, seek], 100)).toBe(seek);
    expect(choose([other, codex, seek], 900)).toBe(codex);
    expect(choose([other, seek, free], 1_000)).toBe(free);
    expect(choose([other, seek], 1_200)).toBeNull();
  });
});

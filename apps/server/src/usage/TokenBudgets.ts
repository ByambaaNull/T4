import type { TokenBudget, TokenBudgetUse } from "@t3tools/contracts/settings";
import { budgetCovers, budgetDayStart } from "@t3tools/shared/tokenBudgets";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** What T4's own turns used of each budget since its last reset. Use outside T4 is not visible here. */
export const tokenBudgetUse = Effect.fn("TokenBudgets.tokenBudgetUse")(function* (
  budgets: ReadonlyArray<TokenBudget>,
) {
  if (budgets.length === 0) return [];
  const sql = yield* SqlClient.SqlClient;
  const now = yield* Clock.currentTimeMillis;
  return yield* Effect.forEach(
    budgets,
    Effect.fnUntraced(function* (budget) {
      const since = DateTime.formatIso(DateTime.makeUnsafe(budgetDayStart(budget, now)));
      const rows = yield* sql<{
        readonly instanceId: ProviderInstanceId;
        readonly model: string;
        readonly tokens: number;
      }>`
        SELECT
          json_extract(run.payload_json, '$.modelSelection.instanceId') AS "instanceId",
          json_extract(run.payload_json, '$.modelSelection.model') AS "model",
          SUM(
            COALESCE(json_extract(turn.payload_json, '$.turnTokenUsage.inputTokens'), 0) +
            COALESCE(json_extract(turn.payload_json, '$.turnTokenUsage.outputTokens'), 0)
          ) AS "tokens"
        FROM orchestration_v2_projection_provider_turns AS turn
        JOIN orchestration_v2_projection_run_attempts AS attempt
          ON attempt.attempt_id = turn.run_attempt_id
        JOIN orchestration_v2_projection_runs AS run ON run.run_id = attempt.run_id
        WHERE turn.completed_at >= ${since}
          AND run.provider_instance_id = ${budget.instanceId}
        GROUP BY 1, 2`;
      return {
        ...budget,
        usedTokens: rows
          .filter((row) => budgetCovers(budget, row))
          .reduce((total, row) => total + row.tokens, 0),
      } satisfies TokenBudgetUse;
    }),
  );
});

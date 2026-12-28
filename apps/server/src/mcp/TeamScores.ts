import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { scoreTeam, teamMember } from "@t3tools/shared/aiTeam";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const SCORED_TASKS = 1000;

/** Each agent's record over the newest tasks other agents gave it, across all chats. */
export const teamScores = Effect.fn("TeamScores.teamScores")(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Picks the rows before reading their bodies, so the sort holds no results.
  const rows = yield* sql<{
    readonly threadId: string;
    readonly instanceId: ProviderInstanceId;
    readonly model: string | null;
    readonly status: string;
    readonly result: string | null;
    readonly startedAt: string | null;
    readonly completedAt: string | null;
  }>`
    SELECT thread_id AS "threadId", status,
      started_at AS "startedAt", completed_at AS "completedAt",
      json_extract(payload_json, '$.providerInstanceId') AS "instanceId",
      COALESCE(
        json_extract(payload_json, '$.modelSelection.model'),
        json_extract(payload_json, '$.model')
      ) AS "model",
      json_extract(payload_json, '$.result') AS "result"
    FROM orchestration_v2_projection_subagents
    WHERE rowid IN (
      SELECT rowid FROM orchestration_v2_projection_subagents
      WHERE origin = 'app_owned'
        AND status IN ('completed', 'failed', 'cancelled', 'interrupted')
      ORDER BY COALESCE(completed_at, updated_at) DESC
      LIMIT ${SCORED_TASKS}
    )
    ORDER BY COALESCE(completed_at, updated_at) ASC`;
  const agents = new Map(
    rows.map((row) => [
      teamMember(row.instanceId, row.model ?? ""),
      { instanceId: row.instanceId, model: row.model },
    ]),
  );
  const minutes = new Map<string, Array<number>>();
  for (const row of rows) {
    if (row.status !== "completed" || row.startedAt === null || row.completedAt === null) continue;
    const member = teamMember(row.instanceId, row.model ?? "");
    const taken = (Date.parse(row.completedAt) - Date.parse(row.startedAt)) / 60_000;
    if (taken >= 0) minutes.set(member, [...(minutes.get(member) ?? []), taken]);
  }
  // The middle one, so a night the laptop slept through does not count as slow work.
  const usual = (member: string) => {
    const taken = minutes.get(member)?.toSorted((a, b) => a - b);
    return taken === undefined ? null : Math.max(1, Math.round(taken[taken.length >> 1]!));
  };
  return scoreTeam(
    rows.map((row) => ({ ...row, member: teamMember(row.instanceId, row.model ?? "") })),
  ).flatMap(({ member, ...score }) => {
    const agent = agents.get(member);
    return agent === undefined ? [] : [{ ...agent, ...score, usualMinutes: usual(member) }];
  });
});

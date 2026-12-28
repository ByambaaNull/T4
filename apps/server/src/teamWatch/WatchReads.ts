/** What the team watcher reads about chats and their helpers, straight from the projections. */
import type { NodeId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { WatchActivity } from "@t3tools/contracts/teamWatch";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const DETAIL_LENGTH = 160;

export interface HelperTask {
  readonly id: NodeId;
  readonly parentThreadId: ThreadId;
  readonly threadId: ThreadId;
  readonly status: string;
  readonly title: string;
  readonly instanceId: ProviderInstanceId;
  readonly model: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

export interface LastStep {
  readonly type: string;
  readonly status: string;
  readonly at: string;
  readonly toolName: string | null;
  readonly input: string | null;
  readonly fileName: string | null;
  readonly pattern: string | null;
  readonly title: string | null;
}

const ToolInput = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeToolInput = Schema.decodeUnknownOption(ToolInput);
const INPUT_KEYS = [
  "filePath",
  "file_path",
  "path",
  "command",
  "pattern",
  "query",
  "url",
  "description",
  "title",
];

const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim().slice(0, DETAIL_LENGTH);

function inputDetail(input: string | null): string {
  if (input === null) return "";
  const decoded = decodeToolInput(input);
  if (decoded._tag === "None") {
    if (!input.startsWith("{")) return oneLine(input);
    // Cut off in the middle, such as a whole new file.
    return oneLine(/"(?:file_?[pP]ath|path|command)"\s*:\s*"([^"]*)"/u.exec(input)?.[1] ?? "");
  }
  for (const key of INPUT_KEYS) {
    const value = decoded.value[key];
    if (typeof value === "string" && value.trim() !== "") return oneLine(value);
  }
  return "";
}

export function activityOf(step: LastStep): WatchActivity {
  switch (step.type) {
    case "command_execution":
      return { kind: "command", detail: oneLine(step.input ?? step.title ?? "") };
    case "file_change":
      return { kind: "edit", detail: oneLine(step.fileName ?? "") };
    case "file_search":
    case "web_search":
      return { kind: "search", detail: oneLine(step.pattern ?? step.title ?? "") };
    case "assistant_message":
      return { kind: "write", detail: "" };
    case "subagent":
      return { kind: "team", detail: oneLine(step.title ?? "") };
    case "dynamic_tool": {
      const name = (step.toolName ?? "").toLowerCase();
      const detail = inputDetail(step.input);
      if (name === "read" || name.endsWith("read_file")) return { kind: "read", detail };
      if (/delegate|task|thread/u.test(name)) return { kind: "team", detail: "" };
      if (/grep|glob|search|fetch/u.test(name)) return { kind: "search", detail };
      return { kind: "tool", detail: detail || oneLine(step.toolName ?? "") };
    }
    default:
      return { kind: "think", detail: "" };
  }
}

export const makeReads = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  /** The threads of one chat: its own and those of every helper below it. */
  const tree = (rootId: ThreadId) => sql`
    WITH RECURSIVE tree(thread_id) AS (
      SELECT ${rootId}
      UNION
      SELECT task.child_thread_id
      FROM orchestration_v2_projection_subagents task
      JOIN tree ON tree.thread_id = task.thread_id
      WHERE task.child_thread_id IS NOT NULL
    )`;

  const threadsWithWork = (since: string) => sql<{ readonly threadId: ThreadId }>`
    SELECT thread_id AS "threadId" FROM orchestration_v2_projection_runs
    WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
    UNION
    SELECT thread_id FROM orchestration_v2_projection_runs WHERE completed_at >= ${since}`;

  const parentOf = (threadId: ThreadId) => sql<{ readonly parentId: ThreadId | null }>`
    SELECT CASE json_extract(payload_json, '$.lineage.relationshipToParent')
      WHEN 'subagent' THEN json_extract(payload_json, '$.lineage.parentThreadId')
    END AS "parentId"
    FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}`;

  /** The chats, without their helpers, that worked since then or still do. */
  const rootsWithWork = Effect.fnUntraced(function* (since: string) {
    const parents = new Map<ThreadId, ThreadId | null>();
    const roots = new Set<ThreadId>();
    for (const row of yield* threadsWithWork(since)) {
      let id = row.threadId;
      const walked = new Set<ThreadId>();
      while (!walked.has(id)) {
        walked.add(id);
        if (!parents.has(id)) parents.set(id, (yield* parentOf(id))[0]?.parentId ?? null);
        id = parents.get(id) ?? id;
      }
      roots.add(id);
    }
    return [...roots];
  });

  const tasks = (rootId: ThreadId) => sql<HelperTask>`
    ${tree(rootId)}
    SELECT subagent_id AS "id", thread_id AS "parentThreadId", child_thread_id AS "threadId",
      status, started_at AS "startedAt", completed_at AS "completedAt",
      substr(COALESCE(json_extract(payload_json, '$.title'),
        json_extract(payload_json, '$.prompt'), ''), 1, 200) AS "title",
      json_extract(payload_json, '$.providerInstanceId') AS "instanceId",
      COALESCE(json_extract(payload_json, '$.modelSelection.model'),
        json_extract(payload_json, '$.model')) AS "model"
    FROM orchestration_v2_projection_subagents
    WHERE origin = 'app_owned' AND child_thread_id IS NOT NULL
      AND thread_id IN (SELECT thread_id FROM tree)
    ORDER BY started_at`;

  const tokens = (rootId: ThreadId, since: string) => sql<{
    readonly threadId: ThreadId;
    readonly tokens: number;
  }>`
    ${tree(rootId)}
    SELECT thread_id AS "threadId", SUM(
      COALESCE(json_extract(payload_json, '$.turnTokenUsage.inputTokens'), 0) +
      COALESCE(json_extract(payload_json, '$.turnTokenUsage.outputTokens'), 0)) AS "tokens"
    FROM orchestration_v2_projection_provider_turns
    WHERE thread_id IN (SELECT thread_id FROM tree) AND completed_at >= ${since}
    GROUP BY thread_id`;

  const waitingThreads = (rootId: ThreadId) => sql<{ readonly threadId: ThreadId }>`
    ${tree(rootId)}
    SELECT DISTINCT thread_id AS "threadId" FROM orchestration_v2_projection_runtime_requests
    WHERE status = 'pending' AND thread_id IN (SELECT thread_id FROM tree)`;

  const lastStep = (threadId: ThreadId) =>
    sql<LastStep>`
      SELECT type, status, updated_at AS "at",
        json_extract(payload_json, '$.toolName') AS "toolName",
        substr(json_extract(payload_json, '$.input'), 1, 2000) AS "input",
        json_extract(payload_json, '$.fileName') AS "fileName",
        COALESCE(json_extract(payload_json, '$.pattern'),
          json_extract(payload_json, '$.patterns[0]')) AS "pattern",
        json_extract(payload_json, '$.title') AS "title"
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId} ORDER BY ordinal DESC LIMIT 1`.pipe(
      Effect.map((rows) => rows[0] ?? null),
    );

  /** Text an AI is still writing changes its message before it becomes a step. */
  const lastMessageAt = (threadId: ThreadId) =>
    sql<{ readonly at: string | null }>`
      SELECT MAX(updated_at) AS "at" FROM (
        SELECT updated_at FROM orchestration_v2_projection_messages
        WHERE thread_id = ${threadId} ORDER BY created_at DESC LIMIT 3)`.pipe(
      Effect.map((rows) => rows[0]?.at ?? null),
    );

  /** How many of the newest calls are the very same one. Asking for a status again is not a loop. */
  const sameCalls = Effect.fnUntraced(function* (threadId: ThreadId, most: number) {
    const calls = yield* sql<{ readonly call: string }>`
      SELECT type || ':' || COALESCE(json_extract(payload_json, '$.toolName'), '') || ':' ||
        substr(COALESCE(json_extract(payload_json, '$.input'), ''), 1, 1000) AS "call"
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId} AND type IN ('command_execution', 'dynamic_tool')
      ORDER BY ordinal DESC LIMIT ${most}`;
    const first = calls[0]?.call;
    if (first === undefined || /wait|status|sleep|poll/iu.test(first)) return 0;
    const other = calls.findIndex(({ call }) => call !== first);
    return other === -1 ? calls.length : other;
  });

  /** The user's newest message, and the newest one that carries a team block. */
  const prompts = Effect.fnUntraced(function* (threadId: ThreadId) {
    const byUser = sql`thread_id = ${threadId} AND role = 'user'
      AND COALESCE(json_extract(payload_json, '$.createdBy'), 'user') = 'user'`;
    const [latest] = yield* sql<{ readonly at: string }>`
      SELECT created_at AS "at" FROM orchestration_v2_projection_messages
      WHERE ${byUser} ORDER BY created_at DESC LIMIT 1`;
    const [team] = yield* sql<{ readonly at: string; readonly text: string }>`
      SELECT created_at AS "at", json_extract(payload_json, '$.text') AS "text"
      FROM orchestration_v2_projection_messages
      WHERE ${byUser} AND instr(json_extract(payload_json, '$.text'), '[/Team]') > 0
      ORDER BY created_at DESC LIMIT 1`;
    return { latestAt: latest?.at ?? null, team: team ?? null };
  });

  /** How many messages of this kind T4 itself sent to the chat since then. */
  const ownMessages = (threadId: ThreadId, kind: string, since: string) =>
    sql<{ readonly count: number }>`
      SELECT COUNT(*) AS "count" FROM orchestration_v2_projection_messages
      WHERE thread_id = ${threadId} AND created_at >= ${since}
        AND message_id GLOB ${`t4-${kind}:*`}`.pipe(Effect.map((rows) => rows[0]?.count ?? 0));

  const didWork = (rootId: ThreadId, since: string) =>
    sql<{ readonly found: number }>`
      ${tree(rootId)}
      SELECT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_turn_items
        WHERE thread_id IN (SELECT thread_id FROM tree)
          AND type IN ('file_change', 'command_execution') AND updated_at >= ${since}
      ) AS "found"`.pipe(Effect.map((rows) => rows[0]?.found === 1));

  const filesChanged = (rootId: ThreadId, since: string) =>
    sql<{ readonly count: number }>`
      ${tree(rootId)}
      SELECT COUNT(DISTINCT lower(replace(json_extract(payload_json, '$.fileName'), char(92), '/')))
        AS "count"
      FROM orchestration_v2_projection_turn_items
      WHERE type = 'file_change' AND status = 'completed' AND updated_at >= ${since}
        AND thread_id IN (SELECT thread_id FROM tree)`.pipe(
      Effect.map((rows) => rows[0]?.count ?? 0),
    );

  const lastAnswer = (threadId: ThreadId) =>
    sql<{ readonly text: string | null }>`
      SELECT substr(json_extract(payload_json, '$.text'), 1, 600) AS "text"
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ${threadId} AND role = 'assistant'
      ORDER BY created_at DESC LIMIT 1`.pipe(Effect.map((rows) => rows[0]?.text?.trim() ?? ""));

  const project = (projectId: ProjectId) =>
    sql<{ readonly title: string; readonly folder: string }>`
      SELECT title, workspace_root AS "folder" FROM projection_projects
      WHERE project_id = ${projectId}`.pipe(Effect.map((rows) => rows[0] ?? null));

  const agentUse = (since: string) => sql<{
    readonly instanceId: ProviderInstanceId;
    readonly model: string;
    readonly tokens: number;
    readonly turns: number;
  }>`
    SELECT json_extract(run.payload_json, '$.modelSelection.instanceId') AS "instanceId",
      json_extract(run.payload_json, '$.modelSelection.model') AS "model",
      SUM(COALESCE(json_extract(turn.payload_json, '$.turnTokenUsage.inputTokens'), 0) +
        COALESCE(json_extract(turn.payload_json, '$.turnTokenUsage.outputTokens'), 0)) AS "tokens",
      COUNT(DISTINCT run.run_id) AS "turns"
    FROM orchestration_v2_projection_provider_turns AS turn
    JOIN orchestration_v2_projection_run_attempts AS attempt
      ON attempt.attempt_id = turn.run_attempt_id
    JOIN orchestration_v2_projection_runs AS run ON run.run_id = attempt.run_id
    WHERE turn.completed_at >= ${since}
    GROUP BY 1, 2 HAVING "instanceId" IS NOT NULL AND "model" IS NOT NULL
    ORDER BY "tokens" DESC`;

  return {
    rootsWithWork,
    tasks,
    tokens,
    waitingThreads,
    lastStep,
    lastMessageAt,
    sameCalls,
    prompts,
    ownMessages,
    didWork,
    filesChanged,
    lastAnswer,
    project,
    agentUse,
  };
});

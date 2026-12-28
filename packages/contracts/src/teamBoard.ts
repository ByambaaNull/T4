import * as Schema from "effect/Schema";

import { CommandId, NodeId, ThreadId } from "./baseSchemas.ts";

const shortText = (length: number) => Schema.String.check(Schema.isMaxLength(length));
const TaskKey = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40));
const Helper = shortText(300).annotate({
  description: "The `model:` name from the team block, such as `model:codex/gpt-5.5`.",
});

export const TeamTaskInput = Schema.Struct({
  id: TaskKey.annotate({
    description: "Your own short id, such as T1. An ended task's id gives that work again.",
  }),
  title: shortText(200),
  helper: Helper,
  task: shortText(40_000).annotate({
    description: "What to do and what the helper must know. It sees nothing else of this chat.",
  }),
  files: Schema.optional(Schema.Array(shortText(500)).check(Schema.isMaxLength(100))).annotate({
    description: "Files or folders it may change, from the project folder. None: it only reads.",
  }),
  after: Schema.optional(Schema.Array(TaskKey).check(Schema.isMaxLength(20))).annotate({
    description: "Ids that must be done first. Their results go to this helper.",
  }),
  test: Schema.optional(
    Schema.Struct({
      helper: Helper,
      task: Schema.optional(shortText(8_000)).annotate({ description: "What to check." }),
    }),
  ).annotate({
    description: "Who tests the result. T4 sends the bugs back to the first helper itself.",
  }),
  easy: Schema.optional(Schema.Boolean).annotate({
    description: "Small and clear work: the model thinks less, where it can.",
  }),
});
export type TeamTaskInput = typeof TeamTaskInput.Type;

export const TeamTasksInput = Schema.Struct({
  tasks: Schema.optional(Schema.Array(TeamTaskInput).check(Schema.isMaxLength(40))),
  remove: Schema.optional(Schema.Array(TaskKey).check(Schema.isMaxLength(40))).annotate({
    description: "Ids to take off the board. A working one is not stopped: use `task_cancel`.",
  }),
});
export type TeamTasksInput = typeof TeamTasksInput.Type;

export const TeamTaskState = Schema.Literals([
  "waiting",
  "working",
  "testing",
  "done",
  "blocked",
  "failed",
  "stopped",
]);
export type TeamTaskState = typeof TeamTaskState.Type;

export const TeamTasksResult = Schema.Struct({
  tasks: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      state: TeamTaskState,
      note: Schema.optional(Schema.String),
      /** For `task_cancel` and `t3_thread_read`. */
      taskId: Schema.optional(NodeId),
      threadId: Schema.optional(ThreadId),
    }),
  ),
  next: Schema.String,
});
export type TeamTasksResult = typeof TeamTasksResult.Type;

/** One turn a helper takes for a task. */
export const TeamTaskTurn = Schema.Struct({
  kind: Schema.Literals(["build", "test"]),
  text: Schema.String,
  /** Saved before the turn starts, so a restart in between starts it once. */
  commandId: CommandId,
  taskId: Schema.NullOr(NodeId),
});
export type TeamTaskTurn = typeof TeamTaskTurn.Type;

export const StoredTeamTask = Schema.Struct({
  ...TeamTaskInput.fields,
  state: TeamTaskState,
  /** The helper working on it now, which can be the backup. */
  member: Schema.String,
  turn: Schema.NullOr(TeamTaskTurn),
  threadId: Schema.NullOr(ThreadId),
  testThreadId: Schema.NullOr(ThreadId),
  round: Schema.Int,
  result: Schema.NullOr(Schema.String),
  testResult: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  /** Files it changed that were not its own to change. */
  outside: Schema.Array(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  told: Schema.Boolean,
});
export type StoredTeamTask = typeof StoredTeamTask.Type;

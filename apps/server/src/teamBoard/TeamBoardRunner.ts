/**
 * Moves the tasks of a team on without its leader: starts each one as soon as its helper, its files
 * and the tasks before it are free, hands finished work to its tester and bugs back to its builder,
 * and speaks to the leader only when something needs it or everything ended. Every message a leader
 * reads costs it a whole turn, so this is where a team wins its time.
 */
import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import type {
  StoredTeamTask,
  TeamTaskInput,
  TeamTasksInput,
  TeamTasksResult,
} from "@t3tools/contracts/teamBoard";
import { filesOverlap, isOwnFile, readTeamReply, teamBlock, teamJob } from "@t3tools/shared/aiTeam";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import { type Board, hasEnded, isFree, TeamBoardError, TeamBoards } from "./TeamBoards.ts";

const FIX_ROUNDS = 2;
/** A chat that did more than this carries more old text than it saves reading. */
const MAX_WARM_TASKS = 4;
const MAX_RESULT = 6_000;
const MAX_HANDED_ON = 1_500;
const ENDED = new Set(["completed", "failed", "cancelled", "interrupted"]);

const BUILD_REPLY = {
  id: "",
  status: "done | blocked | failed",
  summary: "",
  filesChanged: [""],
  notChecked: [""],
  questions: [""],
  needs: { skills: [""], connections: [""] },
  learned: [
    {
      note: "a lasting fact about the project the next helper would have to find out",
      files: [""],
    },
  ],
};
const TEST_REPLY = {
  id: "",
  status: "done | blocked",
  summary: "",
  bugs: [{ file: "", line: 0, problem: "", steps: "" }],
  notChecked: [""],
};
const replyRule = (form: object) =>
  `End with only this JSON, and leave out every field that would be empty: ${JSON.stringify(form)}`;

const memberOf = (mention: string) => mention.trim().replace(/^model:/u, "");
const cut = (text: string, length: number) =>
  text.length <= length ? text : `${text.slice(0, length)}…`;
const summaryOf = (result: string | null) =>
  result === null ? "" : cut(readTeamReply(result)?.summary ?? result, MAX_HANDED_ON);

function buildText(task: StoredTeamTask, tasks: ReadonlyArray<StoredTeamTask>): string {
  const others = tasks
    .filter((other) => other.id !== task.id && !hasEnded(other))
    .flatMap((other) => other.files ?? []);
  const before = (task.after ?? []).flatMap((id) => {
    const done = tasks.find((other) => other.id === id);
    return done === undefined ? [] : [{ id, result: summaryOf(done.result) }];
  });
  return [
    "You are a helper in a team. Do only this task, and start no helpers of your own.",
    JSON.stringify({
      id: task.id,
      goal: task.task,
      ...(before.length === 0 ? {} : { doneBefore: before }),
      ...(task.files?.length ? { files: task.files } : {}),
      ...(others.length === 0 ? {} : { doNotTouch: [...new Set(others)] }),
    }),
    task.files?.length
      ? "Change only what is in `files`. Other AIs work on the rest at the same time, so a change there breaks their work: if you need one, say so in `questions`."
      : "Change no files.",
    "Use only the skills and connections the goal names, and the ones under [Knowledge] if you have any. If you cannot go on without another, end with `blocked` and name it in `needs`.",
    replyRule(BUILD_REPLY),
  ].join("\n");
}

const testText = (task: StoredTeamTask, again: boolean) =>
  [
    again
      ? "The bugs you found should be fixed now. Test again: first those bugs, then what the fix could have broken."
      : "You test another helper's work. Run it and its checks, and look for real bugs. Fix nothing, change no files, and start no helpers of your own.",
    JSON.stringify({
      id: task.id,
      ...(again ? {} : { goalOfTheWork: task.task }),
      ...(task.test?.task && !again ? { check: task.test.task } : {}),
      ...(task.files?.length ? { files: task.files } : {}),
      whatWasDone: summaryOf(task.result),
    }),
    "Report only what is broken or not as asked, not matters of taste.",
    replyRule(TEST_REPLY),
  ].join("\n");

const fixText = (task: StoredTeamTask) =>
  [
    `Your work on ${task.id} was tested and these bugs came back. Fix their causes. Never weaken, skip or delete a test to make it pass, and still change only your own files.`,
    cut(JSON.stringify(readTeamReply(task.testResult)?.bugs ?? task.testResult), MAX_RESULT),
    replyRule(BUILD_REPLY),
  ].join("\n");

const reportOf = (ended: ReadonlyArray<StoredTeamTask>) =>
  JSON.stringify(
    ended.map((task) => ({
      id: task.id,
      state: task.state,
      helper: task.member,
      ...(task.note === null ? {} : { note: task.note }),
      ...(task.result === null ? {} : { result: task.result }),
      ...(task.test === undefined || task.testResult === null
        ? {}
        : { testResult: task.testResult, fixRounds: task.round }),
      ...(task.outside.length === 0 ? {} : { changedOutsideItsFiles: task.outside }),
      ...(task.threadId === null ? {} : { threadId: task.threadId }),
    })),
  );

const newTask = (input: TeamTaskInput, before: StoredTeamTask | undefined): StoredTeamTask => ({
  ...input,
  state: "waiting",
  member: memberOf(input.helper),
  turn: null,
  // A chat that never gave a result takes no follow-up task.
  threadId:
    before !== undefined && before.result !== null && before.member === memberOf(input.helper)
      ? before.threadId
      : null,
  testThreadId:
    before !== undefined && before.testResult !== null && before.test?.helper === input.test?.helper
      ? before.testThreadId
      : null,
  round: 0,
  result: null,
  testResult: null,
  note: null,
  outside: [],
  startedAt: null,
  told: false,
});

/** Null when the tasks can all be started one day; else what is wrong with them. */
function planProblem(tasks: ReadonlyArray<StoredTeamTask>): string | null {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const task of tasks) {
    const missing = task.after?.find((id) => !byId.has(id));
    if (missing !== undefined) return `${task.id} waits for ${missing}, which is not on the board.`;
  }
  const passed = new Set<string>();
  let left = tasks;
  while (left.length > 0) {
    const next = left.filter((task) => !(task.after ?? []).every((id) => passed.has(id)));
    if (next.length === left.length)
      return `These tasks wait for each other: ${left.map(({ id }) => id).join(", ")}.`;
    for (const task of left) if (!next.includes(task)) passed.add(task.id);
    left = next;
  }
  return null;
}

/** A finished helper of the same agent that already read these files or did the work before. */
function warmThread(task: StoredTeamTask, tasks: ReadonlyArray<StoredTeamTask>): ThreadId | null {
  const usable = tasks.filter(
    (other) =>
      other.threadId !== null &&
      other.member === task.member &&
      other.state === "done" &&
      !tasks.some((busy) => busy.threadId === other.threadId && !hasEnded(busy)) &&
      tasks.filter((used) => used.threadId === other.threadId).length < MAX_WARM_TASKS &&
      (task.after?.includes(other.id) || filesOverlap(task.files ?? [], other.files ?? [])),
  );
  return usable.at(-1)?.threadId ?? null;
}

const fileIsFree = (task: StoredTeamTask, tasks: ReadonlyArray<StoredTeamTask>) =>
  !tasks.some(
    (other) =>
      other.id !== task.id &&
      (other.state === "working" || other.state === "testing") &&
      filesOverlap(task.files ?? [], other.files ?? []),
  );

export class TeamBoardRunner extends Context.Service<
  TeamBoardRunner,
  {
    /** Adds, gives again or removes tasks for a chat's leader, and starts what can start. */
    readonly plan: (
      chat: ThreadId,
      input: TeamTasksInput,
    ) => Effect.Effect<TeamTasksResult, OrchestratorMcpFailure | TeamBoardError>;
    /** Looks at a chat's tasks once and takes every step that is due. */
    readonly advance: (chat: ThreadId) => Effect.Effect<void>;
  }
>()("t3/teamBoard/TeamBoardRunner") {}

const make = Effect.gen(function* () {
  const boards = yield* TeamBoards;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
  const random = yield* SecureRandom.SecureRandom;
  const chatLock = yield* KeyedLock.make<ThreadId>();

  const fail = (detail: string) => (cause: unknown) => new TeamBoardError({ detail, cause });
  const newCommand = random.uuidV4().pipe(Effect.map((id) => CommandId.make(`t4-board:${id}`)));

  const patch = Effect.fnUntraced(function* (
    chat: ThreadId,
    id: string,
    change: Partial<StoredTeamTask>,
  ) {
    const board = boards.get(chat);
    if (board === undefined) return;
    yield* boards.set(chat, {
      ...board,
      tasks: board.tasks.map((task) => (task.id === id ? { ...task, ...change } : task)),
    });
  });

  const nextTurn = Effect.fnUntraced(function* (kind: "build" | "test", text: string) {
    return { kind, text, commandId: yield* newCommand, taskId: null };
  });

  const changedOutside = Effect.fnUntraced(function* (task: StoredTeamTask) {
    if (task.threadId === null) return [];
    const { turnItems } = yield* threads.getThreadRecords(task.threadId, ["turnItems"]);
    const since = Date.parse(task.startedAt ?? "") || 0;
    const files = turnItems.flatMap((item) =>
      item.type === "file_change" &&
      item.status === "completed" &&
      DateTime.toEpochMillis(item.updatedAt) >= since &&
      !isOwnFile(item.fileName, task.files ?? [])
        ? [item.fileName]
        : [],
    );
    return [...new Set(files)].slice(0, 10);
  });

  /** What follows from a turn that ended. */
  const settle = Effect.fnUntraced(function* (
    task: StoredTeamTask,
    ended: Pick<OrchestrationV2Subagent, "status" | "result">,
    backup: string | null,
  ): Effect.fn.Return<Partial<StoredTeamTask>, Effect.Error<ReturnType<typeof changedOutside>>> {
    const kind = task.turn!.kind;
    const result = cut(ended.result ?? "", MAX_RESULT);
    if (ended.status === "cancelled" || ended.status === "interrupted")
      return { state: "stopped", turn: null, note: "It was stopped before it finished." };
    if (ended.status === "failed") {
      if (kind === "build" && backup !== null && backup !== task.member)
        return {
          member: backup,
          threadId: null,
          turn: yield* nextTurn(
            "build",
            `The helper before you stopped in the middle of this task. Look at what is already done in the files, then finish it.\n${task.turn!.text}`,
          ),
        };
      return {
        state: "failed",
        turn: null,
        note: `The ${kind === "test" ? "tester" : "helper"} stopped with an error: ${cut(result, 400)}`,
      };
    }
    const reply = readTeamReply(result);
    if (kind === "build") {
      const outside = yield* changedOutside(task);
      const done = { result, outside };
      if (reply?.status === "blocked" || reply?.status === "failed")
        return { ...done, state: reply.status, turn: null };
      if (task.test === undefined) return { ...done, state: "done", turn: null };
      return {
        ...done,
        state: "testing",
        turn: yield* nextTurn("test", testText({ ...task, ...done }, task.testThreadId !== null)),
      };
    }
    const tested = { ...task, testResult: result };
    if (reply?.status === "blocked")
      return { testResult: result, state: "blocked", turn: null, note: "The tester is blocked." };
    if (reply === undefined || (reply.status !== "done" && !reply.bugs?.length))
      return {
        testResult: result,
        state: "done",
        turn: null,
        note: "The tester gave no clear answer. Read `testResult` before you trust this work.",
      };
    if (!reply.bugs?.length) return { testResult: result, state: "done", turn: null };
    if (task.round >= FIX_ROUNDS)
      return {
        testResult: result,
        state: "failed",
        turn: null,
        note: `The tester still finds bugs after ${FIX_ROUNDS} rounds of fixes.`,
      };
    return {
      testResult: result,
      state: "working",
      round: task.round + 1,
      turn: yield* nextTurn("build", fixText(tested)),
    };
  });

  /** True when the turn started, ended the task or changed it, so others may be able to go on. */
  const startTurn = Effect.fnUntraced(function* (chat: ThreadId, task: StoredTeamTask) {
    const turn = task.turn!;
    const isTest = turn.kind === "test";
    const threadId = isTest ? task.testThreadId : task.threadId;
    const start = (warm: ThreadId | null, commandId = turn.commandId) =>
      orchestrator.startHelper({
        chatId: chat,
        commandId,
        member: isTest ? memberOf(task.test!.helper) : task.member,
        title: isTest ? `Test: ${task.title}` : task.title,
        text: turn.text,
        easy: task.easy === true && !isTest && task.round === 0,
        threadId: warm,
      });
    const started = yield* start(threadId).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          // A message that did arrive is being worked on; a second helper would do it twice.
          if (threadId === null || (yield* threads.hasAcceptedReceipt(turn.commandId)))
            return yield* error;
          yield* Effect.logWarning("Couldn't go on in a helper's chat, so a new one starts.", {
            chat,
            error,
          });
          return yield* start(null, CommandId.make(`${turn.commandId}:new`));
        }),
      ),
      Effect.result,
    );
    if (started._tag === "Failure") {
      yield* patch(chat, task.id, { state: "blocked", turn: null, note: started.failure.message });
      return true;
    }
    if (started.success === "full") return false;
    const helper = started.success;
    yield* patch(chat, task.id, {
      turn: { ...turn, taskId: helper.taskId },
      ...(isTest ? { testThreadId: helper.threadId } : { threadId: helper.threadId }),
    });
    return true;
  });

  const tellLeader = Effect.fnUntraced(function* (chat: ThreadId, board: Board) {
    const ended = board.tasks.filter((task) => hasEnded(task) && !task.told);
    const isOver = !board.tasks.some(
      (task) => !hasEnded(task) && (task.state !== "waiting" || isFree(task, board.tasks)),
    );
    const needsLeader = ended.some(({ state }) => state === "blocked" || state === "failed");
    if (ended.length === 0 || (!isOver && !needsLeader)) return;
    const waiting = board.tasks.filter((task) => task.state === "waiting");
    const text = [
      isOver
        ? "The team's tasks ended. T4 already passed work between the helpers, so this is the end result."
        : "A team task needs you. The others go on meanwhile.",
      reportOf(ended),
      ...(needsLeader
        ? [
            "For a blocked or failed task, find out why, then give it again with `team_tasks` under the same id and a changed `task`, or do it yourself.",
          ]
        : []),
      ...(isOver && waiting.length > 0
        ? [
            `Still waiting for one of those: ${waiting.map(({ id }) => id).join(", ")}. Take them off the board if you do them yourself.`,
          ]
        : []),
      isOver && waiting.length === 0
        ? "Now read every changed line yourself, fix what is wrong, and tell the user the result."
        : "Then end your turn. T4 wakes you again.",
    ].join("\n");
    const id = yield* newCommand;
    yield* threads.sendToThread({
      projectId: board.projectId,
      commandId: id,
      threadId: chat,
      messageId: MessageId.make(id),
      text,
      attachments: [],
      mode: "auto",
      createdBy: "system",
      creationSource: "server",
    });
    const told = new Set(ended.map((task) => task.id));
    yield* boards.set(chat, {
      ...board,
      tasks: board.tasks.map((task) => (told.has(task.id) ? { ...task, told: true } : task)),
    });
  });

  const step = Effect.fn("TeamBoardRunner.step")(function* (chat: ThreadId) {
    const board = boards.get(chat);
    if (board === undefined || !boards.isActive(chat)) return;
    const shell = yield* threads.getThreadShell(chat);
    if (shell === null || shell.deletedAt !== null) return yield* boards.set(chat, null);
    const taskIds = board.tasks.flatMap(({ turn }) => (turn?.taskId ? [turn.taskId] : []));
    const { runs, subagents, messages } = yield* threads.getThreadRecords(
      chat,
      ["runs", "subagents", "messages"],
      { subagentIds: taskIds, messageRoles: ["user"] },
    );
    const block = messages
      .filter((message) => message.createdBy === "user")
      .map((message) => teamBlock(message.text))
      .findLast((found) => found !== null);
    const { backup } = teamJob(block ?? "");
    for (const task of board.tasks) {
      const taskId = task.turn?.taskId;
      if (!taskId) continue;
      const helper = subagents.find((entry) => entry.id === taskId);
      if (helper !== undefined && !ENDED.has(helper.status)) continue;
      // One that ran out of usage would go on by itself later, next to whoever took over.
      if (helper?.status === "failed" && helper.childThreadId !== null)
        yield* threads
          .dispatch({
            type: "thread.stop",
            commandId: CommandId.make(`t4-board-stop:${taskId}`),
            threadId: helper.childThreadId,
            reason: "T4 gave its task to someone else.",
          })
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("Couldn't stop a failed helper for good.", { chat, error }),
            ),
          );
      yield* patch(
        chat,
        task.id,
        yield* settle(task, helper ?? { status: "cancelled", result: null }, backup),
      );
    }

    const isStopped =
      shell.archivedAt !== null ||
      shell.latestRunStopRequested === true ||
      shell.status === "interrupted" ||
      shell.status === "cancelled" ||
      runs.find((run) => run.id === shell.latestRunId)?.delegatedCompletion?.disposition ===
        "stopped";
    if (isStopped) {
      // The user pressed Stop, so nothing may start by itself, now or after their next message.
      const now = boards.get(chat)!;
      return yield* boards.set(chat, {
        ...now,
        tasks: now.tasks.map((task) =>
          task.turn?.taskId
            ? task
            : { ...task, turn: null, state: hasEnded(task) ? task.state : "stopped", told: true },
        ),
      });
    }

    for (let moved = true; moved;) {
      moved = false;
      for (const { id } of boards.get(chat)!.tasks) {
        const { tasks } = boards.get(chat)!;
        const task = tasks.find((entry) => entry.id === id)!;
        if (hasEnded(task) || task.turn?.taskId) continue;
        if (task.turn === null) {
          if (!isFree(task, tasks) || !fileIsFree(task, tasks)) continue;
          yield* patch(chat, id, {
            state: "working",
            threadId: task.threadId ?? warmThread(task, tasks),
            turn: yield* nextTurn("build", buildText(task, tasks)),
            startedAt: DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis)),
          });
        }
        const ready = boards.get(chat)!.tasks.find((entry) => entry.id === id)!;
        if (yield* startTurn(chat, ready)) moved = true;
      }
    }
    yield* tellLeader(chat, boards.get(chat)!);
  });

  const advance: TeamBoardRunner["Service"]["advance"] = (chat) =>
    chatLock.withLock(
      chat,
      step(chat).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Couldn't move a team's tasks on.", { chat, error }),
        ),
      ),
    );

  const plan: TeamBoardRunner["Service"]["plan"] = Effect.fn("TeamBoardRunner.plan")(function* (
    chat,
    { tasks = [], remove = [] },
  ) {
    const shell = yield* threads
      .getThreadShell(chat)
      .pipe(Effect.mapError(fail("Couldn't read this chat.")));
    if (shell === null) return yield* new TeamBoardError({ detail: "This chat is gone." });
    const members = new Set(
      tasks.flatMap((task) => [
        memberOf(task.helper),
        ...(task.test ? [memberOf(task.test.helper)] : []),
      ]),
    );
    for (const member of members) yield* orchestrator.requireHelper(chat, member);
    yield* chatLock.withLock(
      chat,
      Effect.gen(function* () {
        const current = boards.get(chat)?.tasks ?? [];
        const busy = [...tasks.map(({ id }) => id), ...remove].find((id) =>
          current.some((task) => task.id === id && task.turn !== null),
        );
        if (busy !== undefined)
          return yield* new TeamBoardError({
            detail: `A helper works on ${busy} right now. Use a new id, or stop it first with task_cancel.`,
          });
        const added = new Set(tasks.map(({ id }) => id));
        if (added.size < tasks.length)
          return yield* new TeamBoardError({ detail: "Two of these tasks have the same id." });
        const next = [
          ...current.filter(({ id }) => !added.has(id) && !remove.includes(id)),
          ...tasks.map((task) =>
            newTask(
              task,
              current.find(({ id }) => id === task.id),
            ),
          ),
        ];
        const problem = planProblem(next);
        if (problem !== null) return yield* new TeamBoardError({ detail: problem });
        yield* boards.set(chat, { projectId: shell.projectId, tasks: next });
      }),
    );
    yield* advance(chat);
    const now = boards.get(chat)?.tasks ?? [];
    return {
      tasks: now.map((task) => {
        const threadId = task.state === "testing" ? task.testThreadId : task.threadId;
        return {
          id: task.id,
          state: task.state,
          ...(task.note === null ? {} : { note: task.note }),
          ...(task.turn?.taskId ? { taskId: task.turn.taskId } : {}),
          ...(threadId === null ? {} : { threadId }),
        };
      }),
      next: boards.isActive(chat)
        ? "T4 starts, tests and hands on the rest itself and wakes you with the result. Do not wait or poll: do your own part if you have one, then end your turn."
        : "Nothing is running.",
    };
  });

  yield* forkParked(
    Effect.forEach(boards.chats(), advance, { discard: true }).pipe(
      Effect.andThen(
        Stream.runForEach(threads.streamReactorEvents("lifecycle"), (event) =>
          event.type === "subagent.updated" &&
          ENDED.has(event.payload.status) &&
          boards.isActive(event.threadId)
            ? advance(event.threadId)
            : Effect.void,
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("The team boards stopped following their helpers.", { cause }),
      ),
    ),
  );
  // Room can free up in ways no event of this chat tells, such as a limit the user raises.
  yield* forkParked(
    Effect.suspend(() =>
      Effect.forEach(boards.chats().filter(boards.isActive), advance, { discard: true }),
    ).pipe(Effect.repeat(Schedule.spaced("20 seconds"))),
  );

  return TeamBoardRunner.of({ plan, advance });
});

export const layer = Layer.effect(TeamBoardRunner, make);

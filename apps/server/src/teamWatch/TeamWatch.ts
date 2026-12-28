/**
 * Watches the chats AIs work in. It feeds the big screen and the work report, and acts on the
 * rules a team block carries: hands a failed chat to the backup, stops helpers that hang or a job
 * that used up its tokens, runs the project's own checks until they pass, and tells the user's
 * phone. What it did before is read from the messages it sent, so a restart repeats nothing.
 */
import { CommandId, MessageId, type NodeId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { PhoneAlerts } from "@t3tools/contracts/settings";
import {
  TeamWatchError,
  type WatchChat,
  type WatchHelper,
  type WatchSnapshot,
  type WatchState,
  type WorkReport,
  type WorkReportInput,
} from "@t3tools/contracts/teamWatch";
import { isTeamWaiting, teamBlock, teamJob } from "@t3tools/shared/aiTeam";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { pickMostAvailable } from "@t3tools/shared/tokenBudgets";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as NightQueue from "../nightQueue/NightQueue.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as TeamBoards from "../teamBoard/TeamBoards.ts";
import * as ServerSettings from "../serverSettings.ts";
import { tokenBudgetUse } from "../usage/TokenBudgets.ts";
import { findProjectChecks, runProjectCommand } from "../workspace/projectCommands.ts";
import { activityOf, type HelperTask, type LastStep, makeReads } from "./WatchReads.ts";

const MINUTE = 60_000;
const PASS_EVERY_MS = 10_000;
const SHOW_ENDED_MS = 30 * MINUTE;
/** The longest silence of a healthy helper in real use was 7 minutes. */
const QUIET = { flag: 10 * MINUTE, stop: 30 * MINUTE };
/** A build or a long test prints nothing T4 can see until it ends. */
const QUIET_COMMAND = { flag: 30 * MINUTE, stop: 90 * MINUTE };
const SAME_CALLS = { flag: 12, stop: 30 };
/** Ticks further apart than this mean the computer slept, and silence meanwhile says nothing. */
const SLEEP_GAP_MS = 2 * MINUTE;
const SHORT_JOB_MS = MINUTE;
const MAX_REPORT_CHATS = 100;
const FAILURE_OUTPUT = 3000;

const RUNNING = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const isOpen = (task: HelperTask) =>
  task.status === "pending" || task.status === "running" || task.status === "waiting";
const STATE_ORDER: ReadonlyArray<WatchState> = [
  "needsYou",
  "stuck",
  "failed",
  "working",
  "checking",
  "stopped",
  "finished",
];

const fail = (detail: string) => (cause: unknown) => new TeamWatchError({ detail, cause });
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

interface Quiet {
  readonly flagged: boolean;
  readonly stop: boolean;
  readonly why: string;
}
const NOT_QUIET: Quiet = { flagged: false, stop: false, why: "" };

/** What a chat looks like now, with what only the watcher itself needs beside it. */
interface Look {
  readonly chat: WatchChat;
  readonly shell: OrchestrationV2ThreadShell;
  readonly block: string | null;
  readonly job: ReturnType<typeof teamJob>;
  readonly jobStartedAt: string;
  readonly promptAt: string;
  readonly planWaiting: boolean;
  readonly open: ReadonlyArray<HelperTask>;
  readonly quiet: ReadonlyMap<ThreadId, Quiet>;
}

type Checks = {
  readonly runId: string;
  readonly status: "running" | "passed" | "failed" | "none";
  readonly round: number;
};

export class TeamWatch extends Context.Service<
  TeamWatch,
  {
    /** Every chat that is being worked on or ended a moment ago, looked at again and again. */
    readonly live: Stream.Stream<WatchSnapshot, TeamWatchError>;
    readonly report: (input: WorkReportInput) => Effect.Effect<WorkReport, TeamWatchError>;
    readonly testAlert: Effect.Effect<void, TeamWatchError>;
    /** Looks at every working chat once and does what its rules ask. The scheduler calls it. */
    readonly pass: Effect.Effect<void, TeamWatchError>;
  }
>()("t3/teamWatch/TeamWatch") {}

export const make = Effect.fn("TeamWatch.make")(function* (chats: {
  /** Whether the night queue works on it, which finds its own next AI. */
  readonly isNightJob: (threadId: ThreadId) => Effect.Effect<boolean>;
  /** The tasks T4 hands out for its leader. */
  readonly boards: Pick<TeamBoards.TeamBoards["Service"], "get" | "isActive">;
  /** The folder a chat without a project really works in. */
  readonly workFolder: ThreadWorkspaceService.ThreadWorkspaceService["Service"]["workFolder"];
}) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const processes = yield* ProcessRunner.ProcessRunner;
  const http = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const sql = yield* SqlClient.SqlClient;
  const files = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const scope = yield* Effect.scope;
  const reads = yield* makeReads;

  const startedAt = yield* Clock.currentTimeMillis;
  let awakeSince = startedAt;
  let lastPass = 0;
  const checks = new Map<ThreadId, Checks>();
  const handedOver = new Set<string>();
  const stopped = new Set<NodeId>();
  /** Alerts seen once wait for the next pass, since T4 may be about to deal with it itself. */
  const seen = new Map<string, "once" | "done">();
  let firstPass = true;

  const settings = serverSettings.getSettings.pipe(
    Effect.mapError(fail("Couldn't read the settings.")),
  );

  const quietness = Effect.fnUntraced(function* (
    threadId: ThreadId,
    since: string | null,
    step: LastStep | null,
    now: number,
  ) {
    const messageAt = yield* reads.lastMessageAt(threadId);
    const last = Math.max(
      awakeSince,
      ...[since, step?.at, messageAt].flatMap((at) => (at ? [Date.parse(at)] : [])),
    );
    const limits =
      step?.type === "command_execution" && RUNNING.has(step.status) ? QUIET_COMMAND : QUIET;
    const quiet = now - last;
    if (quiet >= limits.flag)
      return {
        flagged: true,
        stop: quiet >= limits.stop,
        why: `it showed no work for ${Math.round(quiet / MINUTE)} minutes`,
      };
    const same = yield* reads.sameCalls(threadId, SAME_CALLS.stop);
    return same < SAME_CALLS.flag
      ? NOT_QUIET
      : {
          flagged: true,
          stop: same >= SAME_CALLS.stop,
          why: `it made the very same call ${same} times in a row`,
        };
  });

  const look = Effect.fn("TeamWatch.look")(function* (
    rootId: ThreadId,
    now: number,
    tokensSince?: string,
  ) {
    const shell = yield* threads.getThreadShell(rootId);
    if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) return null;
    const prompts = yield* reads.prompts(rootId);
    const promptAt = prompts.latestAt ?? DateTime.formatIso(shell.createdAt);
    const block = prompts.team === null ? null : teamBlock(prompts.team.text);
    const job = teamJob(block ?? "");
    const jobStartedAt = job.startedAt ?? prompts.team?.at ?? promptAt;
    const tasks = yield* reads.tasks(rootId);
    const open = tasks.filter(isOpen);
    const used = new Map(
      (yield* reads.tokens(rootId, tokensSince ?? jobStartedAt)).map((row) => [
        row.threadId,
        row.tokens,
      ]),
    );
    const waiting = new Set((yield* reads.waitingThreads(rootId)).map((row) => row.threadId));
    const asks = (pending: OrchestrationV2ThreadShell["pendingRuntimeRequest"]) =>
      pending !== null && pending.blocking !== false;
    const quiet = new Map<ThreadId, Quiet>();
    const planned = chats.boards.get(rootId)?.tasks ?? [];
    const helpers: Array<WatchHelper> = [];
    let needsThreadId = asks(shell.pendingRuntimeRequest) ? rootId : null;
    // A follow-up task reuses its helper's thread; the newest one says how that helper is doing.
    const newest = new Map(tasks.map((task) => [task.threadId, task]));
    for (const task of newest.values()) {
      const ended = task.completedAt === null ? now : Date.parse(task.completedAt);
      if (!isOpen(task) && (ended < now - SHOW_ENDED_MS || task.completedAt! < promptAt)) continue;
      const step = yield* reads.lastStep(task.threadId);
      let state: WatchState =
        task.status === "completed"
          ? "finished"
          : task.status === "failed"
            ? "failed"
            : isOpen(task)
              ? "working"
              : "stopped";
      if (isOpen(task)) {
        const needsUser =
          waiting.has(task.threadId) &&
          asks((yield* threads.getThreadShell(task.threadId))?.pendingRuntimeRequest ?? null);
        const leads = open.some((other) => other.parentThreadId === task.threadId);
        if (needsUser) {
          state = "needsYou";
          needsThreadId ??= task.threadId;
        } else if (!leads) {
          const found = yield* quietness(task.threadId, task.startedAt, step, now);
          quiet.set(task.threadId, found);
          if (found.flagged) state = "stuck";
        }
      }
      helpers.push({
        threadId: task.threadId,
        title: task.title.split("\n")[0]!.slice(0, 120),
        instanceId: task.instanceId,
        model: task.model,
        state,
        doing: state === "finished" || step === null ? null : activityOf(step),
        startedAt: task.startedAt,
        tokens: used.get(task.threadId) ?? 0,
      });
    }

    const ownStep = yield* reads.lastStep(rootId);
    const ownWork =
      RUNNING.has(shell.status) ||
      backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []);
    const working = ownWork || open.length > 0 || chats.boards.isActive(rootId);
    if (ownWork && open.length === 0 && needsThreadId === null)
      quiet.set(rootId, yield* quietness(rootId, promptAt, ownStep, now));
    const planWaiting =
      !working && shell.status === "completed" && block !== null && isTeamWaiting(block);
    if (planWaiting) needsThreadId ??= rootId;
    const check = checks.get(rootId);
    const checked = check !== undefined && check.runId === shell.latestRunId ? check : undefined;
    const ownState: WatchState | null = working
      ? "working"
      : shell.status === "completed"
        ? "finished"
        : shell.status === "failed"
          ? "failed"
          : shell.status === "idle"
            ? null
            : "stopped";
    if (ownState === null) return null;
    const state: WatchState =
      needsThreadId !== null
        ? "needsYou"
        : [...quiet.values()].some((entry) => entry.flagged)
          ? "stuck"
          : ownState === "finished" && checked?.status === "running"
            ? "checking"
            : ownState === "finished" && checked?.status === "failed"
              ? "failed"
              : ownState;
    const project = yield* reads.project(shell.projectId);
    return {
      chat: {
        threadId: rootId,
        projectId: shell.projectId,
        project: project?.title ?? null,
        title: shell.title,
        instanceId: shell.modelSelection.instanceId,
        model: shell.modelSelection.model,
        state,
        doing: !ownWork || ownStep === null ? null : activityOf(ownStep),
        startedAt: promptAt,
        endedAt: working ? null : DateTime.formatIso(shell.updatedAt),
        tokens: [...used.values()].reduce((total, tokens) => total + tokens, 0),
        tokenLimit: job.tokenLimit,
        needsThreadId,
        checks:
          job.fixRounds === null || checked === undefined
            ? null
            : { status: checked.status, round: checked.round, rounds: job.fixRounds },
        helpers,
        plan:
          planned.length === 0
            ? null
            : {
                done: planned.filter((task) => task.state === "done").length,
                total: planned.length,
                waiting: planned
                  .filter(({ state }) => state === "waiting")
                  .map(({ title }) => title),
              },
      },
      shell,
      block,
      job,
      jobStartedAt,
      promptAt,
      planWaiting,
      open,
      quiet,
    } satisfies Look;
  });

  const lookAtAll = Effect.fnUntraced(
    function* (since: number, now: number, tokensSince?: string) {
      const looks: Array<Look> = [];
      for (const rootId of (yield* reads.rootsWithWork(iso(since))).slice(-MAX_REPORT_CHATS)) {
        const found = yield* look(rootId, now, tokensSince);
        if (found !== null) looks.push(found);
      }
      return looks.sort(
        (a, b) => STATE_ORDER.indexOf(a.chat.state) - STATE_ORDER.indexOf(b.chat.state),
      );
    },
    Effect.mapError(fail("Couldn't read what the AIs are doing.")),
  );

  /** Speaks to the chat's AI. It is not the user's message, so it can never change the team. */
  const tell = Effect.fnUntraced(function* (
    { shell }: Look,
    kind: "backup" | "fix" | "limit" | "stuck",
    text: string,
    modelSelection?: ModelSelection,
  ) {
    const id = yield* random.uuidV4();
    yield* threads.sendToThread({
      projectId: shell.projectId,
      commandId: CommandId.make(`t4-${kind}:${id}`),
      threadId: shell.id,
      messageId: MessageId.make(`t4-${kind}:${id}`),
      text,
      attachments: [],
      ...(modelSelection === undefined ? {} : { modelSelection }),
      mode: "auto",
      createdBy: "system",
      creationSource: "server",
    });
  });

  const post = Effect.fnUntraced(function* (alerts: PhoneAlerts, title: string, message: string) {
    const server = alerts.server.trim().replace(/\/+$/u, "");
    if (!/^https?:\/\/[^\s/]+/iu.test(server) || !/^[\w-]{1,64}$/u.test(alerts.topic))
      return yield* new TeamWatchError({
        detail: "The phone alert address or topic is not valid.",
      });
    // Sent as JSON because headers cannot hold a title in every language.
    yield* HttpClientRequest.post(server).pipe(
      HttpClientRequest.bodyJsonUnsafe({ topic: alerts.topic, title, message }),
      http.execute,
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.timeout("15 seconds"),
      Effect.scoped,
      Effect.mapError(fail("Couldn't reach the phone alert service.")),
    );
  });

  const alertText = ({ chat, job }: Look): string | null => {
    switch (chat.state) {
      case "needsYou":
        return "An AI needs you";
      case "stuck":
        return "An AI looks stuck";
      case "failed":
        return chat.checks?.status === "failed"
          ? `Tests still fail after ${chat.checks.rounds} rounds`
          : "The work stopped with an error";
      case "finished": {
        // Its checks have not started yet.
        if (job.fixRounds !== null && chat.checks === null) return null;
        const took = Date.parse(chat.endedAt ?? "") - Date.parse(chat.startedAt ?? "");
        if (!(took >= SHORT_JOB_MS)) return null;
        return chat.checks?.status === "passed" ? "Finished, and the tests pass" : "Finished";
      }
      default:
        return null;
    }
  };

  const alert = Effect.fn("TeamWatch.alert")(function* (looks: ReadonlyArray<Look>) {
    const { phoneAlerts } = yield* settings;
    const current = new Set<string>();
    for (const entry of looks) {
      const text = alertText(entry);
      if (text === null) continue;
      const { chat, shell } = entry;
      const key = `${chat.threadId}:${chat.state}:${shell.latestRunId ?? ""}:${chat.needsThreadId ?? ""}`;
      current.add(key);
      // What was already so when T4 opened is not news.
      if (firstPass) seen.set(key, "done");
      const before = seen.get(key);
      if (before === "done") continue;
      if (before === undefined) {
        seen.set(key, "once");
        continue;
      }
      seen.set(key, "done");
      if (!phoneAlerts.enabled) continue;
      yield* post(phoneAlerts, text, chat.title).pipe(
        Effect.catch((error) => Effect.logWarning("Couldn't send a phone alert.", { error })),
        Effect.forkIn(scope),
      );
    }
    for (const key of seen.keys()) if (!current.has(key)) seen.delete(key);
    firstPass = false;
  });

  const handOver = Effect.fn("TeamWatch.handOver")(function* (entry: Look, now: number) {
    const { shell, job } = entry;
    const runId = shell.latestRunId;
    if (job.backup === null || shell.status !== "failed" || entry.open.length > 0) return;
    if (runId === null || handedOver.has(runId)) return;
    // An error from before T4 opened is old news to the user, who may have moved on.
    if (DateTime.toEpochMillis(shell.updatedAt) < startedAt) return;
    const slash = job.backup.indexOf("/");
    const backup: ModelSelection = {
      instanceId: ProviderInstanceId.make(job.backup.slice(0, slash)),
      model: job.backup.slice(slash + 1),
    };
    if (
      backup.instanceId === shell.modelSelection.instanceId &&
      backup.model === shell.modelSelection.model
    )
      return;
    if (yield* chats.isNightJob(shell.id)) return;
    const all = yield* providers.getProviders;
    const { tokenBudgets, providerModelPreferences } = yield* settings;
    const provider = all.find((item) => item.instanceId === backup.instanceId);
    const isReady =
      provider !== undefined &&
      provider.enabled &&
      provider.installed &&
      provider.auth.status !== "unauthenticated" &&
      !providerModelPreferences?.[backup.instanceId]?.hiddenModels.includes(backup.model);
    if (!isReady) return;
    const budgets = yield* tokenBudgetUse(tokenBudgets).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    );
    if (pickMostAvailable({ candidates: [backup], providers: all, budgets, now }) === null) return;
    handedOver.add(runId);
    yield* tell(
      entry,
      "backup",
      "The AI before you ran out of usage or stopped with an error, so you, the backup, take over this chat now. Look at what is already done here and in the files, check which tasks are finished, then carry on with the user's last request. The newest team block still applies: its helpers now work for you.",
      backup,
    );
  });

  const holdToLimit = Effect.fn("TeamWatch.holdToLimit")(function* (entry: Look) {
    const { chat, job, shell } = entry;
    if (job.tokenLimit === null || chat.tokens < job.tokenLimit) return;
    const isWorking = RUNNING.has(shell.status) || entry.open.length > 0;
    if (!isWorking || (yield* reads.ownMessages(shell.id, "limit", entry.jobStartedAt)) > 0) return;
    const reason = "This job reached the token limit the user set.";
    yield* threads.stopDelegatedTasks({
      threadId: shell.id,
      commandId: CommandId.make(`t4-limit-stop:${yield* random.uuidV4()}`),
      reason,
    });
    yield* tell(
      entry,
      "limit",
      `${reason} It used ${chat.tokens} of ${job.tokenLimit} tokens, so T4 stopped the helpers and refuses new ones. Leave the work in a state that runs, start nothing new, and tell the user in a few words what is done and what is left.`,
    );
  });

  const stopStuck = Effect.fn("TeamWatch.stopStuck")(function* (entry: Look) {
    if (entry.block === null) return;
    for (const task of entry.open) {
      const found = entry.quiet.get(task.threadId);
      if (found?.stop !== true || stopped.has(task.id)) continue;
      stopped.add(task.id);
      yield* threads.dispatch({
        type: "thread.stop",
        commandId: CommandId.make(`t4-stuck-stop:${yield* random.uuidV4()}`),
        threadId: task.threadId,
        reason: `T4 stopped it because ${found.why}.`,
      });
      yield* tell(
        entry,
        "stuck",
        `T4 stopped the helper working on "${task.title.split("\n")[0]!.slice(0, 120)}" because ${found.why}. See what it already did, then give the rest to ${entry.job.backup === null ? "another helper or do it yourself" : "the backup"}. Do not send the same task again unchanged.`,
      );
    }
  });

  const runChecks = Effect.fn("TeamWatch.runChecks")(function* (
    entry: Look,
    runId: string,
    round: number,
    rounds: number,
  ) {
    const { shell } = entry;
    const set = (status: Checks["status"]) => checks.set(shell.id, { runId, status, round });
    const project = yield* reads.project(shell.projectId);
    const folder =
      (yield* chats.workFolder(shell.id)) ?? shell.worktreePath ?? project?.folder ?? null;
    const commands = folder === null ? [] : yield* findProjectChecks(folder);
    if (commands.length === 0) return set("none");
    const failures: Array<string> = [];
    for (const { folder: cwd, command } of commands) {
      const result = yield* runProjectCommand(cwd, command);
      if (result.status === "passed") continue;
      const how = result.status === "timed-out" ? "did not end within 5 minutes" : "failed";
      failures.push(
        `\`${command}\` in ${cwd} ${how}:\n~~~\n${result.output.slice(-FAILURE_OUTPUT).replaceAll("~~~", "")}\n~~~`,
      );
    }
    // Someone went on in this chat meanwhile, so this says nothing about how it is now.
    const latest = yield* threads.getThreadShell(shell.id);
    if (latest === null || latest.latestRunId !== runId || latest.status !== "completed")
      return void checks.delete(shell.id);
    if (failures.length === 0) return set("passed");
    set("failed");
    if (round >= rounds) return;
    yield* tell(
      entry,
      "fix",
      `T4 ran the project's own checks after your work, and ${failures.length} of ${commands.length} did not pass. This is fix round ${round + 1} of ${rounds}. Find and fix the cause. Never weaken, skip or delete a test to make it pass. If something outside the project is missing, such as a service or a key, say so and stop.\n\n${failures.slice(0, 3).join("\n\n")}`,
    );
  });

  const keepFixing = Effect.fn("TeamWatch.keepFixing")(function* (entry: Look) {
    const { chat, job, shell, promptAt } = entry;
    const runId = shell.latestRunId;
    if (job.fixRounds === null || chat.state !== "finished" || runId === null) return;
    if (checks.get(shell.id)?.runId === runId) return;
    if (DateTime.toEpochMillis(shell.updatedAt) < startedAt) return;
    const round = yield* reads.ownMessages(shell.id, "fix", promptAt);
    if (round === 0 && !(yield* reads.didWork(shell.id, promptAt))) return;
    checks.set(shell.id, { runId, status: "running", round });
    // The checks cost no tokens, but sending back what failed does.
    const spent = job.tokenLimit !== null && chat.tokens >= job.tokenLimit;
    yield* runChecks(entry, runId, round, spent ? round : job.fixRounds).pipe(
      Effect.provide(files),
      Effect.provideService(ProcessRunner.ProcessRunner, processes),
      Effect.catch((error) =>
        Effect.logWarning("Couldn't run the project's checks.", { threadId: shell.id, error }).pipe(
          Effect.andThen(Effect.sync(() => checks.set(shell.id, { runId, status: "none", round }))),
        ),
      ),
      Effect.forkIn(scope),
    );
  });

  const pass = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (lastPass !== 0 && now - lastPass > SLEEP_GAP_MS) awakeSince = now;
    lastPass = now;
    const looks = yield* lookAtAll(now - SHOW_ENDED_MS, now);
    for (const entry of looks) {
      // One chat's trouble must not leave the others unwatched.
      yield* handOver(entry, now).pipe(
        Effect.andThen(holdToLimit(entry)),
        Effect.andThen(stopStuck(entry)),
        Effect.andThen(keepFixing(entry)),
        Effect.catch((error) =>
          Effect.logWarning("Couldn't follow a chat's team rules.", {
            threadId: entry.shell.id,
            error,
          }),
        ),
      );
    }
    yield* alert(looks);
  }).pipe(Effect.withSpan("TeamWatch.pass"));

  const live = Stream.fromEffectSchedule(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const looks = yield* lookAtAll(now - SHOW_ENDED_MS, now);
      return { chats: looks.map((entry) => entry.chat) };
    }),
    Schedule.spaced("3 seconds"),
  ).pipe(Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)));

  const report: TeamWatch["Service"]["report"] = Effect.fn("TeamWatch.report")(
    function* ({ since }) {
      const from = Date.parse(since);
      if (Number.isNaN(from))
        return yield* new TeamWatchError({ detail: "The report needs a start time." });
      const now = yield* Clock.currentTimeMillis;
      const start = iso(from);
      const looks = yield* lookAtAll(from, now, start);
      const chats = yield* Effect.forEach(looks, ({ chat }) =>
        Effect.all({
          filesChanged: reads.filesChanged(chat.threadId, start),
          summary: reads.lastAnswer(chat.threadId),
        }).pipe(Effect.map((more) => ({ ...chat, ...more }))),
      );
      return { chats, agents: yield* reads.agentUse(start) };
    },
    Effect.mapError((error) =>
      error._tag === "TeamWatchError" ? error : fail("Couldn't put the report together.")(error),
    ),
  );

  const testAlert = settings.pipe(
    Effect.flatMap(({ phoneAlerts }) =>
      post(phoneAlerts, "T4 can reach this phone", "You will hear from here when an AI needs you."),
    ),
  );

  return TeamWatch.of({ live, report, testAlert, pass });
});

export const layer = Layer.effect(
  TeamWatch,
  Effect.gen(function* () {
    const nightQueue = yield* NightQueue.NightQueue;
    const { workFolder } = yield* ThreadWorkspaceService.ThreadWorkspaceService;
    const boards = yield* TeamBoards.TeamBoards;
    const watch = yield* make({
      boards,
      isNightJob: (threadId) =>
        Stream.runHead(nightQueue.changes).pipe(
          Effect.map(
            (queue) =>
              Option.getOrUndefined(queue)?.jobs.some(
                (job) => job.id === threadId && job.status === "working",
              ) ?? false,
          ),
        ),
      workFolder,
    });
    const scheduler = yield* Scheduler.Scheduler;
    let next = 0;
    yield* scheduler.register(
      "team-watch",
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        if (now < next) return;
        next = now + PASS_EVERY_MS;
        yield* watch.pass;
      }),
    );
    return watch;
  }),
);

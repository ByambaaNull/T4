/**
 * Works through a list of jobs while the user is away, one at a time, each in its own chat. When
 * an agent runs out of tokens or fails, another allowed agent carries on in the same chat. The
 * list is a file rather than a table, so this fork adds no database migration of its own.
 */
import { CommandId, MessageId, ThreadId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type AddNightJobInput,
  type NightJob,
  NightQueue as NightQueueState,
  NightQueueError,
  type SetNightQueueInput,
} from "@t3tools/contracts/nightQueue";
import { teamMember } from "@t3tools/shared/aiTeam";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@t3tools/shared/orchestrationV2ThreadError";
import { pickMostAvailable } from "@t3tools/shared/tokenBudgets";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TeamBoards from "../teamBoard/TeamBoards.ts";
import { tokenBudgetUse } from "../usage/TokenBudgets.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

const HOUR_MS = 3_600_000;
const MAX_TRIES = 5;
const MAX_JOBS = 100;
const NOTE_LENGTH = 600;
/** How long an agent rests after a limit it gives no reset time for, and after any other error. */
const LIMIT_REST_MS = 30 * 60_000;
const ERROR_REST_MS = 2 * 60_000;
/** An agent that shows no run for this long never started. */
const START_GRACE_MS = 10 * 60_000;
const ACTIVE = new Set(["preparing", "queued", "starting", "running", "waiting"]);

const NIGHT_RULES = `[Night job]
The user is away and cannot answer, so do not ask questions and do not wait for approval. When something is unclear, take the safest choice and go on.
Work only inside this folder. Do not buy, publish, deploy, push, message or email anything, do not delete or change files outside this folder, and do not change settings of the computer or any account. Never write passwords or keys into files.
Check your work by running it. Leave nothing running when you finish.
End with a short report in plain words: what you made, how you checked it, what you decided yourself, and what is not finished.`;
const CARRY_ON =
  "The agent before you stopped before the job was finished. Look at what is already done in this folder and in this chat, then finish the job. The night job rules above still apply.";

const TEAM_RULES =
  "These rules are for your helpers too: copy them into `rules` of every task you give. Do not ask the user for another agent. If a helper fails or does not finish, do its part yourself.";
const TEAM_CARRY_ON =
  "You lead the team of this chat now, and only the helpers its team block names may work. Before you give out work, check which tasks are finished and which are still running, so nothing is done twice.";

const EMPTY: NightQueueState = {
  mode: "off",
  hoursPerJob: 3,
  waitingForAgent: false,
  jobs: [],
};
const StoredQueue = Schema.fromJsonString(NightQueueState);
const decodeQueue = Schema.decodeUnknownEffect(StoredQueue);
const encodeQueue = Schema.encodeEffect(StoredQueue);

const fail = (message: string, cause?: unknown) =>
  new NightQueueError({ message, ...(cause === undefined ? {} : { cause }) });
const memberOf = (agent: ModelSelection) => teamMember(agent.instanceId, agent.model);
const titleOf = (text: string) => {
  const line = text.trim().split("\n")[0]!.trim();
  return line.length > 60 ? `${line.slice(0, 57)}…` : line;
};

export class NightQueue extends Context.Service<
  NightQueue,
  {
    readonly changes: Stream.Stream<NightQueueState>;
    readonly add: (input: AddNightJobInput) => Effect.Effect<void, NightQueueError>;
    /** Turning it off also stops the job being worked on. */
    readonly set: (input: SetNightQueueInput) => Effect.Effect<void, NightQueueError>;
    readonly retry: (id: ThreadId) => Effect.Effect<void, NightQueueError>;
    /** Takes a job off the list. Its chat and files stay. */
    readonly remove: (id: ThreadId) => Effect.Effect<void, NightQueueError>;
    /** Brings a finished job's work from its own copy into the project. */
    readonly keep: (id: ThreadId) => Effect.Effect<void, NightQueueError>;
    /** Looks at the current job once and starts the next step. The scheduler calls it. */
    readonly tick: Effect.Effect<void, NightQueueError>;
  }
>()("t3/nightQueue/NightQueue") {}

export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const random = yield* SecureRandom.SecureRandom;
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const boards = yield* TeamBoards.TeamBoards;
  const file = path.join(config.stateDir, "night-queue.json");
  const lock = yield* Semaphore.make(1);

  const load = Effect.gen(function* () {
    if (!(yield* fs.exists(file))) return EMPTY;
    return yield* fs.readFileString(file).pipe(Effect.flatMap(decodeQueue));
  }).pipe(
    Effect.catch((cause) =>
      // Moved aside, or the next change would overwrite a list the user may want back.
      Effect.logWarning("Couldn't read the night queue, so it starts empty.", { file, cause }).pipe(
        Effect.andThen(fs.rename(file, `${file}.unreadable`)),
        Effect.catch((error) => Effect.logWarning("Couldn't move the night queue file.", error)),
        Effect.as(EMPTY),
      ),
    ),
  );
  const ref = yield* SubscriptionRef.make(yield* load);

  const save = Effect.fn("NightQueue.save")(function* (next: NightQueueState) {
    yield* encodeQueue(next).pipe(
      Effect.flatMap((contents) => writeFileStringAtomically({ filePath: file, contents })),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError((cause) => fail("Couldn't save the night queue.", cause)),
    );
    yield* SubscriptionRef.set(ref, next);
  });
  const patch = Effect.fn("NightQueue.patch")(function* (change: Partial<NightQueueState>) {
    yield* save({ ...(yield* SubscriptionRef.get(ref)), ...change });
  });
  const patchJob = Effect.fn("NightQueue.patchJob")(function* (
    id: ThreadId,
    change: Partial<NightJob>,
    queue: Partial<NightQueueState> = {},
  ) {
    const { jobs } = yield* SubscriptionRef.get(ref);
    yield* patch({
      ...queue,
      jobs: jobs.map((job) => (job.id === id ? { ...job, ...change } : job)),
    });
  });
  const findJob = Effect.fn("NightQueue.findJob")(function* (id: ThreadId) {
    const job = (yield* SubscriptionRef.get(ref)).jobs.find((entry) => entry.id === id);
    return job ?? (yield* fail("That job isn't in the queue any more."));
  });
  const waitForAgent = Effect.gen(function* () {
    const { waitingForAgent } = yield* SubscriptionRef.get(ref);
    if (!waitingForAgent) yield* patch({ waitingForAgent: true });
  });
  const newId = random
    .uuidV4()
    .pipe(Effect.mapError((cause) => fail("Couldn't make an id.", cause)));

  const pick = Effect.fn("NightQueue.pick")(function* (job: NightJob, now: number) {
    const { tokenBudgets } = yield* serverSettings.getSettings.pipe(
      Effect.mapError((cause) => fail("Couldn't read the settings.", cause)),
    );
    const budgets = yield* tokenBudgetUse(tokenBudgets).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError((cause) => fail("Couldn't count today's tokens.", cause)),
    );
    const all = yield* providers.getProviders;
    const ready = new Set(
      all.flatMap((provider) =>
        provider.enabled && provider.installed && provider.auth.status !== "unauthenticated"
          ? [provider.instanceId]
          : [],
      ),
    );
    const candidates = job.agents.filter(
      (agent) => ready.has(agent.instanceId) && (job.restingUntil[memberOf(agent)] ?? 0) <= now,
    );
    const best = (options: ReadonlyArray<ModelSelection>) =>
      pickMostAvailable({ candidates: options, providers: all, budgets, now });
    return job.team
      ? (candidates.find((agent) => best([agent]) !== null) ?? null)
      : best(candidates);
  });

  const stopChat = Effect.fn("NightQueue.stopChat")(function* (job: NightJob, reason: string) {
    if (!job.launched) return;
    yield* threads
      .dispatch({
        type: "thread.stop",
        commandId: CommandId.make(`night-stop:${yield* newId}`),
        threadId: job.id,
        reason,
      })
      .pipe(Effect.mapError((cause) => fail("Couldn't stop the job's chat.", cause)));
  });

  /** An agent could not go on: it rests, and the job waits for the next one or gives up. */
  const setBack = Effect.fn("NightQueue.setBack")(function* (
    job: NightJob,
    input: {
      readonly note: string;
      readonly restUntil: number;
      readonly counts: boolean;
      readonly now: number;
      readonly runId?: string | null;
    },
  ) {
    const tries = job.tries + (input.counts ? 1 : 0);
    const gaveUp = tries >= MAX_TRIES;
    yield* patchJob(job.id, {
      tries,
      note: input.note.slice(0, NOTE_LENGTH),
      judgedRunId: input.runId ?? job.judgedRunId,
      resume: job.launched && !gaveUp,
      agentStartedAt: null,
      restingUntil:
        job.current === null
          ? job.restingUntil
          : { ...job.restingUntil, [memberOf(job.current)]: input.restUntil },
      ...(gaveUp ? { status: "failed" as const, endedAt: input.now } : {}),
    });
  });

  const launch = Effect.fn("NightQueue.launch")(function* (
    job: NightJob,
    agent: ModelSelection,
    now: number,
  ) {
    const started: NightJob = {
      ...job,
      status: "working",
      current: agent,
      startedAt: job.startedAt ?? now,
      agentStartedAt: now,
    };
    yield* patchJob(job.id, started, { waitingForAgent: false });
    const result = yield* Effect.gen(function* () {
      let baseRef = "HEAD";
      if (job.separateCopy) {
        const project = Option.getOrUndefined(yield* projects.getById(job.projectId));
        if (project === undefined) return yield* fail("The project was removed.");
        baseRef = (yield* git.readCurrentBranch(project.workspaceRoot)) ?? "HEAD";
      }
      yield* threadLaunch.launch({
        commandId: CommandId.make(`night-launch:${job.id}:${job.tries}`),
        threadId: job.id,
        projectId: job.projectId,
        title: titleOf(job.text),
        titleRenamed: true,
        modelSelection: agent,
        runtimeMode: "full-access",
        interactionMode: "default",
        workspaceStrategy: job.separateCopy ? { type: "worktree", baseRef } : { type: "root" },
        initialMessage: {
          messageId: MessageId.make(`night:${job.id}`),
          text: [job.text, NIGHT_RULES, ...(job.team ? [TEAM_RULES] : [])].join("\n\n"),
          attachments: [],
        },
        createdBy: "user",
        creationSource: "server",
      });
    }).pipe(Effect.result);
    if (result._tag === "Success") return yield* patchJob(job.id, { launched: true });
    yield* setBack(started, {
      note: `Couldn't start: ${result.failure.message}`,
      restUntil: now + ERROR_REST_MS,
      counts: true,
      now,
    });
  });

  const carryOn = Effect.fn("NightQueue.carryOn")(function* (
    job: NightJob,
    agent: ModelSelection,
    now: number,
  ) {
    const started: NightJob = { ...job, current: agent, agentStartedAt: now, resume: false };
    const sent = yield* threads
      .sendToThread({
        projectId: job.projectId,
        commandId: CommandId.make(`night-carry-on:${yield* newId}`),
        threadId: job.id,
        messageId: MessageId.make(`night:${yield* newId}`),
        text: job.team ? `${CARRY_ON}\n\n${TEAM_CARRY_ON}` : CARRY_ON,
        attachments: [],
        modelSelection: agent,
        mode: "auto",
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(Effect.result);
    if (sent._tag === "Success")
      return yield* patchJob(job.id, started, { waitingForAgent: false });
    yield* setBack(started, {
      note: `Couldn't carry on: ${sent.failure.message}`,
      restUntil: now + ERROR_REST_MS,
      counts: true,
      now,
    });
  });

  /** The leader's turn can end while helpers work: their results wake it for another one. */
  const awaitsHelpers = Effect.fn("NightQueue.awaitsHelpers")(function* (job: NightJob) {
    const { timedOut } = yield* threads
      .waitForThread({
        projectId: job.projectId,
        threadId: job.id,
        timeoutMs: 1,
        untilDelegatedWorkSettled: true,
      })
      .pipe(Effect.mapError((cause) => fail("Couldn't read the helpers' work.", cause)));
    return timedOut;
  });

  const watch = Effect.fn("NightQueue.watch")(function* (
    job: NightJob,
    hoursPerJob: number,
    now: number,
  ) {
    const shell = yield* threads
      .getThreadShell(job.id)
      .pipe(Effect.mapError((cause) => fail("Couldn't read the job's chat.", cause)));
    if (!job.launched) {
      // The chat can exist already: the server stopped, or failed, right after making it.
      if (shell !== null) return yield* patchJob(job.id, { launched: true, resume: false });
      const agent = yield* pick(job, now);
      return agent === null ? yield* waitForAgent : yield* launch(job, agent, now);
    }
    const end = (status: NightJob["status"], note: string | null) =>
      patchJob(job.id, { status, note, endedAt: now, resume: false }, { waitingForAgent: false });
    if (shell === null || shell.deletedAt !== null)
      return yield* end("stopped", "Its chat was deleted.");

    if (shell.pendingRuntimeRequest !== null && shell.pendingRuntimeRequest.blocking !== false)
      return yield* end("needsYou", "It needs an answer from you. Open the chat to answer.");
    const active =
      ACTIVE.has(shell.status) ||
      backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []) ||
      (shell.status === "completed" && (boards.isActive(job.id) || (yield* awaitsHelpers(job))));
    if (active) {
      // T4 may resume a limited chat itself once the limit resets.
      if (job.resume)
        return yield* patchJob(
          job.id,
          { resume: false, agentStartedAt: now },
          { waitingForAgent: false },
        );
      if (now - (job.agentStartedAt ?? now) < hoursPerJob * HOUR_MS) return;
      yield* stopChat(job, "The night job reached its time limit.");
      return yield* end("stopped", `It reached the limit of ${hoursPerJob} hours.`);
    }
    if (job.resume) {
      const agent = yield* pick(job, now);
      return agent === null ? yield* waitForAgent : yield* carryOn(job, agent, now);
    }
    // No run yet, or still the one judged before the agent was told to carry on.
    const noNewRun =
      shell.status === "idle" ||
      (shell.latestRunId !== null && shell.latestRunId === job.judgedRunId);
    if (noNewRun && now - (job.agentStartedAt ?? 0) < START_GRACE_MS) return;
    if (!noNewRun && shell.status === "completed") {
      const { messages } = yield* threads
        .getProjectThreadRecords({ projectId: job.projectId, threadId: job.id }, ["messages"], {
          messageRoles: ["assistant"],
          recentMessageLimit: 1,
        })
        .pipe(Effect.mapError((cause) => fail("Couldn't read the job's report.", cause)));
      return yield* end("done", messages.at(-1)?.text.slice(0, NOTE_LENGTH) || null);
    }
    if (!noNewRun && shell.status !== "failed" && shell.latestRunStopRequested === true)
      return yield* end("stopped", "You stopped it in its chat.");

    const { runs, turnItems } = yield* threads
      .getProjectThreadRecords({ projectId: job.projectId, threadId: job.id }, [
        "runs",
        "turnItems",
      ])
      .pipe(Effect.mapError((cause) => fail("Couldn't read the job's chat.", cause)));
    const failure = latestRootProviderFailure(latestExecutedRun(runs), turnItems);
    const limited = failure?.class === "usage_limit";
    const reset = failure?.resetAt ? Date.parse(failure.resetAt) : Number.NaN;
    yield* setBack(job, {
      note: failure?.message ?? "It stopped before it was finished.",
      restUntil: limited ? (reset > now ? reset : now + LIMIT_REST_MS) : now + ERROR_REST_MS,
      // Running out of tokens is expected overnight and never uses up the job's tries.
      counts: !limited,
      now,
      runId: shell.latestRunId,
    });
  });

  const tick = Effect.gen(function* () {
    const { jobs, mode, hoursPerJob } = yield* SubscriptionRef.get(ref);
    const now = yield* Clock.currentTimeMillis;
    const working = jobs.find((job) => job.status === "working");
    if (working !== undefined) return yield* watch(working, hoursPerJob, now);
    if (mode === "off") return;
    const next = jobs.find((job) => job.status === "waiting");
    if (next === undefined) {
      if (mode === "untilEmpty") yield* patch({ mode: "off", waitingForAgent: false });
      return;
    }
    const agent = yield* pick(next, now);
    if (agent !== null) return yield* launch(next, agent, now);
    yield* waitForAgent;
  }).pipe(lock.withPermits(1), Effect.withSpan("NightQueue.tick"));

  const add: NightQueue["Service"]["add"] = Effect.fn("NightQueue.add")(function* (input) {
    let projectId: ProjectId;
    let separateCopy = false;
    if (input.projectId === null)
      projectId = yield* folders.ensureScratchProject.pipe(
        Effect.map((scratch) => scratch.projectId),
        Effect.mapError((cause) => fail("Couldn't make a folder for the job.", cause)),
      );
    else {
      projectId = input.projectId;
      if (!(yield* folders.isScratchProject(projectId))) {
        if (yield* threadLaunch.isNonGitProject(projectId))
          return yield* fail(
            "This project doesn't use Git, so the job can't get its own safe copy. Set up Git for it, or pick No project.",
          );
        separateCopy = true;
      }
    }
    const { jobs } = yield* SubscriptionRef.get(ref);
    if (jobs.length >= MAX_JOBS)
      return yield* fail("The queue is full. Remove some finished jobs first.");
    yield* patch({
      jobs: [
        ...jobs,
        {
          id: ThreadId.make(yield* newId),
          projectId,
          text: input.text,
          agents: input.agents,
          team: input.team ?? false,
          status: "waiting",
          current: null,
          launched: false,
          resume: false,
          judgedRunId: null,
          tries: 0,
          restingUntil: {},
          startedAt: null,
          agentStartedAt: null,
          endedAt: null,
          note: null,
          separateCopy,
          kept: false,
        },
      ],
    });
  }, lock.withPermits(1));

  const set: NightQueue["Service"]["set"] = Effect.fn("NightQueue.set")(function* (input) {
    yield* patch(input);
    if (input.mode !== "off") return;
    const { jobs } = yield* SubscriptionRef.get(ref);
    const working = jobs.find((job) => job.status === "working");
    if (working === undefined) return yield* patch({ waitingForAgent: false });
    yield* stopChat(working, "The user stopped the night queue.");
    yield* patchJob(
      working.id,
      {
        status: "stopped",
        note: "You stopped the queue.",
        endedAt: yield* Clock.currentTimeMillis,
        resume: false,
      },
      { waitingForAgent: false },
    );
  }, lock.withPermits(1));

  const retry: NightQueue["Service"]["retry"] = Effect.fn("NightQueue.retry")(function* (id) {
    const job = yield* findJob(id);
    if (job.status === "working" || job.status === "waiting") return;
    // A new id means a new chat and a fresh copy; the old chat stays as it was.
    yield* patchJob(id, {
      id: ThreadId.make(yield* newId),
      status: "waiting",
      current: null,
      launched: false,
      resume: false,
      judgedRunId: null,
      tries: 0,
      restingUntil: {},
      startedAt: null,
      agentStartedAt: null,
      endedAt: null,
      note: null,
      kept: false,
    });
  }, lock.withPermits(1));

  const remove: NightQueue["Service"]["remove"] = Effect.fn("NightQueue.remove")(function* (id) {
    const job = yield* findJob(id);
    if (job.status === "working")
      return yield* fail("Stop the queue first. An AI is working on this job.");
    const { jobs } = yield* SubscriptionRef.get(ref);
    yield* patch({ jobs: jobs.filter((entry) => entry.id !== id) });
  }, lock.withPermits(1));

  const keep: NightQueue["Service"]["keep"] = Effect.fn("NightQueue.keep")(function* (id) {
    const job = yield* findJob(id);
    if (!job.separateCopy || job.kept) return;
    if (job.status === "working" || job.status === "waiting")
      return yield* fail("Wait until the job has ended.");
    const wrap = <A, E>(effect: Effect.Effect<A, E>) =>
      effect.pipe(
        Effect.mapError((cause) => fail("Couldn't bring the work into the project.", cause)),
      );
    const shell = yield* wrap(threads.getThreadShell(job.id));
    if (shell === null || shell.worktreePath === null)
      return yield* fail("The job's own copy is gone, so there is nothing to keep.");
    if (ACTIVE.has(shell.status))
      return yield* fail("An AI is still working in this chat. Stop it first.");
    const project = Option.getOrUndefined(yield* wrap(projects.getById(job.projectId)));
    if (project === undefined) return yield* fail("The project was removed.");
    const run = (cwd: string, args: ReadonlyArray<string>, allowNonZeroExit = false) =>
      wrap(git.execute({ operation: "NightQueue.keep", cwd, args, allowNonZeroExit }));

    const copy = shell.worktreePath;
    yield* run(copy, ["add", "-A"]);
    const unsaved = yield* run(copy, ["diff", "--cached", "--quiet"], true);
    if (unsaved.exitCode !== 0) yield* run(copy, ["commit", "-m", titleOf(job.text)]);
    const commit = (yield* run(copy, ["rev-parse", "HEAD"])).stdout.trim();
    const merged = yield* run(project.workspaceRoot, ["merge", "--no-edit", commit], true);
    if (merged.exitCode !== 0) {
      const merging = yield* run(
        project.workspaceRoot,
        ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"],
        true,
      );
      // Only a merge of this very commit is ours to undo.
      if (merging.stdout.trim() === commit) yield* run(project.workspaceRoot, ["merge", "--abort"]);
      return yield* fail(
        "This work changes the same places as your project, so nothing was changed. Open the chat and ask the AI to update its copy to match the project first.",
      );
    }
    yield* patchJob(id, { kept: true });
  }, lock.withPermits(1));

  return NightQueue.of({
    changes: SubscriptionRef.changes(ref),
    add,
    set,
    retry,
    remove,
    keep,
    tick,
  });
});

export const layer = Layer.effect(
  NightQueue,
  Effect.gen(function* () {
    const queue = yield* make;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("night-queue", queue.tick);
    return queue;
  }),
);

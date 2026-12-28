import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { NightJob, NightQueue as NightQueueState } from "@t3tools/contracts/nightQueue";
import type { OrchestrationV2ProviderFailure } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import { makeScheduledTaskDepsLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as ServerConfig from "../config.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as TeamBoards from "../teamBoard/TeamBoards.ts";
import * as NightQueue from "./NightQueue.ts";

const instanceId = ProviderInstanceId.make("codex");
const first: ModelSelection = { instanceId, model: "gpt-5.4" };
const second: ModelSelection = { instanceId, model: "gpt-5.5" };
const projectId = ProjectId.make("project:night");
const outOfTokens: OrchestrationV2ProviderFailure = {
  class: "usage_limit",
  message: "Out of tokens",
  code: null,
  retryable: false,
};
const broken: OrchestrationV2ProviderFailure = {
  class: "provider_error",
  message: "Broken",
  code: null,
  retryable: false,
};
const provider = {
  instanceId,
  driver: instanceId,
  enabled: true,
  installed: true,
  auth: { status: "authenticated" },
} as unknown as ServerProvider;

const runQueue = <A, E, R>(
  agent: {
    readonly failure?: (model: string) => OrchestrationV2ProviderFailure | null;
    readonly hangs?: boolean;
    readonly holdTurn?: Effect.Effect<void>;
  },
  body: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const adapter = makeCapturingCodexAdapter(turns, {
      response: "Made it.",
      modelSelection: first,
      failure: (turn) => agent.failure?.(turn.modelSelection.model) ?? null,
      ...(agent.hangs === true ? { holdTurn: Effect.never } : {}),
      ...(agent.holdTurn === undefined ? {} : { holdTurn: agent.holdTurn }),
    });
    const layerPlatform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
    const layerRegistry = Layer.effect(
      ProviderRegistry.ProviderRegistry,
      Effect.map(ProviderRegistry.ProviderRegistry, (empty) => ({
        ...empty,
        getProviders: Effect.succeed([provider]),
      })),
    ).pipe(Layer.provide(ProviderRegistry.layerEmpty));
    const layer = Layer.effect(NightQueue.NightQueue, NightQueue.make).pipe(
      Layer.provide(layerRegistry),
      Layer.provideMerge(TeamBoards.layer),
      Layer.provideMerge(makeScheduledTaskDepsLayer({ adapters: [adapter] })),
      Layer.provideMerge(ServerSettings.layerTest()),
      Layer.provideMerge(GitVcsDriver.layer.pipe(Layer.provide(VcsProcess.layer))),
      Layer.provideMerge(ServerConfig.layerTest("/repo", { prefix: "t4-night-queue-" })),
      Layer.provideMerge(layerPlatform),
    );
    return yield* body.pipe(Effect.provide(layer));
  });

const read = Effect.gen(function* () {
  const queue = yield* NightQueue.NightQueue;
  return Option.getOrThrow(yield* Stream.runHead(queue.changes)) as NightQueueState;
});
const firstJob = read.pipe(Effect.map(({ jobs }) => jobs[0] as NightJob));
const tick = Effect.gen(function* () {
  yield* (yield* NightQueue.NightQueue).tick;
  yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
});
/** Runs the chat, as the server's worker does, until this many of its turns have ended. */
const turnsEnded = Effect.fn(function* (threadId: ThreadId, count: number) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
  yield* threads.streamStoredEventsFrom({ threadId, afterSequence: 0 }).pipe(
    Stream.tap(() => worker.drain()),
    Stream.filterMap(({ event }) =>
      event.type === "run.updated" &&
      ["completed", "failed", "interrupted"].includes(event.payload.status)
        ? Result.succeed(event.payload.id)
        : Result.fail(undefined),
    ),
    Stream.changes,
    Stream.take(count),
    Stream.runDrain,
  );
  yield* worker.drain();
});

const git = Effect.fn(function* (cwd: string, ...args: ReadonlyArray<string>) {
  return (yield* (yield* GitVcsDriver.GitVcsDriver).execute({ operation: "test", cwd, args }))
    .stdout;
});
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t4-night-project-" });
  yield* git(root, "init", "-b", "main");
  yield* git(root, "config", "user.email", "test@example.com");
  yield* git(root, "config", "user.name", "Test");
  yield* git(root, "config", "core.autocrlf", "false");
  yield* fs.writeFileString(`${root}/a.txt`, "one\n");
  yield* git(root, "add", "-A");
  yield* git(root, "commit", "-m", "start");
  yield* (yield* ProjectService.ProjectService).create({
    commandId: CommandId.make("create-night-project"),
    projectId,
    title: "Night",
    workspaceRoot: root,
  });
  return root;
});
const start = Effect.fn(function* (agents: readonly [ModelSelection, ...ModelSelection[]]) {
  const root = yield* makeProject;
  const queue = yield* NightQueue.NightQueue;
  yield* queue.add({ projectId, text: "Make a truck page", agents });
  yield* queue.set({ mode: "untilEmpty" });
  yield* tick;
  return { root, queue, id: (yield* firstJob).id };
});

it.effect("waits to be turned on, does the jobs in order, then turns itself off", () =>
  runQueue(
    {},
    Effect.gen(function* () {
      yield* makeProject;
      const queue = yield* NightQueue.NightQueue;
      yield* queue.add({ projectId, text: "First", agents: [first] });
      yield* queue.add({ projectId, text: "Second", agents: [first] });
      yield* tick;
      assert.deepEqual(
        (yield* read).jobs.map((job) => job.status),
        ["waiting", "waiting"],
      );
      yield* queue.set({ mode: "untilEmpty" });
      yield* tick;
      const [one, two] = (yield* read).jobs;
      assert.deepEqual([one!.status, two!.status], ["working", "waiting"]);
      yield* turnsEnded(one!.id, 1);
      yield* tick;
      assert.deepInclude(yield* firstJob, { status: "done", note: "Made it." });
      yield* tick;
      yield* turnsEnded(two!.id, 1);
      yield* tick;
      yield* tick;
      const end = yield* read;
      assert.deepEqual(
        end.jobs.map((job) => job.status),
        ["done", "done"],
      );
      assert.equal(end.mode, "off");
    }),
  ),
);

it.effect("hands the job to the next AI in the same chat when one runs out of tokens", () =>
  runQueue(
    { failure: (model) => (model === first.model ? outOfTokens : null) },
    Effect.gen(function* () {
      const { id } = yield* start([first, second]);
      yield* turnsEnded(id, 1);
      yield* tick;
      assert.deepInclude(yield* firstJob, { status: "working", resume: true, tries: 0 });
      yield* tick;
      yield* turnsEnded(id, 2);
      yield* tick;
      const job = yield* firstJob;
      assert.deepInclude(job, { id, status: "done", note: "Made it." });
      assert.equal(job.current?.model, second.model);
    }),
  ),
);

it.effect("waits out a limit when no other AI is allowed, then goes on", () => {
  let limited = true;
  return runQueue(
    { failure: () => (limited ? outOfTokens : null) },
    Effect.gen(function* () {
      const { id } = yield* start([first]);
      yield* turnsEnded(id, 1);
      yield* tick;
      yield* tick;
      assert.isTrue((yield* read).waitingForAgent);
      limited = false;
      yield* TestClock.adjust("31 minutes");
      yield* tick;
      assert.isFalse((yield* read).waitingForAgent);
      yield* turnsEnded(id, 2);
      yield* tick;
      assert.equal((yield* firstJob).status, "done");
    }),
  );
});

it.effect("gives up after five errors and says why", () =>
  runQueue(
    { failure: () => broken },
    Effect.gen(function* () {
      const { id } = yield* start([first]);
      for (let turn = 1; turn <= 5; turn++) {
        yield* turnsEnded(id, turn);
        yield* tick;
        yield* TestClock.adjust("3 minutes");
        yield* tick;
      }
      assert.deepInclude(yield* firstJob, { status: "failed", tries: 5, note: "Broken" });
    }),
  ),
);

it.effect("really stops the AI at the time limit and on Stop", () =>
  runQueue(
    { hangs: true },
    Effect.gen(function* () {
      const { id, queue } = yield* start([first]);
      const threads = yield* ThreadManagementService.ThreadManagementService;
      yield* TestClock.adjust("2 hours");
      yield* tick;
      assert.equal((yield* firstJob).status, "working");
      yield* TestClock.adjust("61 minutes");
      yield* tick;
      assert.equal((yield* firstJob).status, "stopped");
      yield* turnsEnded(id, 1);
      assert.equal((yield* threads.getThreadShell(id))?.status, "interrupted");

      yield* queue.retry(id);
      yield* queue.set({ mode: "always" });
      yield* tick;
      const again = yield* firstJob;
      assert.equal(again.status, "working");
      yield* queue.set({ mode: "off" });
      assert.equal((yield* firstJob).status, "stopped");
      yield* turnsEnded(again.id, 1);
      assert.equal((yield* threads.getThreadShell(again.id))?.status, "interrupted");
    }),
  ),
);

it.effect("reads the list back after a restart without starting the job twice", () =>
  runQueue(
    { hangs: true },
    Effect.gen(function* () {
      const { id } = yield* start([first]);
      const reopened = yield* NightQueue.make.pipe(
        Effect.provideService(ProviderRegistry.ProviderRegistry, yield* emptyRegistry),
      );
      yield* reopened.tick;
      const jobs = (Option.getOrThrow(yield* Stream.runHead(reopened.changes)) as NightQueueState)
        .jobs;
      assert.deepEqual(
        jobs.map((job) => [job.id, job.status]),
        [[id, "working"]],
      );
    }),
  ),
);
const emptyRegistry = Effect.service(ProviderRegistry.ProviderRegistry).pipe(
  Effect.provide(ProviderRegistry.layerEmpty),
);

it.effect("changes the project only on Keep, and not at all when both changed one place", () =>
  runQueue(
    {},
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const { id, root, queue } = yield* start([first]);
      yield* turnsEnded(id, 1);
      yield* tick;
      const copy = (yield* threads.getThreadShell(id))!.worktreePath!;
      assert.notEqual(copy, root);
      yield* fs.writeFileString(`${copy}/b.txt`, "made at night\n");
      assert.isFalse(yield* fs.exists(`${root}/b.txt`));
      yield* queue.keep(id);
      assert.equal(yield* fs.readFileString(`${root}/b.txt`), "made at night\n");
      assert.isTrue((yield* firstJob).kept);
      yield* queue.remove(id);

      yield* queue.add({ projectId, text: "Again", agents: [first] });
      yield* queue.set({ mode: "untilEmpty" });
      yield* tick;
      const next = (yield* firstJob).id;
      yield* turnsEnded(next, 1);
      yield* tick;
      const other = (yield* threads.getThreadShell(next))!.worktreePath!;
      yield* fs.writeFileString(`${other}/a.txt`, "night\n");
      yield* fs.writeFileString(`${root}/a.txt`, "mine\n");
      yield* git(root, "commit", "-am", "mine");
      const error = yield* Effect.flip(queue.keep(next));
      assert.include(error.message, "nothing was changed");
      assert.equal(yield* fs.readFileString(`${root}/a.txt`), "mine\n");
      assert.equal(yield* git(root, "status", "--porcelain"), "");
      assert.isFalse((yield* firstJob).kept);
    }),
  ),
);

it.effect("lets the leader lead, and is not done while a helper still works", () =>
  Effect.gen(function* () {
    const turns = yield* Effect.forEach([0, 1], () =>
      Effect.all({ started: Deferred.make<void>(), finish: Deferred.make<void>() }),
    );
    let next = 0;
    // The leader's first turn, the helper's turn, then the leader's turn with the helper's result.
    const holdTurn = Effect.suspend(() => {
      const turn = turns[next++];
      return turn === undefined
        ? Effect.void
        : Deferred.succeed(turn.started, undefined).pipe(
            Effect.andThen(Deferred.await(turn.finish)),
          );
    });
    yield* runQueue(
      { holdTurn },
      Effect.gen(function* () {
        yield* makeProject;
        const queue = yield* NightQueue.NightQueue;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* queue.add({ projectId, text: "Build it", agents: [second, first], team: true });
        yield* queue.set({ mode: "untilEmpty" });
        yield* tick;
        const { id, current } = yield* firstJob;
        assert.equal(current?.model, second.model);
        const running = yield* threads
          .streamStoredEventsFrom({ threadId: id, afterSequence: 0 })
          .pipe(
            Stream.tap(() => worker.drain()),
            Stream.filterMap(({ event }) =>
              event.type === "run.updated" && event.payload.status === "running"
                ? Result.succeed(event.payload)
                : Result.fail(undefined),
            ),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
        yield* Deferred.await(turns[0]!.started);
        yield* threads.dispatch({
          type: "delegated_task.request",
          commandId: CommandId.make("night-delegate"),
          parentThreadId: id,
          parentRunId: running.id,
          parentNodeId: running.rootNodeId!,
          task: "Helper work",
          modelSelection: first,
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "agent",
          creationSource: "mcp",
        });
        yield* worker.drain();
        yield* Deferred.await(turns[1]!.started);
        yield* Deferred.succeed(turns[0]!.finish, undefined);
        yield* turnsEnded(id, 1);
        yield* tick;
        assert.equal((yield* threads.getThreadShell(id))?.status, "completed");
        assert.equal((yield* firstJob).status, "working");
        yield* Deferred.succeed(turns[1]!.finish, undefined);
        yield* turnsEnded(id, 2);
        yield* tick;
        assert.equal((yield* firstJob).status, "done");
      }),
    );
  }),
);

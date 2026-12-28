import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { TEAM_BLOCK_END, TEAM_BLOCK_START, teamJobLines } from "@t3tools/shared/aiTeam";

import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import { makeScheduledTaskDepsLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as ServerConfig from "../config.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TeamWatch from "./TeamWatch.ts";

const instanceId = ProviderInstanceId.make("codex");
const leader: ModelSelection = { instanceId, model: "gpt-5.4" };
const backup: ModelSelection = { instanceId, model: "gpt-5.5" };
const projectId = ProjectId.make("project:watch");
const threadId = ThreadId.make("thread:watch");
const provider = {
  instanceId,
  driver: instanceId,
  enabled: true,
  installed: true,
  auth: { status: "authenticated" },
} as unknown as ServerProvider;

const runWatch = <A, E, R>(
  agent: {
    readonly fails?: (model: string) => boolean;
    readonly scripts?: Record<string, string>;
    readonly rules: Parameters<typeof teamJobLines>[0];
  },
  body: (input: {
    readonly turns: Ref.Ref<ReadonlyArray<CapturedTurn>>;
    readonly alerts: Queue.Queue<string>;
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const alerts = yield* Queue.unbounded<string>();
    const adapter = makeCapturingCodexAdapter(turns, {
      response: "Made it.",
      modelSelection: leader,
      failure: (turn) =>
        agent.fails?.(turn.modelSelection.model) === true
          ? { class: "usage_limit", message: "Out of tokens", code: null, retryable: false }
          : null,
    });
    const http = HttpClient.make((request) =>
      Queue.offer(
        alerts,
        request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "",
      ).pipe(Effect.as(HttpClientResponse.fromWeb(request, new Response("{}")))),
    );
    const layer = Layer.effect(
      TeamWatch.TeamWatch,
      TeamWatch.make({
        isNightJob: () => Effect.succeed(false),
        boards: { get: () => undefined, isActive: () => false },
        workFolder: () => Effect.succeed(null),
      }),
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(HttpClient.HttpClient, http),
          ProcessRunner.layer,
          Layer.effect(
            ProviderRegistry.ProviderRegistry,
            Effect.map(ProviderRegistry.ProviderRegistry, (empty) => ({
              ...empty,
              getProviders: Effect.succeed([provider]),
            })),
          ).pipe(Layer.provide(ProviderRegistry.layerEmpty)),
        ),
      ),
      Layer.provideMerge(makeScheduledTaskDepsLayer({ adapters: [adapter] })),
      Layer.provideMerge(
        ServerSettings.layerTest({
          phoneAlerts: { enabled: true, server: "https://alerts.test", topic: "mine" },
        }),
      ),
      Layer.provideMerge(ServerConfig.layerTest("/repo", { prefix: "t4-team-watch-" })),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    return yield* Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t4-watch-project-" });
      yield* fs.writeFileString(
        `${root}/package.json`,
        JSON.stringify({ scripts: agent.scripts ?? {} }),
      );
      yield* (yield* ProjectService.ProjectService).create({
        commandId: CommandId.make("create-watch-project"),
        projectId,
        title: "Watched",
        workspaceRoot: root,
      });
      const watch = yield* TeamWatch.TeamWatch;
      yield* watch.pass;
      yield* (yield* ThreadLaunchService.ThreadLaunchService).launch({
        commandId: CommandId.make("launch-watch"),
        threadId,
        projectId,
        title: "Fix the shop",
        titleRenamed: true,
        modelSelection: leader,
        runtimeMode: "full-access",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: {
          messageId: MessageId.make("watch:first"),
          text: [
            "Fix the shop",
            TEAM_BLOCK_START,
            ...teamJobLines(agent.rules, DateTime.formatIso(yield* DateTime.now)),
            TEAM_BLOCK_END,
          ].join("\n"),
          attachments: [],
        },
        createdBy: "user",
        creationSource: "server",
      });
      return yield* body({ turns, alerts });
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

/** Runs the chat, as the server's worker does, until this many of its turns have ended. */
const turnsEnded = Effect.fn(function* (count: number) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
  yield* threads.streamStoredEventsFrom({ threadId, afterSequence: 0 }).pipe(
    Stream.tap(() => worker.drain()),
    Stream.filterMap(({ event }) =>
      event.type === "run.updated" && ["completed", "failed"].includes(event.payload.status)
        ? Result.succeed(event.payload.id)
        : Result.fail(undefined),
    ),
    Stream.changes,
    Stream.take(count),
    Stream.runDrain,
  );
  yield* worker.drain();
  yield* (yield* TeamWatch.TeamWatch).pass;
});
/** The chat once its state and checks read like this. */
const chatWhen = (wanted: string) =>
  Effect.gen(function* () {
    const { live } = yield* TeamWatch.TeamWatch;
    const found = yield* live.pipe(
      Stream.flatMap(({ chats }) => Stream.fromIterable(chats)),
      Stream.filter((chat) => `${chat.state}/${chat.checks?.status ?? "-"}` === wanted),
      Stream.runHead,
    );
    return Option.getOrThrow(found);
  });

/** The capturing agent runs no commands, so this stands in for one. */
const markWork = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const at = DateTime.formatIso(DateTime.addDuration(yield* DateTime.now, "1 minute"));
  const item = {
    id: "turn-item:watch",
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
    type: "command_execution",
    input: "npm test",
  };
  yield* sql`INSERT INTO orchestration_v2_projection_turn_items
    (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json)
    VALUES (${item.id}, ${threadId}, 0, ${item.type}, ${item.status}, ${at}, ${JSON.stringify(item)})`;
});

it.live("hands the chat to the backup once when the leader runs out of usage", () =>
  runWatch(
    {
      fails: (model) => model === leader.model,
      rules: { backup: `model:${instanceId}/${backup.model}`, tokenLimit: null, fixRounds: null },
    },
    ({ turns, alerts }) =>
      Effect.gen(function* () {
        yield* turnsEnded(1);
        yield* turnsEnded(2);
        const chat = yield* chatWhen("finished/-");
        assert.equal(chat.model, backup.model);
        const texts = (yield* Ref.get(turns)).map((turn) => turn.text);
        assert.lengthOf(texts, 2);
        assert.include(texts[1]!, "you, the backup, take over this chat now");
        assert.equal(yield* Queue.size(alerts), 0);
      }),
  ),
);

it.live("sends failing tests back until the rounds are used, then tells the phone", () =>
  runWatch(
    {
      scripts: { test: "node -e \"console.log('cart is empty');process.exit(1)\"" },
      rules: { backup: null, tokenLimit: null, fixRounds: 2 },
    },
    ({ turns, alerts }) =>
      Effect.gen(function* () {
        // The capturing agent changes no files, so stand in for its work.
        yield* markWork;
        yield* turnsEnded(1);
        yield* turnsEnded(2);
        yield* turnsEnded(3);
        const chat = yield* chatWhen("failed/failed");
        const { pass } = yield* TeamWatch.TeamWatch;
        yield* pass.pipe(Effect.repeat({ times: 1 }));
        assert.deepInclude(chat.checks, { round: 2, rounds: 2 });
        assert.lengthOf(yield* Ref.get(turns), 3);
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const { messages } = yield* threads.getProjectThreadRecords({ projectId, threadId }, [
          "messages",
        ]);
        const sent = messages.filter((message) => message.id.startsWith("t4-fix:"));
        assert.lengthOf(sent, 2);
        assert.include(sent[0]!.text, "cart is empty");
        assert.equal(
          yield* Queue.take(alerts),
          JSON.stringify({
            topic: "mine",
            title: "Tests still fail after 2 rounds",
            message: "Fix the shop",
          }),
        );
      }),
  ),
);

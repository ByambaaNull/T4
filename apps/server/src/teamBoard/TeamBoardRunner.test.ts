import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { TEAM_BLOCK_END, TEAM_BLOCK_START } from "@t3tools/shared/aiTeam";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as TeamBoardRunner from "./TeamBoardRunner.ts";
import * as TeamBoards from "./TeamBoards.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection: ModelSelection = { instanceId, model: "lead" };
const chat = ThreadId.make("thread:board");
const model = (slug: string) => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select" as const,
        options: [
          { id: "low", label: "Low" },
          { id: "high", label: "High", isDefault: true },
        ],
      },
    ],
  },
});
const provider: ServerProvider = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-06-17T00:00:00.000Z",
  models: ["lead", "build", "test", "spare"].map(model),
  slashCommands: [],
  skills: [],
};
const outOfUsage = {
  class: "usage_limit",
  message: "Out of tokens",
  code: null,
  retryable: false,
} as const;

/** What each AI was told, as `model: first words`, once the leader read the end result. */
const runTeam = (
  answer: (model: string, turn: number, text: string) => string | null,
  tasks: Parameters<TeamBoardRunner.TeamBoardRunner["Service"]["plan"]>[1]["tasks"],
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("team-board");
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const turns: Array<{
        readonly model: string;
        readonly effort: unknown;
        readonly threadId: ThreadId;
        readonly text: string;
      }> = [];
      const reply = (turn: { modelSelection: ModelSelection; message: { text: string } }) => {
        const slug = turn.modelSelection.model;
        const count = turns.filter((entry) => entry.model === slug).length;
        return answer(slug, count, turn.message.text);
      };
      const adapter = makeCapturingCodexAdapter(captured, {
        modelSelection,
        response: (turn) => {
          turns.push({
            model: turn.modelSelection.model,
            effort: turn.modelSelection.options?.[0]?.value,
            threadId: turn.threadId,
            text: turn.message.text,
          });
          return reply(turn) ?? "";
        },
        failure: (turn) => (reply(turn) === null ? outOfUsage : null),
      });
      const layer = TeamBoardRunner.layer.pipe(
        Layer.provideMerge(Layer.merge(OrchestratorMcpService.layer, TeamBoards.layer)),
        Layer.provideMerge(
          McpToolkitSupport.makeMcpTestBaseLayer({
            prefix: "t4-team-board-",
            name: "team-board",
            adapterRegistry: ProviderAdapterRegistry.layerSingle(adapter),
            providerRegistry: ProviderRegistryMock.layer([provider]),
            environmentDescriptor: descriptorOf(EnvironmentId.make("environment:board"), "Board"),
          }),
        ),
      );
      return yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const boards = yield* TeamBoards.TeamBoards;
        const runner = yield* TeamBoardRunner.TeamBoardRunner;
        const created = yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create-board"),
          threadId: chat,
          projectId: ProjectId.make("project:board"),
          title: "Shop",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("start-board"),
          threadId: chat,
          messageId: MessageId.make("message:board"),
          text: [
            "Build a shop",
            TEAM_BLOCK_START,
            "- Builder: writes the code. model:codex/build",
            "- Tester: tests. model:codex/test",
            "- Backup: takes over. model:codex/spare",
            TEAM_BLOCK_END,
          ].join("\n"),
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* worker.drain();
        const refused = yield* runner
          .plan(chat, {
            tasks: [{ id: "X", title: "X", helper: "model:codex/stranger", task: "Do it" }],
          })
          .pipe(Effect.flip);
        assert.include(refused.message, "stranger");
        yield* runner.plan(chat, { tasks });
        yield* orchestrator.streamDomainEventsFrom(created.sequence).pipe(
          Stream.tap(() => worker.drain()),
          Stream.filter(
            (event) =>
              event.type === "run.updated" &&
              event.threadId === chat &&
              event.payload.status === "completed" &&
              !boards.isActive(chat),
          ),
          Stream.runHead,
        );
        return { turns, tasks: boards.get(chat)!.tasks };
      }).pipe(Effect.provide(layer));
    }),
  );

const done = (extra: object = {}) => JSON.stringify({ status: "done", ...extra });

it.live("passes bugs back to the same builder and wakes the leader once", () =>
  Effect.gen(function* () {
    const { tasks, turns } = yield* runTeam(
      (slug, count) =>
        slug === "test" && count === 1
          ? done({ bugs: [{ file: "src/cart.ts", problem: "total is wrong" }] })
          : done({ summary: `${slug} ${count}` }),
      [
        {
          id: "T1",
          title: "Cart",
          helper: "model:codex/build",
          task: "Build the cart",
          files: ["src/cart.ts"],
          test: { helper: "model:codex/test" },
          easy: true,
        },
        {
          id: "T2",
          title: "Cart colours",
          helper: "model:codex/build",
          task: "Colour the cart",
          files: ["src"],
        },
      ],
    );
    assert.deepEqual(
      turns.map((turn) => turn.model),
      ["lead", "build", "test", "build", "test", "build", "lead"],
    );
    const built = turns.filter((turn) => turn.model === "build");
    assert.deepEqual(
      built.map((turn) => turn.effort),
      ["low", undefined, undefined],
    );
    assert.include(built[1]!.text, "total is wrong");
    assert.include(built[2]!.text, "Colour the cart");
    // The fix and the next task on the same files stay with the helper that knows them.
    assert.equal(new Set(built.map((turn) => turn.threadId)).size, 1);
    assert.deepEqual(
      tasks.map(({ id, state, round }) => [id, state, round]),
      [
        ["T1", "done", 1],
        ["T2", "done", 0],
      ],
    );
  }),
);

it.live("gives a task to the backup when its helper runs out of usage", () =>
  Effect.gen(function* () {
    const { tasks, turns } = yield* runTeam(
      (slug) => (slug === "build" ? null : done({ summary: `${slug} did it` })),
      [
        {
          id: "T1",
          title: "Cart",
          helper: "model:codex/build",
          task: "Build the cart",
          files: ["src"],
        },
      ],
    );
    assert.include(turns.find((turn) => turn.model === "spare")!.text, "Build the cart");
    assert.deepInclude(tasks[0], { state: "done", member: "codex/spare" });
    assert.equal(turns.at(-1)!.model, "lead");
  }),
);

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TeamMemory from "./TeamMemory.ts";

const layer = TeamMemory.layer.pipe(
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t4-team-memory-" })),
  Layer.provideMerge(NodeServices.layer),
);
const projectId = ProjectId.make("project-1");
const early = "2020-01-01T00:00:00.000Z";

const project = Effect.fn(function* (id: string, root: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects
    (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${id}, 'App', ${root}, '[]', ${early}, ${early})`;
  yield* sql`INSERT INTO orchestration_v2_projection_threads
    (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
    VALUES (${id}, ${id}, 'Lead', 'codex', 'full-access', 'default', ${early}, ${early}, '{}')`;
});
const reply = Effect.fn(function* (id: string, at: string, learned: ReadonlyArray<unknown>) {
  const sql = yield* SqlClient.SqlClient;
  const payload = JSON.stringify({
    providerInstanceId: "opencode",
    modelSelection: { model: "mine/flash" },
    result: `Done.\n${JSON.stringify({ status: "done", learned })}`,
  });
  yield* sql`INSERT INTO orchestration_v2_projection_subagents
    (subagent_id, thread_id, parent_node_id, provider, origin, status, completed_at, updated_at, payload_json)
    VALUES (${id}, 'project-1', 'node', 'opencode', 'app_owned', 'completed', ${at}, ${at}, ${payload})`;
});

it.layer(layer)("TeamMemory", (it) => {
  it.effect("tells later agents what earlier ones learned, without keys or removed notes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const memory = yield* TeamMemory.TeamMemory;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t4-project-" });
      yield* fs.writeFileString(path.join(root, "app.ts"), "");
      yield* project("project-1", root);

      yield* reply("one", early, [
        { note: "Routes live in app.ts", files: ["app.ts"] },
        { note: "The key is sk-abcdefghijklmnop1234" },
        { wrong: true },
      ]);
      yield* reply("two", "2020-01-02T00:00:00.000Z", [
        { note: "routes live in app.ts." },
        { note: "Outside", files: ["../../secret"] },
      ]);
      const learned = yield* memory.list(projectId);
      assert.deepStrictEqual(
        learned.map((note) => [note.text, note.by, note.outdated]),
        [
          ["Routes live in app.ts", "opencode/mine/flash", true],
          ["Outside", "opencode/mine/flash", false],
        ],
      );

      yield* memory.change({ projectId, change: { type: "remove", id: learned[1]!.id } });
      yield* memory.change({ projectId, change: { type: "add", text: "Use tabs" } });
      const refused = yield* Effect.exit(
        memory.change({ projectId, change: { type: "add", text: "password: hunter22" } }),
      );
      assert.strictEqual(refused._tag, "Failure");

      const brief = (opensThread: boolean, id = projectId) =>
        memory.briefing({ projectId: id, message: "Hi", opensThread, isHelper: false });
      const text = (yield* brief(true)) ?? "";
      assert.isBelow(text.indexOf("From the user: Use tabs"), text.indexOf("Routes live in"));
      assert.include(text, "its files changed since");
      assert.notInclude(text, "Outside");
      assert.isNull(yield* brief(false));

      yield* project("scratch", path.join(config.baseDir, "scratch"));
      assert.isNull(yield* brief(true, ProjectId.make("scratch")));
    }),
  );
});

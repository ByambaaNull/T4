import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as FileLocks from "./FileLocks.ts";

const layer = FileLocks.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-file-locks-" })),
  Layer.provideMerge(NodeServices.layer),
);
const projectId = ProjectId.make("project-1");

it.layer(layer)("FileLocks", (it) => {
  it.effect("keeps an agent's changes out of a locked file until every agent is done", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const locks = yield* FileLocks.FileLocks;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-locked-" });
      const file = path.join(cwd, "a.txt");
      yield* fs.writeFileString(file, "mine");
      yield* locks.set({ projectId, cwd, relativePath: "a.txt", locked: true });

      const releaseFirst = yield* locks.guard({ projectId, cwd });
      const releaseSecond = yield* locks.guard({ projectId, cwd });
      assert.isTrue((yield* Effect.exit(fs.writeFileString(file, "agent")))._tag === "Failure");

      yield* fs.chmod(file, 0o644);
      yield* fs.writeFileString(file, "agent");
      yield* locks.enforce(cwd);
      assert.strictEqual(yield* fs.readFileString(file), "mine");

      yield* fs.chmod(file, 0o644);
      yield* fs.remove(file);
      yield* releaseFirst;
      assert.strictEqual(yield* fs.readFileString(file), "mine");
      assert.isTrue(locks.isAgentWorking(cwd));

      yield* releaseSecond;
      assert.isFalse(locks.isAgentWorking(cwd));
      yield* fs.writeFileString(file, "mine again");
      const state = yield* locks.changes.pipe(Stream.take(1), Stream.runHead);
      assert.deepStrictEqual(
        state._tag === "Some" ? state.value.restored.map((entry) => entry.succeeded) : null,
        [true, true],
      );
    }),
  );
});

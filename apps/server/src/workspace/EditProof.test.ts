import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as EditProof from "./EditProof.ts";
import * as FileLocks from "./FileLocks.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";

const layer = EditProof.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      FileLocks.layer,
      ProcessRunner.layer,
      WorkspacePaths.layer,
      Layer.succeed(KnownWorkspaces.KnownWorkspaces, {
        contains: () => Effect.succeed(true),
        assertContains: () => Effect.void,
      }),
    ),
  ),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-edit-proof-" })),
  Layer.provideMerge(NodeServices.layer),
);

it.layer(layer)("EditProof", (it) => {
  it.effect(
    "tests an edit in place, blames it only for its own failures, and puts the file back",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const proof = yield* EditProof.EditProof;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-proof-" });
        const file = path.join(cwd, "value.cjs");
        const original = "module.exports =\r\n  1;\r\n";
        yield* fs.writeFileString(file, original);
        yield* fs.writeFileString(
          path.join(cwd, "test.cjs"),
          "const v = require('./value.cjs'); console.error('value', v); process.exit(v === 1 ? 0 : 1)",
        );
        yield* fs.writeFileString(
          path.join(cwd, "package.json"),
          '{"scripts":{"test":"node test.cjs"}}',
        );
        const base = { cwd, relativePath: "value.cjs", before: "module.exports =\n  1;\n" };
        assert.deepStrictEqual(yield* proof.suggestCommand(base), { command: "npm test" });

        const command = "node test.cjs";
        const good = yield* proof.run({ ...base, after: "module.exports = 1;\n", command });
        assert.deepInclude(good, { status: "passed", failedBefore: null, output: "value 1" });
        const bad = yield* proof.run({ ...base, after: "module.exports = 2;\n", command });
        assert.deepInclude(bad, { status: "failed", failedBefore: false, output: "value 2" });
        const broken = yield* proof.run({
          ...base,
          after: "module.exports = 1;\n",
          command: "node missing.cjs",
        });
        assert.deepInclude(broken, { status: "failed", failedBefore: true });
        assert.strictEqual(yield* fs.readFileString(file), original);

        const stale = yield* Effect.flip(
          proof.run({ ...base, before: "other", after: "x", command }),
        );
        assert.include(stale.message, "changed");
        assert.strictEqual(yield* fs.readFileString(file), original);
      }),
  );
});

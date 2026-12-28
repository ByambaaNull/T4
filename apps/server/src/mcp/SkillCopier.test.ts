import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { copySkill, installedSkills } from "./SkillCopier.ts";

const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claudeAgent");
const opencode = ProviderInstanceId.make("opencode");
const instances = {
  [codex]: { driver: ProviderDriverKind.make("codex") },
  [claude]: { driver: ProviderDriverKind.make("claudeAgent") },
  [opencode]: { driver: ProviderDriverKind.make("opencode") },
};

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped();
  const source = path.join(home, ".codex", "skills", "render");
  yield* fs.makeDirectory(path.join(source, "scripts"), { recursive: true });
  yield* fs.writeFileString(path.join(source, "SKILL.md"), "# Render");
  yield* fs.writeFileString(path.join(source, "scripts", "run.js"), "1");
  const providers = [
    {
      instanceId: codex,
      driver: "codex",
      enabled: true,
      skills: [
        { name: "render", path: path.join(source, "SKILL.md"), enabled: true },
        { name: "built-in", path: "skill://built-in", enabled: true },
        { name: "loose", path: path.join(source, "scripts", "run.js"), enabled: true },
      ],
    },
  ] as unknown as ReadonlyArray<ServerProvider>;
  const copy = (name: string, to: ProviderInstanceId) =>
    copySkill({ request: { from: codex, to, name }, providers, instances }).pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, {}),
    );
  const list = installedSkills({ providers, instances }).pipe(
    Effect.provideService(HostProcess.HomeDirectory, home),
    Effect.provideService(HostProcess.Environment, {}),
  );
  return { fs, path, home, source, copy, list };
});

it.effect("copies the whole folder to each agent and keeps the original", () =>
  Effect.gen(function* () {
    const { fs, path, home, source, copy } = yield* setup;
    const targets = [
      [claude, path.join(home, ".claude", "skills")],
      [opencode, path.join(home, ".config", "opencode", "skills")],
    ] as const;
    for (const [to, folder] of targets) {
      const copied = yield* copy("render", to);
      assert.strictEqual(copied.path, path.join(folder, "render"));
      assert.strictEqual(
        yield* fs.readFileString(path.join(copied.path, "scripts", "run.js")),
        "1",
      );
      // The staging folder is gone.
      assert.deepStrictEqual(yield* fs.readDirectory(folder), ["render"]);
    }
    assert.isTrue(yield* fs.exists(path.join(source, "SKILL.md")));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("never replaces a skill that is already there", () =>
  Effect.gen(function* () {
    const { fs, path, home, copy } = yield* setup;
    const mine = path.join(home, ".claude", "skills", "render");
    yield* fs.makeDirectory(mine, { recursive: true });
    yield* fs.writeFileString(path.join(mine, "SKILL.md"), "mine");
    const error = yield* Effect.flip(copy("render", claude));
    assert.include(error.message, "already");
    assert.strictEqual(yield* fs.readFileString(path.join(mine, "SKILL.md")), "mine");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("refuses unknown, built-in and loose-file skills", () =>
  Effect.gen(function* () {
    const { copy } = yield* setup;
    for (const name of ["missing", "built-in", "loose"]) {
      assert.strictEqual((yield* Effect.flip(copy(name, claude)))._tag, "CopySkillError");
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("lists skills from an agent's own folder even when the agent reported none", () =>
  Effect.gen(function* () {
    const { fs, path, home, list } = yield* setup;
    const system = path.join(home, ".codex", "skills", ".system", "imagegen");
    yield* fs.makeDirectory(system, { recursive: true });
    yield* fs.writeFileString(
      path.join(system, "SKILL.md"),
      "---\nname: imagegen\ndescription: Makes images\n---\n# Imagegen",
    );
    yield* fs.makeDirectory(path.join(home, ".codex", "skills", "no-skill-file"));
    const [agent] = yield* list;
    assert.deepStrictEqual(
      agent!.skills.map(({ name, description }) => [name, description]),
      [
        ["render", undefined],
        ["imagegen", "Makes images"],
        ["built-in", undefined],
        ["loose", undefined],
      ],
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

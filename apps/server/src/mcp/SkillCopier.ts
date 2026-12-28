/**
 * Copies one agent's skill folder into another agent's own skills folder, for Settings → Skills.
 * It only adds: an existing skill is never replaced, and the original stays where it is.
 */
import {
  CopySkillError,
  type CopySkillInput,
  type InstalledSkills,
} from "@t3tools/contracts/agentTools";
import {
  type ProviderInstanceConfig,
  type ProviderInstanceConfigMap,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { ClaudeSettings, CodexSettings } from "@t3tools/contracts/settings";
import { expandHomeVariable } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { resolveClaudeHomePath } from "../provider/Drivers/ClaudeHome.ts";
import { FRONTMATTER_PATTERN, parseSkillFrontmatter } from "../provider/Drivers/ClaudeSkills.ts";
import { resolveCodexHomeLayout } from "../provider/Drivers/CodexHomeLayout.ts";

const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);
const decodeCodexSettings = Schema.decodeUnknownOption(CodexSettings);
/** One folder name: no separators, no `..`, nothing Windows treats specially. */
export const SAFE_FOLDER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

/** Marks a skill folder that came from the skill market. */
export const MARKET_FILE = ".t4-market";

const fail = (message: string, cause?: unknown) =>
  new CopySkillError({ message, ...(cause === undefined ? {} : { cause }) });

/** Where an instance's agent loads the user's own skills from. */
export const skillsFolder = Effect.fn("SkillCopier.skillsFolder")(function* (
  instance: ProviderInstanceConfig,
) {
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const variable = (name: string) => {
    const value = instance.environment?.findLast((entry) => entry.name === name)?.value;
    return (
      (typeof value === "string" ? expandHomeVariable(name, value, home) : env[name])?.trim() ?? ""
    );
  };
  if (instance.driver === "claudeAgent") {
    const config = decodeClaudeSettings(instance.config ?? {});
    if (Option.isNone(config)) return undefined;
    const claudeHome = yield* resolveClaudeHomePath(config.value, {
      CLAUDE_CONFIG_DIR: variable("CLAUDE_CONFIG_DIR"),
    });
    return path.join(claudeHome, "skills");
  }
  if (instance.driver === "codex") {
    const config = decodeCodexSettings(instance.config ?? {});
    if (Option.isNone(config)) return undefined;
    const codexHome = variable("CODEX_HOME");
    const layout = yield* resolveCodexHomeLayout(
      config.value.setupMode !== "managed" &&
        config.value.homePath.trim().length === 0 &&
        codexHome.length > 0
        ? { ...config.value, homePath: codexHome }
        : config.value,
    );
    return path.join(layout.sharedHomePath, "skills");
  }
  if (instance.driver === "opencode") {
    const configDir = variable("OPENCODE_CONFIG_DIR");
    if (configDir.length > 0) return path.join(configDir, "skills");
    return path.join(
      variable("XDG_CONFIG_HOME") || path.join(home, ".config"),
      "opencode",
      "skills",
    );
  }
  return undefined;
});

/** The skills in one agent's own folder; a folder that isn't there yet holds none. */
const scanFolder = Effect.fn("SkillCopier.scanFolder")(function* (folder: string, driver: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(folder))) return [];
  // Codex keeps the skills it ships with in `.system`.
  const system = path.join(folder, ".system");
  const directories = [
    ...(yield* fs.readDirectory(folder)).map((name) => path.join(folder, name)),
    ...((yield* fs.exists(system))
      ? (yield* fs.readDirectory(system)).map((name) => path.join(system, name))
      : []),
  ];
  const { parse } = yield* Effect.promise(() => import("yaml"));
  const skills: Array<InstalledSkills["skills"][number]> = [];
  for (const directory of directories) {
    const file = path.join(directory, "SKILL.md");
    if (!(yield* fs.exists(file))) continue;
    const frontmatter = FRONTMATTER_PATTERN.exec(yield* fs.readFileString(file))?.[1];
    const parsed =
      frontmatter === undefined ? undefined : parseSkillFrontmatter(frontmatter, parse);
    const details = parsed?.kind === "parsed" ? parsed : undefined;
    const folderName = path.basename(directory);
    skills.push({
      // Claude Code names a skill after its folder; the others use the name inside it.
      name: driver === "claudeAgent" ? folderName : (details?.name ?? folderName),
      ...(details?.description ? { description: details.description } : {}),
      path: file,
      ...((yield* fs.exists(path.join(directory, MARKET_FILE)))
        ? { marketFolder: folderName }
        : {}),
    });
  }
  return skills;
});

/** Every enabled agent's skills: those in its own folder, then any others the agent reported. */
export const installedSkills = Effect.fn("SkillCopier.installedSkills")(function* (input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly instances: ProviderInstanceConfigMap;
}) {
  const result: Array<InstalledSkills> = [];
  for (const provider of input.providers) {
    if (!provider.enabled) continue;
    const instance = input.instances[provider.instanceId];
    const folder = instance === undefined ? undefined : yield* skillsFolder(instance);
    const onDisk =
      folder === undefined
        ? []
        : yield* scanFolder(folder, provider.driver).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Couldn't read an agent's skills folder.", { folder, cause }).pipe(
                Effect.as([] as InstalledSkills["skills"]),
              ),
            ),
          );
    const names = new Set(onDisk.map((skill) => skill.name.toLowerCase()));
    result.push({
      instanceId: provider.instanceId,
      skills: [
        ...onDisk,
        ...provider.skills
          .filter((skill) => skill.enabled && !names.has(skill.name.toLowerCase()))
          .map(({ name, description, path }) => ({
            name,
            path,
            ...(description === undefined ? {} : { description }),
          })),
      ],
    });
  }
  return result;
});

export const copySkill = Effect.fn("SkillCopier.copySkill")(function* (input: {
  readonly request: CopySkillInput;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly instances: ProviderInstanceConfigMap;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { from, to, name } = input.request;
  // The path comes from the server's own scan, never from the client.
  const skill = (yield* installedSkills(input))
    .find((agent) => agent.instanceId === from)
    ?.skills.find((entry) => entry.name === name);
  if (skill === undefined) return yield* fail(`Couldn't find the skill ${name}.`);
  const target = input.instances[to];
  const folder = target === undefined ? undefined : yield* skillsFolder(target);
  if (folder === undefined) return yield* fail("T4 can't copy skills to this agent.");
  if (!path.isAbsolute(skill.path)) {
    return yield* fail(`${name} is built into its agent, so there is no folder to copy.`);
  }

  const read = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.mapError((cause) => fail(`Couldn't read the skill ${name}.`, cause)));
  const info = yield* read(fs.stat(skill.path));
  const source = info.type === "Directory" ? skill.path : path.dirname(skill.path);
  if (
    (info.type !== "Directory" && path.basename(skill.path).toLowerCase() !== "skill.md") ||
    !(yield* read(fs.exists(path.join(source, "SKILL.md"))))
  ) {
    return yield* fail(`${name} isn't a skill folder with a SKILL.md, so T4 can't copy it.`);
  }
  const folderName = path.basename(source);
  if (!SAFE_FOLDER_NAME.test(folderName)) {
    return yield* fail(`T4 can't copy a folder named ${folderName}.`);
  }

  const destination = path.join(folder, folderName);
  const write = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.mapError((cause) => fail(`Couldn't copy the skill ${name}.`, cause)));
  if (yield* write(fs.exists(destination))) {
    return yield* fail(`There is already a skill folder named ${folderName} there.`);
  }
  yield* write(fs.makeDirectory(folder, { recursive: true }));
  // Copy beside the target, then rename, so a failed copy never leaves half a skill behind.
  const staging = yield* write(fs.makeTempDirectory({ directory: folder, prefix: ".t4-copy-" }));
  yield* write(
    fs
      .copy(source, path.join(staging, folderName))
      .pipe(Effect.andThen(fs.rename(path.join(staging, folderName), destination))),
  ).pipe(
    Effect.ensuring(
      fs
        .remove(staging, { recursive: true, force: true })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Couldn't remove a temporary skill folder.", { staging, cause }),
          ),
        ),
    ),
  );
  return { path: destination };
});

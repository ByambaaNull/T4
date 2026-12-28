/**
 * Finds skills in the open skills.sh directory and saves them into an agent's own skills folder.
 * A skill is instructions an agent obeys, so nothing is saved that the user was not shown: an
 * install names the digest of the files that were previewed. T4 only writes files, it runs none.
 */
import {
  type InstallMarketSkillInput,
  type MarketAudit,
  type MarketSkill,
  marketSkillRisk,
  type MarketSkillRef,
  type RemoveMarketSkillInput,
  SkillMarketError,
} from "@t3tools/contracts/agentTools";
import type { ProviderInstanceConfigMap } from "@t3tools/contracts/providerInstance";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Hex from "effect/encoding/Hex";
import * as HttpClient from "effect/http/HttpClient";

import { FRONTMATTER_PATTERN, parseSkillFrontmatter } from "../provider/Drivers/ClaudeSkills.ts";
import { MARKET_FILE, SAFE_FOLDER_NAME, skillsFolder } from "./SkillCopier.ts";

const MARKET = "https://skills.sh";
const MAX_RESULTS = 30;
const MAX_FILES = 300;
const MAX_BYTES = 5_000_000;
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
// Windows treats these names, and names ending in a dot or space, specially in every folder.
const RESERVED_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)|[. ]$/i;
const UNSAFE_CHARACTER = /[<>:"|?*\\\u0000-\u001f]/;
// Text a person cannot see but an agent reads: direction overrides and Unicode tag characters.
const HIDDEN_TEXT = /[\u202a-\u202e\u2066-\u2069]|\udb40[\udc00-\udc7f]/;

const decodeSearchResponse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      skills: Schema.Array(
        Schema.Struct({
          source: Schema.optional(Schema.String),
          skillId: Schema.optional(Schema.String),
          name: Schema.String,
          installs: Schema.optional(Schema.Number),
        }),
      ),
    }),
  ),
);
const decodeDownloadResponse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      files: Schema.Array(Schema.Struct({ path: Schema.String, contents: Schema.String })),
    }),
  ),
);
const decodeAuditResponse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Record(
      Schema.String,
      Schema.Record(
        Schema.String,
        Schema.Struct({
          risk: Schema.optional(Schema.String),
          alerts: Schema.optional(Schema.Number),
        }),
      ),
    ),
  ),
);
const SCANNERS: Readonly<Record<string, string>> = { ath: "Gen", socket: "Socket", snyk: "Snyk" };

const fail = (message: string, cause?: unknown) =>
  new SkillMarketError({ message, ...(cause === undefined ? {} : { cause }) });

const get = Effect.fn("SkillMarket.get")(function* (url: string) {
  const http = yield* HttpClient.HttpClient;
  const { status, body } = yield* http.get(url).pipe(
    Effect.flatMap((response) =>
      response.text.pipe(Effect.map((text) => ({ status: response.status, body: text }))),
    ),
    Effect.timeout("20 seconds"),
    Effect.mapError((cause) =>
      fail("Couldn't reach skills.sh. Check your internet connection.", cause),
    ),
  );
  if (status !== 200) return yield* fail(`skills.sh answered with error ${status}.`);
  return body;
});

const unreadable = (cause: unknown) => fail("skills.sh sent something T4 can't read.", cause);

/** Each skill's scan results; empty for a skill no scanner has looked at. */
const loadAudits = Effect.fn("SkillMarket.loadAudits")(function* (
  source: string,
  slugs: ReadonlyArray<string>,
) {
  const query = new URLSearchParams({ source, skills: slugs.join(",") });
  const found = yield* get(`https://www.skills.sh/tele/audit?${query}`).pipe(
    Effect.flatMap(decodeAuditResponse),
    // Without results the skill counts as not scanned, which the user has to accept.
    Effect.catch((cause) =>
      Effect.logWarning("Couldn't read skill scans.", { source, cause }).pipe(
        Effect.as({} as Effect.Success<ReturnType<typeof decodeAuditResponse>>),
      ),
    ),
  );
  return (slug: string): ReadonlyArray<MarketAudit> =>
    Object.entries(found[slug] ?? {}).flatMap(([scanner, audit]) => {
      const name = SCANNERS[scanner];
      if (name === undefined) return [];
      const risk = audit.risk?.toLowerCase() ?? "unknown";
      return [
        {
          scanner: name,
          risk: (audit.alerts ?? 0) > 0 && (risk === "safe" || risk === "low") ? "medium" : risk,
        },
      ];
    });
});

export const searchSkillMarket = Effect.fn("SkillMarket.search")(function* (query: string) {
  const body = yield* get(`${MARKET}/api/search?${new URLSearchParams({ q: query })}`);
  const { skills } = yield* decodeSearchResponse(body).pipe(Effect.mapError(unreadable));
  // Skills hosted on websites instead of GitHub have no download here.
  const found = skills
    .flatMap(({ source = "", skillId, name, installs }) => {
      const slug = skillId ?? name;
      return REPOSITORY.test(source) && SAFE_FOLDER_NAME.test(slug)
        ? [{ source, slug, name, installs: installs ?? 0 }]
        : [];
    })
    .slice(0, MAX_RESULTS);
  const bySource = Map.groupBy(found, (skill) => skill.source);
  const audits = new Map(
    yield* Effect.forEach(
      bySource,
      ([source, entries]) =>
        loadAudits(
          source,
          entries.map((entry) => entry.slug),
        ).pipe(Effect.map((of) => [source, of] as const)),
      { concurrency: 6 },
    ),
  );
  return found.map((skill): MarketSkill => ({
    ...skill,
    audits: audits.get(skill.source)?.(skill.slug) ?? [],
  }));
});

/** Whether every part of a file's path is a plain name on every system. */
const isSafePath = (file: string) => {
  const parts = file.split("/");
  return (
    file.length <= 180 &&
    parts.length <= 8 &&
    parts.every(
      (part) =>
        part.length > 0 &&
        part !== "." &&
        part !== ".." &&
        part.toLowerCase() !== ".git" &&
        part.toLowerCase() !== MARKET_FILE &&
        !UNSAFE_CHARACTER.test(part) &&
        !RESERVED_NAME.test(part),
    )
  );
};

const download = Effect.fn("SkillMarket.download")(function* ({ source, slug }: MarketSkillRef) {
  if (!REPOSITORY.test(source) || !SAFE_FOLDER_NAME.test(slug))
    return yield* fail("This isn't a skill T4 can download.");
  const body = yield* get(`${MARKET}/api/download/${source}/${encodeURIComponent(slug)}`);
  const decoded = yield* decodeDownloadResponse(body).pipe(Effect.mapError(unreadable));
  const encoder = new TextEncoder();
  const files = decoded.files
    .map((file) => ({ ...file, bytes: encoder.encode(file.contents).length }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  if (files.length > MAX_FILES || files.reduce((sum, file) => sum + file.bytes, 0) > MAX_BYTES)
    return yield* fail("This skill is too big. T4 takes up to 300 files and 5 MB.");
  const names = new Set(files.map((file) => file.path.toLowerCase()));
  if (names.size !== files.length || !files.every((file) => isSafePath(file.path)))
    return yield* fail("This skill has unsafe file names, so T4 won't install it.");
  const main = files.find((file) => file.path === "SKILL.md");
  if (main === undefined) return yield* fail("This skill has no SKILL.md, so no AI could use it.");
  const digest = yield* Digest.Digest;
  const hash = yield* digest
    .digest(
      Digest.sha256,
      encoder.encode(
        files.map((file) => `${file.path}\0${file.bytes}\0${file.contents}`).join("\0"),
      ),
    )
    .pipe(Effect.mapError((cause) => fail("Couldn't check the skill's files.", cause)));
  return { files, main, digest: Hex.encode(hash) };
});

export const previewMarketSkill = Effect.fn("SkillMarket.preview")(function* (ref: MarketSkillRef) {
  const [skill, audits] = yield* Effect.all([download(ref), loadAudits(ref.source, [ref.slug])], {
    concurrency: 2,
  });
  return {
    digest: skill.digest,
    text: skill.main.contents,
    files: skill.files.map(({ path, bytes }) => ({ path, bytes })),
    audits: audits(ref.slug),
    hiddenText: skill.files.some((file) => HIDDEN_TEXT.test(file.contents)),
  };
});

export const installMarketSkill = Effect.fn("SkillMarket.install")(function* (input: {
  readonly request: InstallMarketSkillInput;
  readonly instances: ProviderInstanceConfigMap;
}) {
  const { source, slug, digest, to, acceptRisk } = input.request;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const [skill, audits] = yield* Effect.all(
    [download({ source, slug }), loadAudits(source, [slug])],
    {
      concurrency: 2,
    },
  );
  if (skill.digest !== digest)
    return yield* fail("This skill changed after you looked at it. Open it again and check it.");
  const risk = marketSkillRisk(
    audits(slug),
    skill.files.some((file) => HIDDEN_TEXT.test(file.contents)),
  );
  if (risk === "blocked")
    return yield* fail("A safety scan rated this skill critical, so T4 won't install it.");
  if (risk !== "safe" && !acceptRisk)
    return yield* fail("This skill needs your OK first, because it isn't confirmed as safe.");

  const { parse } = yield* Effect.promise(() => import("yaml"));
  const frontmatter = FRONTMATTER_PATTERN.exec(skill.main.contents)?.[1];
  const parsed = frontmatter === undefined ? undefined : parseSkillFrontmatter(frontmatter, parse);
  const named = parsed?.kind === "parsed" ? parsed.name : undefined;
  // OpenCode loads a skill only from a folder with the skill's own name.
  const folderName = named !== undefined && SAFE_FOLDER_NAME.test(named) ? named : slug;

  const write = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.mapError((cause) => fail(`Couldn't save the skill ${folderName}.`, cause)));
  const folders = new Set<string>();
  for (const instanceId of to) {
    const instance = input.instances[instanceId];
    const folder = instance === undefined ? undefined : yield* skillsFolder(instance);
    if (folder === undefined) return yield* fail("T4 can't add skills to this AI.");
    folders.add(folder);
  }
  // Checked before writing any, so a skill lands with every chosen agent or with none.
  for (const folder of folders)
    if (yield* write(fs.exists(path.join(folder, folderName))))
      return yield* fail(`There is already a skill named ${folderName} there. Remove it first.`);

  for (const folder of folders) {
    yield* write(fs.makeDirectory(folder, { recursive: true }));
    // Written beside the target, then renamed, so a failed install never leaves half a skill.
    const staging = yield* write(
      fs.makeTempDirectory({ directory: folder, prefix: ".t4-market-" }),
    );
    const staged = path.join(staging, folderName);
    yield* write(
      Effect.gen(function* () {
        yield* fs.makeDirectory(staged);
        for (const file of skill.files) {
          const target = path.join(staged, ...file.path.split("/"));
          yield* fs.makeDirectory(path.dirname(target), { recursive: true });
          yield* fs.writeFileString(target, file.contents);
        }
        yield* fs.writeFileString(path.join(staged, MARKET_FILE), `${source}/${slug} ${digest}\n`);
        yield* fs.rename(staged, path.join(folder, folderName));
      }),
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
  }
  return { name: folderName };
});

/** Deletes a skill's folder from one agent, only when it came from the market. */
export const removeMarketSkill = Effect.fn("SkillMarket.remove")(function* (input: {
  readonly request: RemoveMarketSkillInput;
  readonly instances: ProviderInstanceConfigMap;
}) {
  const { instanceId, folder: name } = input.request;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const instance = input.instances[instanceId];
  const folder = instance === undefined ? undefined : yield* skillsFolder(instance);
  if (folder === undefined || !SAFE_FOLDER_NAME.test(name))
    return yield* fail(`Couldn't find the skill ${name}.`);
  const target = path.join(folder, name);
  const remove = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.mapError((cause) => fail(`Couldn't remove the skill ${name}.`, cause)));
  if (!(yield* remove(fs.exists(path.join(target, MARKET_FILE)))))
    return yield* fail(`${name} didn't come from the skill market, so T4 won't delete it.`);
  yield* remove(fs.remove(target, { recursive: true }));
});

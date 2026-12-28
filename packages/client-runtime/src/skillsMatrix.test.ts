import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { listSkills as listInstalled, withSkillSwitched } from "./skillsMatrix.ts";

const provider = (
  driver: string,
  skills: ReadonlyArray<{ name: string; path: string }>,
  enabled = true,
) => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled,
  skills,
});

const listSkills = (
  agents: ReadonlyArray<ReturnType<typeof provider>>,
  off: ReadonlyArray<string>,
) =>
  listInstalled(
    agents,
    agents.map(({ instanceId, skills }) => ({ instanceId, skills })),
    off,
  );

describe("listSkills", () => {
  it("lists a shared skill once and offers a copy only to agents without it", () => {
    const skills = listSkills(
      [
        provider("codex", [
          { name: "playwright", path: "C:\\Users\\me\\.codex\\skills\\playwright\\SKILL.md" },
          { name: "render", path: "/home/me/.codex/skills/render/SKILL.md" },
        ]),
        provider("claudeAgent", [{ name: "Playwright", path: "/x/skills/playwright/SKILL.md" }]),
        provider("opencode", []),
        provider("kiro", []),
      ],
      ["RENDER"],
    );
    expect(skills.map(({ name, on }) => [name, on])).toEqual([
      ["playwright", true],
      ["render", false],
    ]);
    expect(skills[0]!.agents.map(({ label }) => label)).toEqual(["Codex", "Claude"]);
    expect(skills[0]!.copyTo.map(({ label }) => label)).toEqual(["OpenCode"]);
    expect(skills[1]!.copyTo.map(({ label }) => label)).toEqual(["Claude", "OpenCode"]);
  });

  it("offers no copy of a built-in skill and hides agents that are off", () => {
    const skills = listSkills(
      [
        provider("opencode", [{ name: "built-in", path: "skill://built-in" }]),
        provider("codex", [{ name: "hidden", path: "/a/hidden/SKILL.md" }], false),
        provider("claudeAgent", []),
      ],
      [],
    );
    expect(skills.map(({ name }) => name)).toEqual(["built-in"]);
    expect(skills[0]!.copyFrom).toBeUndefined();
    expect(skills[0]!.copyTo).toEqual([]);
  });
});

describe("withSkillSwitched", () => {
  it("keeps the other names and never lists one twice", () => {
    expect(withSkillSwitched(["a", "B"], "b", false)).toEqual(["a", "b"]);
    expect(withSkillSwitched(["a", "B"], "b", true)).toEqual(["a"]);
  });
});

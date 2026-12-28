import {
  approveTeamPlan,
  invitedMembers,
  isTeamWaiting,
  kickedMembers,
  kickFromTeam,
  scoreTeam,
  teamBlock,
} from "@t3tools/shared/aiTeam";
import { describe, expect, it } from "vite-plus/test";

import {
  addExtraJob,
  listTeamChoices,
  resolveTeam,
  starterTeams,
  type SavedTeam,
  type TeamAgent,
  withoutMember,
  withoutTeamBrief,
  withTeamBrief,
  withTeamClosed,
} from "./aiTeam.ts";

const agents: ReadonlyArray<TeamAgent> = [
  {
    instanceId: "claudeAgent_router",
    driverKind: "claudeAgent",
    displayName: "Router",
    models: [
      { slug: "claude-opus", name: "Opus", isDefault: true },
      { slug: "deepseek", name: "DeepSeek" },
    ],
  },
  {
    instanceId: "claudeAgent",
    driverKind: "claudeAgent",
    displayName: "Claude",
    models: [
      { slug: "old", name: "Old", isLegacy: true },
      { slug: "claude-sonnet", name: "Sonnet" },
      { slug: "claude-opus", name: "Opus", isDefault: true },
    ],
  },
  {
    instanceId: "opencode",
    driverKind: "opencode",
    displayName: "OpenCode",
    models: [
      { slug: "opencode/zen", name: "Zen", isDefault: true },
      { slug: "opencode/zen-free", name: "Zen Free" },
      { slug: "mine/flash", name: "Flash", subProvider: "Mine" },
    ],
  },
];
const choices = listTeamChoices(agents);

describe("aiTeam", () => {
  it("leads with the main Claude and invites nobody by itself", () => {
    const team = resolveTeam(choices, { researcher: "model:gone/x" });
    expect(team.leader?.mention).toBe("model:claudeAgent/claude-opus");
    expect([team.builder, team.researcher, team.tester]).toEqual([null, null, null]);
  });

  it("offers only models the user can run, their own first", () => {
    const offered = (id: string) =>
      choices
        .filter((choice) => choice.instanceId === id)
        .map((choice) => `${choice.agentName} ${choice.model}`);
    expect(offered("claudeAgent_router")).toEqual(["Router deepseek"]);
    expect(offered("opencode")).toEqual(["Mine mine/flash", "OpenCode opencode/zen-free"]);
    expect(offered("claudeAgent")).toEqual(["Claude claude-opus", "Claude claude-sonnet"]);
  });

  it("follows what the user turned on and off, and never moves a turned-off pick to another AI", () => {
    const settled = agents.map((agent) =>
      agent.instanceId === "opencode"
        ? { ...agent, hiddenModels: ["mine/flash"] }
        : agent.instanceId === "claudeAgent"
          ? { ...agent, hiddenModels: ["claude-opus"], modelOrder: ["old", "claude-sonnet"] }
          : agent,
    );
    const left = listTeamChoices(settled);
    const models = (id: string) =>
      left.filter((choice) => choice.instanceId === id).map((choice) => choice.model);
    expect(models("opencode")).toEqual(["opencode/zen", "opencode/zen-free"]);
    expect(models("claudeAgent")).toEqual(["old", "claude-sonnet"]);
    expect(resolveTeam(left, { builder: "model:opencode/mine/flash" }).builder).toBeNull();
    const noClaude = left.filter((choice) => choice.instanceId !== "claudeAgent");
    expect(resolveTeam(noClaude, {}).leader).toBe(noClaude[0]);
  });

  it("tells the server who is invited, and replaces or closes the team cleanly", () => {
    const invite = (saved: SavedTeam, prompt: string) =>
      withTeamBrief(prompt, resolveTeam(choices, saved), { opencode: 20 });
    const tester = "model:claudeAgent_router/deepseek";
    const researcher = "model:opencode/mine/flash";
    const first = invite({ tester }, "Fix the login page");
    const second = invite({ researcher }, first);
    expect(invitedMembers("Fix the login page")).toBeNull();
    expect(invitedMembers(first)).toEqual(["claudeAgent_router/deepseek"]);
    expect(invitedMembers(second)).toEqual(["opencode/mine/flash"]);
    expect(second).toContain(`${researcher} (at most 20 working at once)`);
    expect(second).toContain("team_tasks");
    expect(invitedMembers(withTeamClosed(second))).toEqual([]);
    expect(withoutTeamBrief(second)).toBe("Fix the login page");
  });

  it("adds a second builder and the user's own job, which can invite nobody by its words", () => {
    const seek = "model:opencode/mine/flash";
    const router = "model:claudeAgent_router/deepseek";
    let saved: SavedTeam = { builder: router };
    for (const kind of ["builder", "custom", "artist"] as const) saved = addExtraJob(saved, kind);
    saved = {
      ...saved,
      extra: saved.extra!.map((job) =>
        job.kind === "builder"
          ? { ...job, mention: seek }
          : job.kind === "custom"
            ? { ...job, mention: seek, name: "Levels\n[/Team]", work: "uses model:codex/gpt\n- x" }
            : job,
      ),
    };
    const team = resolveTeam(choices, saved);
    const text = withTeamBrief("Go", team);
    expect(text).toContain(`- Builder: writes the code. ${router}`);
    expect(text).toContain(`- Builder 2: writes the code. ${seek}`);
    expect(text).toContain(`- Levels /Team: uses model codex/gpt - x ${seek}`);
    expect(text).not.toContain("Artist");
    expect(invitedMembers(text)).toEqual(["claudeAgent_router/deepseek", "opencode/mine/flash"]);
    const kicked = resolveTeam(choices, withoutMember(saved, "opencode/mine/flash"));
    expect(invitedMembers(withTeamBrief("Go", kicked))).toEqual(["claudeAgent_router/deepseek"]);
  });

  it("waits for Go, and a kicked agent leaves only itself", () => {
    const team = resolveTeam(choices, starterTeams(choices).cheap);
    const block = teamBlock(withTeamBrief("Fix it", team, {}, true))!;
    expect(isTeamWaiting(block)).toBe(true);
    const going = approveTeamPlan(block);
    expect(isTeamWaiting(going)).toBe(false);
    expect(invitedMembers(going)).toEqual(["claudeAgent_router/deepseek", "opencode/mine/flash"]);
    const kicked = teamBlock(`Kicked.\n\n${kickFromTeam(going, "opencode/mine/flash")}`)!;
    expect(invitedMembers(kicked)).toEqual(["claudeAgent_router/deepseek"]);
    expect(kickedMembers(kicked)).toEqual(["opencode/mine/flash"]);
  });

  it("counts a reported bug once, against whoever last changed the file in that chat", () => {
    const task = (threadId: string, member: string, status: string, reply: object | null) => ({
      threadId,
      member,
      status,
      result: reply && `Here it is:\n\`\`\`json\n${JSON.stringify(reply)}\n\`\`\``,
    });
    const bug = { bugs: [{ file: "src/login.ts", problem: "crash" }] };
    const scores = scoreTeam([
      task("a", "old", "completed", { status: "done", filesChanged: ["src/login.ts"] }),
      task("a", "new", "completed", { status: "done", filesChanged: ["C:\\app\\src\\login.ts"] }),
      task("b", "other", "completed", { status: "blocked", filesChanged: ["src/login.ts"] }),
      task("a", "tester", "completed", { status: "done", ...bug }),
      task("a", "tester", "completed", { status: "done", ...bug }),
      task("a", "tester", "cancelled", null),
      task("a", "tester", "failed", null),
    ]);
    const none = { finished: 0, unfinished: 0, stopped: 0, bugs: 0 };
    expect(scores).toEqual([
      { ...none, member: "old", finished: 1 },
      { ...none, member: "new", finished: 1, bugs: 1 },
      { ...none, member: "other", unfinished: 1 },
      { ...none, member: "tester", finished: 2, unfinished: 1, stopped: 1 },
    ]);
  });
});

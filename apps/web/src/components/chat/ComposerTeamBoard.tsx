import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import {
  approveTeamPlan,
  invitedMembers,
  isTeamWaiting,
  kickFromTeam,
  teamBlock,
  teamMember,
} from "@t3tools/shared/aiTeam";
import { teamMemberName, teamMemberOf } from "@t3tools/client-runtime/ai-team";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { newMessageId } from "../../lib/utils";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { readThreadShell, useThreadStructureValue } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { toastManager } from "../ui/toast";
import { AgentElapsed } from "./AgentElapsed";
import { toSubagentElapsedInput } from "./threadSubagentsPanel.logic";

const isWorking = (task: OrchestrationV2Subagent) =>
  task.origin === "app_owned" &&
  (task.status === "pending" || task.status === "running" || task.status === "waiting");

const selectWorkingTasks = (structure: ThreadStructure | null) =>
  structure?.subagents.filter(isWorking) ?? [];
export const selectWorkingTaskCount = (structure: ThreadStructure | null) =>
  selectWorkingTasks(structure).length;

/** The chat's team as the server sees it: the newest block a user sent. */
export const selectTeamBlock = (
  rows: ReadonlyArray<ThreadStructureVisibleTurnItem>,
): string | null => {
  for (const { item } of rows.toReversed()) {
    if (item.type !== "user_message" || item.createdBy !== "user") continue;
    const block = teamBlock(item.text);
    if (block !== null) return block;
  }
  return null;
};

/** Sends a team message beside the composer, so a draft being written stays as it is. */
function useSendTeamMessage(threadRef: ScopedThreadRef | null, steer: boolean) {
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  return async (text: string) => {
    const shell = threadRef === null ? null : readThreadShell(threadRef);
    if (threadRef === null || shell === null) return false;
    const result = await startTurn({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        ...(steer ? { dispatchMode: "steer" as const } : {}),
      },
    });
    return result._tag === "Success";
  };
}

/** Starts the team once the leader has shown its plan. */
export function TeamGoButton(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly block: string;
}) {
  const gt = useGT();
  const [sending, setSending] = useState(false);
  const send = useSendTeamMessage(props.threadRef, false);
  return (
    <Button
      type="button"
      size="sm"
      disabled={sending}
      onClick={async () => {
        setSending(true);
        const sent = await send(
          `Go. Your plan is approved, start the team.\n\n${approveTeamPlan(props.block)}`,
        );
        setSending(false);
        if (!sent) toastManager.add({ type: "error", title: gt`Couldn't start the team` });
      }}
    >
      <T context="Starts the AI team after the user has read its plan">Go</T>
    </Button>
  );
}

export function TeamBoard(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly block: string | null;
  readonly agents: ReadonlyArray<ProviderInstanceEntry>;
  readonly steer: boolean;
  readonly onKicked: (member: string) => void;
}) {
  const gt = useGT();
  const [kicking, setKicking] = useState<string | null>(null);
  const working = useThreadStructureValue(props.threadRef, selectWorkingTasks);
  const send = useSendTeamMessage(props.threadRef, props.steer);
  const stopTask = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const { block, threadRef } = props;
  const memberOf = (task: OrchestrationV2Subagent) =>
    teamMemberOf(
      props.agents,
      task.providerInstanceId,
      // The model asked for; a provider may report the one it ran under another name.
      task.modelSelection?.model ?? task.model ?? "",
    );
  const members = [
    ...new Set<string>([
      ...(block === null ? [] : (invitedMembers(block) ?? [])),
      ...working.map(memberOf),
    ]),
  ];
  const nameOf = (member: string) => {
    const slash = member.indexOf("/");
    return teamMemberName(props.agents, member.slice(0, slash), member.slice(slash + 1) || null);
  };

  const kick = async (id: string) => {
    if (threadRef === null) return;
    const name = nameOf(id);
    setKicking(id);
    // The message goes first: from then on the server refuses new work for this agent.
    const told = await send(
      `I kicked ${name} from the team. Give it no more work. Take over its part or give it to someone else on the team.\n\n${kickFromTeam(block ?? "[Team]\n[/Team]", id)}`,
    );
    if (told) props.onKicked(id);
    const stopped = told
      ? await Promise.all(
          working
            .filter((task) => memberOf(task) === id)
            .map((task) =>
              stopTask({
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId, subagentId: task.id },
              }),
            ),
        )
      : [];
    setKicking(null);
    if (!told) toastManager.add({ type: "error", title: gt`Couldn't kick ${{ name }}` });
    else if (stopped.some((result) => result._tag === "Failure"))
      toastManager.add({
        type: "error",
        title: gt`${{ name }} is out of the team, but a task is still running`,
        description: gt`Stop it from the Subagents view.`,
      });
  };

  if (members.length === 0)
    return (
      <div className="text-muted-foreground text-sm">
        <T>Nobody is on this chat's team yet.</T>
      </div>
    );
  return (
    <div className="grid gap-4">
      {block !== null && isTeamWaiting(block) ? (
        <div className="text-sm">
          <T>Nobody starts until you read the plan and press Go.</T>
        </div>
      ) : null}
      {members.map((id) => {
        const tasks = working.filter((task) => memberOf(task) === id);
        return (
          <div key={id} className="flex items-start justify-between gap-3">
            <div className="grid min-w-0 gap-1">
              <div className="truncate font-medium text-sm">{nameOf(id)}</div>
              {tasks.length === 0 ? (
                <div className="text-muted-foreground text-sm">
                  <T>Not working right now</T>
                </div>
              ) : (
                tasks.map((task) => (
                  <div key={task.id} className="flex gap-2 text-muted-foreground text-sm">
                    <span className="min-w-0 truncate">{task.title ?? task.prompt}</span>
                    <span className="shrink-0 tabular-nums">
                      <AgentElapsed agent={toSubagentElapsedInput(task)} compact />
                    </span>
                  </div>
                ))
              )}
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={kicking !== null}
              aria-label={gt`Kick ${{ name: nameOf(id) }}`}
              onClick={() => void kick(id)}
            >
              <T context="Removes an AI from the team and stops its work">Kick</T>
            </Button>
          </div>
        );
      })}
    </div>
  );
}

export function TeamScoreboard(props: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<ProviderInstanceEntry>;
}) {
  const gt = useGT();
  const m = useMessages();
  const scores = useEnvironmentQuery(
    serverEnvironment.teamScores({ environmentId: props.environmentId, input: {} }),
    m,
  );
  if (scores.error !== null) return <div className="text-destructive text-sm">{scores.error}</div>;
  if (scores.data === null)
    return (
      <div className="text-muted-foreground text-sm">
        <T>Loading…</T>
      </div>
    );
  if (scores.data.length === 0)
    return (
      <div className="text-muted-foreground text-sm">
        <T>No scores yet. They appear after an AI on a team ends its first task.</T>
      </div>
    );
  return (
    <div className="grid gap-3">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>
              <T>AI</T>
            </TableHead>
            <TableHead>
              <T>Finished</T>
            </TableHead>
            <TableHead>
              <T>Not finished</T>
            </TableHead>
            <TableHead>
              <T>Stopped</T>
            </TableHead>
            <TableHead>
              <T>Bugs made</T>
            </TableHead>
            <TableHead>
              <T>Usual time</T>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {[...scores.data]
            .sort((a, b) => b.finished - a.finished)
            .map((score) => (
              <TableRow key={teamMember(score.instanceId, score.model ?? "")}>
                <TableCell>{teamMemberName(props.agents, score.instanceId, score.model)}</TableCell>
                <TableCell>{score.finished}</TableCell>
                <TableCell>{score.unfinished}</TableCell>
                <TableCell>{score.stopped}</TableCell>
                <TableCell>{score.bugs}</TableCell>
                <TableCell>
                  {score.usualMinutes === null ? "–" : gt`${{ minutes: score.usualMinutes }} min`}
                </TableCell>
              </TableRow>
            ))}
        </TableBody>
      </Table>
      <div className="text-muted-foreground text-sm">
        <T>
          Counts work that AIs gave each other in all your chats. A bug counts when a helper reports
          it in a file that another task changed before.
        </T>
      </div>
    </div>
  );
}

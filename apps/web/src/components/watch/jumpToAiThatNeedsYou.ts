import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  resolveThreadListRowStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AnyRouter } from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentSummaries } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../../threadRoutes";

const ASKS: ReadonlySet<ThreadListStatus> = new Set(["approval", "input", "action", "request"]);
const ENDED_BADLY: ReadonlySet<ThreadListStatus> = new Set(["failed", "limited"]);

/** Only the server knows that a finished chat holds a team plan waiting for Go. */
const readWaiting = (environmentId: EnvironmentId) =>
  Effect.runPromise(
    AtomRegistry.getResult(
      appAtomRegistry,
      serverEnvironment.teamWatchLive({ environmentId, input: {} }),
    ).pipe(
      Effect.map(({ chats }) =>
        chats
          .filter((chat) => chat.state === "needsYou")
          .map((chat) => scopeThreadRef(environmentId, chat.needsThreadId ?? chat.threadId)),
      ),
      Effect.timeout("3 seconds"),
      Effect.catch((error) =>
        Effect.logWarning("Couldn't ask which team plans wait.", { environmentId, error }).pipe(
          Effect.as([]),
        ),
      ),
    ),
  );

/** Opens the chat that waits for the user; pressed again, the next one. False when none does. */
export async function jumpToAiThatNeedsYou(router: AnyRouter): Promise<boolean> {
  const chatsWith = (statuses: ReadonlySet<ThreadListStatus>) =>
    appAtomRegistry
      .get(environmentThreadShells.visibleThreadShellsAtom)
      .filter((shell) => statuses.has(resolveThreadListRowStatus(shell)))
      .map((shell) => scopeThreadRef(shell.environmentId, shell.id));
  const plans = await Promise.all(
    [...appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom)].map(readWaiting),
  );
  const waiting = [
    ...new Map(
      [...chatsWith(ASKS), ...plans.flat(), ...chatsWith(ENDED_BADLY)].map((ref) => [
        `${ref.environmentId}:${ref.threadId}`,
        ref,
      ]),
    ).values(),
  ];
  if (waiting.length === 0) return false;
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const open = target?.kind === "server" ? target.threadRef : null;
  const at = waiting.findIndex(
    (ref) => ref.threadId === open?.threadId && ref.environmentId === open.environmentId,
  );
  void router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(waiting[(at + 1) % waiting.length]!),
  });
  return true;
}

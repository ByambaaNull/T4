import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadWorkspaceDestination } from "@t3tools/contracts/rpc";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";

/** Moves a chat, its AIs and its editor to another project or folder. */
export function useOpenFolder({ environmentId, threadId }: ScopedThreadRef) {
  const gt = useGT();
  const messages = useMessages();
  const allowed = useAtomValue(
    projectEnvironment.moveThreadWorkspace.permissionAtom(environmentId),
  );
  const move = useAtomCommand(projectEnvironment.moveThreadWorkspace, { reportFailure: false });
  const [moving, setMoving] = useState(false);

  /** Null once the chat has moved, else why it did not. */
  const open = async (target: ThreadWorkspaceDestination): Promise<string | null> => {
    setMoving(true);
    const result = await move({ environmentId, input: { threadId, target } });
    setMoving(false);
    if (result._tag === "Success") return null;
    return isAtomCommandInterrupted(result)
      ? gt`The connection dropped. Try again.`
      : (thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
          gt`Could not change the workspace.`);
  };

  return { allowed, moving, open };
}

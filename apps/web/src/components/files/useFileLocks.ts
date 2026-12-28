import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { projectEntryPath } from "@t3tools/client-runtime/project-entry-path";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

import { hasUnsavedProjectFileIn } from "./projectFilesQueryState";

const NO_PATHS: ReadonlyArray<string> = [];
const lockPath = (path: string) => projectEntryPath(path).replaceAll("\\", "/");

/** The files agents may not change in a project. Empty on a server without file locks. */
export function useFileLocks(
  environmentId: EnvironmentId,
  projectId: ProjectId | null | undefined,
  cwd: string,
) {
  const gt = useGT();
  const messages = useMessages();
  const live = useEnvironmentQuery(
    projectId ? serverEnvironment.fileLocksLive({ environmentId, input: {} }) : null,
    messages,
  );
  const allowed = useAtomValue(serverEnvironment.setFileLock.permissionAtom(environmentId));
  const change = useAtomCommand(serverEnvironment.setFileLock, { reportFailure: false });
  const paths = (projectId && live.data?.projects[projectId]) || NO_PATHS;

  const setLocked = async (path: string, locked: boolean) => {
    if (!projectId) return;
    const relativePath = lockPath(path);
    const name = relativePath.slice(relativePath.lastIndexOf("/") + 1);
    if (locked && hasUnsavedProjectFileIn(path)) {
      toastManager.add({
        type: "error",
        title: gt`${{ name }} has unsaved edits`,
        description: gt`Wait for them to save, then try again.`,
      });
      return;
    }
    const result = await change({ environmentId, input: { projectId, cwd, relativePath, locked } });
    if (result._tag === "Success") return;
    toastManager.add({
      type: "error",
      title: locked ? gt`Couldn't lock ${{ name }}` : gt`Couldn't unlock ${{ name }}`,
      description: isAtomCommandInterrupted(result)
        ? gt`The connection dropped. Try again.`
        : (thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
          gt`An error occurred.`),
    });
  };

  return {
    paths,
    available: Boolean(projectId) && allowed && live.data !== null,
    isLocked: (path: string) => paths.includes(lockPath(path)),
    /** The path itself, or a file in that folder. */
    holdsLocked: (path: string) => {
      const target = lockPath(path);
      return paths.some((entry) => entry === target || entry.startsWith(`${target}/`));
    },
    setLocked,
  };
}

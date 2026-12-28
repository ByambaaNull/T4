import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages, Var } from "gt-react";
import { FolderOpenIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { useProject, useThreadShell } from "~/state/entities";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";

import { OpenFolderMenu } from "./OpenFolderMenu";
import { useOpenFolder } from "./useOpenFolder";

/** Chats opened once already: one the user moved back must not be moved again. */
const TRIED_KEY = "t4.workFolderOpened";
function firstTry(threadId: string): boolean {
  const tried = localStorage.getItem(TRIED_KEY)?.split("\n") ?? [];
  if (tried.includes(threadId)) return false;
  localStorage.setItem(TRIED_KEY, [...tried, threadId].slice(-200).join("\n"));
  return true;
}

/**
 * A chat without a project shows an empty folder, even when its AIs worked in a real one. This
 * opens that one, or offers it when the chat cannot move yet.
 */
export function OpenWorkFolder({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, threadId } = threadRef;
  const found = useEnvironmentQuery(
    projectEnvironment.threadWorkFolder({ environmentId, input: { threadId } }),
    messages,
  );
  const { allowed, moving, open } = useOpenFolder(threadRef);
  const [problem, setProblem] = useState<string | null>(null);
  const thread = useThreadShell(threadRef);
  const project = useProject(
    thread === null ? null : { environmentId, projectId: thread.projectId },
  );
  const foundFolder = allowed ? (found.data?.folder ?? null) : null;
  // The answer outlives the move by a moment.
  const folder = foundFolder === project?.workspaceRoot ? null : foundFolder;
  const name = folder?.split(/[\\/]/).at(-1) || folder;

  const openFound = async (path: string) => {
    const failure = await open({ type: "folder", path });
    setProblem(failure);
    if (failure !== null) return;
    toastManager.add({
      type: "success",
      title: gt`Opened ${{ name }}`,
      description: gt`This chat had no project, so it now uses the folder its AIs worked in.`,
      actionProps: {
        children: gt`Undo`,
        onClick: () =>
          void open({ type: "scratch" }).then((undoFailure) => {
            if (undoFailure !== null)
              toastManager.add({
                type: "error",
                title: gt`Couldn't undo`,
                description: undoFailure,
              });
          }),
      },
    });
  };
  const openOnce = useEffectEvent((path: string) => {
    if (firstTry(threadId)) void openFound(path);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server's answer arrives after the editor opens, with no event of its own to open the folder from
  useEffect(() => {
    if (folder === null) return;
    const timer = setTimeout(() => openOnce(folder));
    return () => clearTimeout(timer);
  }, [folder]);

  if (folder === null) return <OpenFolderMenu threadRef={threadRef} labelled />;
  return (
    <div className="flex max-w-xl flex-col items-start gap-3">
      <p className="text-lg font-medium text-pretty">
        <T>
          The AIs in this chat worked in <Var>{name}</Var>
        </T>
      </p>
      <p className="font-mono text-sm break-all text-muted-foreground" dir="ltr">
        {folder}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={moving} onClick={() => void openFound(folder)}>
          <FolderOpenIcon aria-hidden />
          {gt`Open ${{ name }}`}
        </Button>
        <OpenFolderMenu threadRef={threadRef} labelled />
      </div>
      {problem === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}

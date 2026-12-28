import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { PRIMARY_LOCAL_ENVIRONMENT_ID } from "@t3tools/contracts/ipc";
import type { ThreadWorkspaceDestination } from "@t3tools/contracts/rpc";
import { T, useGT } from "gt-react";
import { FolderIcon, FolderOpenIcon, HardDriveIcon } from "lucide-react";

import { dispatchCommandPalette } from "~/commandPaletteStore";
import { folderDropTarget } from "~/components/chat/folderDrop";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { useScratchProject } from "~/hooks/useScratchProject";
import { isLocalEnvironmentDisabled } from "~/localEnvironment";
import { useProjects, useThreadShell } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";

import { useOpenFolder } from "./useOpenFolder";

/** Opens another project or folder in the editor, and takes the chat there with it. */
export function OpenFolderMenu({
  threadRef,
  labelled = false,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly labelled?: boolean;
}) {
  const gt = useGT();
  const { environmentId } = threadRef;
  const thread = useThreadShell(threadRef);
  const allProjects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchWorkspaceRootFor } = useScratchProject();
  const { allowed, moving, open } = useOpenFolder(threadRef);
  // A chat that was not sent yet picks its project in the message box.
  if (!allowed || thread === null) return null;

  const projects = allProjects.filter(
    (project) =>
      project.environmentId === environmentId &&
      project.id !== thread.projectId &&
      !isScratchProject(project, scratchWorkspaceRootFor(environmentId)),
  );
  const pickFolder = window.desktopBridge?.pickFolder;
  // The Windows, Mac or Linux picker only knows this computer's folders.
  const picksHere =
    pickFolder !== undefined &&
    folderDropTarget({
      localEnvironmentDisabled: isLocalEnvironmentDisabled(),
      environmentId,
      primaryEnvironmentId,
      connection: null,
      isDesktopRenderer: true,
      primaryRunsInWsl:
        window.desktopBridge
          ?.getLocalEnvironmentBootstraps()
          .some(
            (bootstrap) =>
              bootstrap.id === PRIMARY_LOCAL_ENVIRONMENT_ID &&
              typeof bootstrap.runningDistro === "string",
          ) === true,
    }) === "local";

  const go = async (target: ThreadWorkspaceDestination, name: string) => {
    const problem = await open(target);
    toastManager.add(
      problem === null
        ? { type: "success", title: gt`Opened ${{ name }}` }
        : { type: "error", title: gt`Couldn't open ${{ name }}`, description: problem },
    );
  };
  const choose = async () => {
    if (!pickFolder || !picksHere) {
      dispatchCommandPalette({
        _tag: "OpenWorkspaceFolder",
        target: { thread: threadRef, mode: "folder" },
      });
      return;
    }
    const path = await pickFolder().catch(() => {
      toastManager.add({ type: "error", title: gt`Couldn't open the folder picker` });
      return null;
    });
    if (path === null) return;
    await go({ type: "folder", path }, path.split(/[\\/]/).findLast(Boolean) ?? path);
  };

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            size={labelled ? "sm" : "icon-xs"}
            variant={labelled ? "outline" : "ghost"}
            disabled={moving}
            aria-label={gt`Open folder`}
            title={labelled ? undefined : gt`Open folder`}
          />
        }
      >
        <FolderOpenIcon aria-hidden className={labelled ? undefined : "size-3.5"} />
        {labelled ? <T>Open folder</T> : null}
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuItem onClick={() => void choose()}>
          <HardDriveIcon aria-hidden />
          <MenuItemLabel>
            <T>Choose a folder…</T>
          </MenuItemLabel>
        </MenuItem>
        {projects.length > 0 ? (
          <>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>
                <T>Your projects</T>
              </MenuGroupLabel>
              {projects.map((project) => (
                <MenuItem
                  key={project.id}
                  title={project.workspaceRoot}
                  onClick={() => void go({ type: "project", projectId: project.id }, project.title)}
                >
                  <FolderIcon aria-hidden />
                  <MenuItemLabel>{project.title}</MenuItemLabel>
                </MenuItem>
              ))}
            </MenuGroup>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

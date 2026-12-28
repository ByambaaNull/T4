import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { ProjectChangeEntryInput } from "@t3tools/contracts/project";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { toastManager } from "~/components/ui/toast";
import { readLocalApi } from "~/localApi";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import type { useFileLocks } from "./useFileLocks";
import { hasUnsavedProjectFileIn } from "./projectFilesQueryState";

export type FileEntryAction = "new-file" | "new-folder" | "rename" | "trash";

interface NameRequest {
  readonly kind: "new-file" | "new-folder" | "rename";
  /** The folder the entry goes in, "" for the project folder. */
  readonly folder: string;
  readonly path: string;
}

const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Creating, renaming and deleting entries from the tree; null where files are read-only. */
export function useFileEntryActions(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly enabled: boolean;
  /** `to` is null once the entry is in the trash. */
  readonly onMoved: (from: string, to: string | null) => void;
  readonly onCreated: (path: string, kind: "file" | "folder") => void;
  readonly onChanged: () => void;
  readonly locks: ReturnType<typeof useFileLocks>;
}) {
  const { environmentId, cwd } = input;
  const gt = useGT();
  const messages = useMessages();
  const canWrite = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const changeEntry = useAtomCommand(projectEnvironment.changeEntry, { reportFailure: false });
  const [request, setRequest] = useState<NameRequest | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const run = async (
    relativePath: string,
    change: ProjectChangeEntryInput["change"],
  ): Promise<string | null> => {
    const result = await changeEntry({ environmentId, input: { cwd, relativePath, change } });
    if (result._tag === "Success") {
      input.onChanged();
      return null;
    }
    return isAtomCommandInterrupted(result)
      ? gt`The connection dropped. Check the file tree before you try again.`
      : (thrownErrorMessage(squashAtomCommandFailure(result), messages) ?? gt`An error occurred.`);
  };

  const refuseUnsaved = (path: string) => {
    if (!hasUnsavedProjectFileIn(path)) return false;
    toastManager.add({
      type: "error",
      title: gt`${{ name: nameOf(path) }} has unsaved edits`,
      description: gt`Wait for them to save, then try again.`,
    });
    return true;
  };

  const refuseLocked = (path: string) => {
    if (!input.locks.holdsLocked(path)) return false;
    toastManager.add({
      type: "error",
      title: input.locks.isLocked(path)
        ? gt`${{ name: nameOf(path) }} is locked`
        : gt`${{ name: nameOf(path) }} has locked files in it`,
      description: gt`Unlock it first: right-click the file and choose Unlock.`,
    });
    return true;
  };

  const start = (action: FileEntryAction, path: string, isFolder: boolean) => {
    if (action === "trash") {
      void trash(path, isFolder);
      return;
    }
    if (action === "rename" && (refuseLocked(path) || refuseUnsaved(path))) return;
    setError(null);
    setName(action === "rename" ? nameOf(path) : "");
    setRequest({
      kind: action,
      folder: action !== "rename" && isFolder ? path : folderOf(path),
      path,
    });
  };

  const trash = async (path: string, isFolder: boolean) => {
    if (refuseLocked(path) || refuseUnsaved(path)) return;
    const api = readLocalApi();
    if (!api) return;
    const confirmed = await api.dialogs.confirm(
      isFolder
        ? gt`Move the folder "${{ name: nameOf(path) }}" and everything in it to the trash?`
        : gt`Move "${{ name: nameOf(path) }}" to the trash?`,
      { variant: "destructive" },
    );
    if (!confirmed || refuseUnsaved(path)) return;
    const failure = await run(path, { type: "trash" });
    if (failure === null) {
      input.onMoved(path, null);
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`Could not delete ${{ name: nameOf(path) }}`,
      description: failure,
    });
  };

  const submit = async () => {
    const trimmed = name
      .trim()
      .replaceAll("\\", "/")
      .replace(/^\/+|\/+$/g, "");
    if (!request || saving || trimmed === "") return;
    const path = request.folder === "" ? trimmed : `${request.folder}/${trimmed}`;
    if (request.kind === "rename" && path === request.path) {
      setRequest(null);
      return;
    }
    setSaving(true);
    setError(null);
    const failure =
      request.kind === "rename"
        ? await run(request.path, { type: "move", to: path })
        : await run(path, { type: request.kind === "new-file" ? "create-file" : "create-folder" });
    setSaving(false);
    if (failure !== null) {
      setError(failure);
      return;
    }
    setRequest(null);
    if (request.kind === "rename") input.onMoved(request.path, path);
    else input.onCreated(path, request.kind === "new-file" ? "file" : "folder");
  };

  if (!input.enabled || !canWrite) return null;

  const menuItems: ReadonlyArray<ContextMenuItem<FileEntryAction>> = [
    { id: "new-file", label: gt`New file`, separatorBefore: true },
    { id: "new-folder", label: gt`New folder` },
    { id: "rename", label: gt`Rename or move` },
    { id: "trash", label: gt`Delete`, destructive: true },
  ];
  const title =
    request?.kind === "rename"
      ? gt`Rename or move`
      : request?.kind === "new-folder"
        ? gt`New folder`
        : gt`New file`;

  const dialog = (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open && !saving) setRequest(null);
      }}
    >
      <DialogPopup className="max-w-md">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-2">
              <Input
                autoFocus
                dir="ltr"
                value={name}
                aria-label={gt`Name`}
                aria-invalid={error !== null}
                spellCheck={false}
                autoComplete="off"
                onFocus={(event) => {
                  const extension = event.target.value.lastIndexOf(".");
                  event.target.setSelectionRange(
                    0,
                    extension > 0 ? extension : event.target.value.length,
                  );
                }}
                onChange={(event) => setName(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {request?.folder
                  ? gt`In ${{ folder: request.folder }}. Type folder/name to put it in a folder there.`
                  : gt`In the project folder. Type folder/name to put it in a folder.`}
              </p>
              {error !== null ? (
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => setRequest(null)}
            >
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={saving || name.trim() === ""}>
              {request?.kind === "rename" ? gt`Save` : gt`Create`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );

  return { start, menuItems, dialog };
}

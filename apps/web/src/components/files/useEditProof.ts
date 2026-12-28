import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { EditProofResult } from "@t3tools/contracts/editProof";
import { useGT, useMessages } from "gt-react";
import * as Schema from "effect/Schema";
import { useEffect, useRef, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";

export type EditProof = {
  /** The answer that was tested, which tells whether the result is still about what is shown. */
  readonly answer: string;
  readonly command: string;
} & (
  | { readonly status: "running" }
  | { readonly status: "done"; readonly result: EditProofResult }
  | { readonly status: "error"; readonly message: string }
);

/** Runs the project's tests with an edit in place, with a command remembered per project. */
export function useEditProof(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly cwd: string;
  readonly relativePath: string;
}) {
  const { environmentId, cwd, relativePath } = input;
  const gt = useGT();
  const messages = useMessages();
  const allowed = useAtomValue(projectEnvironment.proveEdit.permissionAtom(environmentId));
  const prove = useAtomCommand(projectEnvironment.proveEdit, { reportFailure: false });
  const suggest = useAtomCommand(projectEnvironment.suggestTestCommand, { reportFailure: false });
  const [command, setCommand] = useLocalStorage(
    `t3code.testCommand:${environmentId}:${input.projectId ?? cwd}`,
    "",
    Schema.String,
  );
  const [proof, setProof] = useState<EditProof | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops the tests when the bar unmounts, which also puts the file back
  useEffect(() => () => controllerRef.current?.abort(), []);

  /** False when there is no command to run yet, so the person has to type one. */
  const run = async (answer: string, file: { readonly before: string; readonly after: string }) => {
    const controller = new AbortController();
    controllerRef.current?.abort();
    controllerRef.current = controller;
    let using = command.trim();
    if (using === "") {
      const suggested = await suggest({ environmentId, input: { cwd, relativePath } });
      if (controller.signal.aborted) return true;
      using = suggested._tag === "Success" ? (suggested.value.command ?? "") : "";
      if (using === "") return false;
      setCommand(using);
    }
    const about = { answer, command: using };
    setProof({ ...about, status: "running" });
    const result = await prove(
      { environmentId, input: { cwd, relativePath, ...file, command: using } },
      { signal: controller.signal },
    );
    if (controller.signal.aborted) return true;
    setProof(
      result._tag === "Success"
        ? { ...about, status: "done", result: result.value }
        : {
            ...about,
            status: "error",
            message: isAtomCommandInterrupted(result)
              ? gt`The connection dropped. Try again.`
              : (errorDisplayMessage(squashAtomCommandFailure(result), messages) ??
                gt`The tests could not run.`),
          },
    );
    return true;
  };
  const stop = () => {
    controllerRef.current?.abort();
    setProof(null);
  };

  return { allowed, command, setCommand, proof, run, stop };
}

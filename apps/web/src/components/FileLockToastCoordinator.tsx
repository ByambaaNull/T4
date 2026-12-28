import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react";
import { useEffect, useRef } from "react";

import { useEnvironmentIdentities } from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { toastManager } from "./ui/toast";

/** Says when an agent changed a locked file and it was put back. */
export function FileLockToastCoordinator() {
  const environments = useEnvironmentIdentities();
  return environments.map(({ environmentId }) => (
    <EnvironmentFileLockToasts key={environmentId} environmentId={environmentId} />
  ));
}

function EnvironmentFileLockToasts({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const { data } = useEnvironmentQuery(
    serverEnvironment.fileLocksLive({ environmentId, input: {} }),
    messages,
  );
  const restored = data?.restored;
  const seenRef = useRef<ReadonlySet<string> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- toasts are an external store fed by server events, and the first list is history
  useEffect(() => {
    if (!restored) return;
    const seen = seenRef.current;
    seenRef.current = new Set(restored.map((entry) => entry.id));
    if (seen === null) return;
    for (const entry of restored) {
      if (seen.has(entry.id)) continue;
      const name = entry.relativePath.slice(entry.relativePath.lastIndexOf("/") + 1);
      toastManager.add(
        entry.succeeded
          ? {
              type: "info",
              title: gt`${{ name }} is locked, so T4 undid an AI's change`,
              description: entry.relativePath,
            }
          : {
              type: "error",
              title: gt`An AI changed ${{ name }}, a locked file`,
              description: gt`T4 couldn't put it back. Check ${{ path: entry.relativePath }}.`,
            },
      );
    }
  }, [restored, gt]);
  return null;
}

import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";

import { isCodeLayoutOpen } from "./codeLayout";
import { selectThreadRightPanelState, useRightPanelStore } from "./rightPanelStore";
import { useThreadPopoutStore } from "./threadPopoutStore";

// Threads whose files opened only because the window followed the user there.
const followed = new Map<string, ScopedThreadRef>();
let shown: string | null = null;

const isOpen = (threadRef: ScopedThreadRef) =>
  isCodeLayoutOpen(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef),
  );

/** Shows the thread's files in the code window, whatever its panel was doing before. */
export function followInCodeWindow(threadRef: ScopedThreadRef, alreadyShown: boolean): void {
  const key = scopedThreadKey(threadRef);
  const switchedThread = shown !== null && shown !== key;
  shown = key;
  if (alreadyShown) return;
  if (switchedThread) followed.set(key, threadRef);
  useRightPanelStore.getState().toggleCodeLayout(threadRef);
}

/** Once the window is gone, only the thread it showed last keeps the code layout it gave them. */
export function startCodeWindowFollowing(): () => void {
  return useThreadPopoutStore.subscribe((next, previous) => {
    if (next.codeWindow !== null || previous.codeWindow === null) return;
    for (const [key, threadRef] of followed) {
      if (key !== shown && isOpen(threadRef)) {
        useRightPanelStore.getState().toggleCodeLayout(threadRef);
      }
    }
    followed.clear();
    shown = null;
  });
}

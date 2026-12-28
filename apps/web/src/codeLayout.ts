import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useRightPanelSheetLayout } from "./hooks/useRightPanelSheetLayout";
import {
  selectThreadRightPanelState,
  type ThreadRightPanelState,
  useRightPanelStore,
} from "./rightPanelStore";

export const isCodeLayoutOpen = (
  state: Pick<ThreadRightPanelState, "isOpen" | "codeLayout" | "maximized">,
): boolean => state.isOpen && state.codeLayout !== undefined && state.maximized !== true;

/** The code layout puts files and the editor first and the chat beside them, on wide windows. */
export const showsCodeLayout = (
  state: Pick<ThreadRightPanelState, "isOpen" | "codeLayout" | "maximized">,
  sheetLayout: boolean,
): boolean => isCodeLayoutOpen(state) && !sheetLayout;

export function useCodeLayoutActive(threadRef: ScopedThreadRef | null): boolean {
  const sheetLayout = useRightPanelSheetLayout();
  return useRightPanelStore((store) =>
    showsCodeLayout(selectThreadRightPanelState(store.byThreadKey, threadRef), sheetLayout),
  );
}

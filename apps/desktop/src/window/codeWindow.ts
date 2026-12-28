import * as Electron from "electron";

import { isOverDock } from "./codeWindowPlacement.ts";

/**
 * Reports when the user drags the editor's window onto the main window, drops it there, or
 * unplugs its screen. Linux has no `will-move` or `moved` event, so there only the last applies.
 */
export function trackCodeWindow(input: {
  readonly main: Electron.BrowserWindow;
  readonly child: Electron.BrowserWindow;
  readonly send: (event: "over" | "away" | "dock") => void;
  readonly onSettled: () => void;
}): void {
  const { main, child, send, onSettled } = input;
  const displayId = (window: Electron.BrowserWindow) =>
    Electron.screen.getDisplayMatching(window.getBounds()).id;
  // Where the window last rested. Windows moves it by itself when its screen goes away.
  let restingDisplay = displayId(child);
  let isOver = false;
  child.on("will-move", () => {
    const over =
      main.isVisible() &&
      !main.isMinimized() &&
      isOverDock({
        cursor: Electron.screen.getCursorScreenPoint(),
        mainBounds: main.getBounds(),
        cameFromMainDisplay: restingDisplay === displayId(main),
      });
    if (over === isOver) return;
    isOver = over;
    send(over ? "over" : "away");
  });
  child.on("moved", () => {
    if (isOver) {
      isOver = false;
      send("dock");
      return;
    }
    restingDisplay = displayId(child);
    onSettled();
  });
  child.on("resized", onSettled);
  child.on("maximize", () => {
    restingDisplay = displayId(child);
    onSettled();
  });
  child.on("unmaximize", onSettled);
  const onDisplayRemoved = (_event: Electron.Event, display: Electron.Display) => {
    if (display.id === restingDisplay && Electron.screen.getAllDisplays().length > 0) send("dock");
  };
  Electron.screen.on("display-removed", onDisplayRemoved);
  child.once("closed", () => Electron.screen.removeListener("display-removed", onDisplayRemoved));
}

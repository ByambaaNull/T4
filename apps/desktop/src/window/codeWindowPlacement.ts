import type { DesktopWindowBounds } from "../settings/DesktopAppSettings.ts";

/** On T4's own screen the two windows overlap, so only its title bar takes the editor back. */
const SAME_DISPLAY_DOCK_HEIGHT = 48;

type Rectangle = DesktopWindowBounds;

export interface CodeWindowPlacement {
  readonly bounds: Rectangle;
  readonly isMaximized: boolean;
}

const contains = (area: Rectangle, point: { readonly x: number; readonly y: number }) =>
  point.x >= area.x &&
  point.x < area.x + area.width &&
  point.y >= area.y &&
  point.y < area.y + area.height;

const centerOf = (area: Rectangle) => ({
  x: area.x + area.width / 2,
  y: area.y + area.height / 2,
});

/** Beside the main window on another screen when there is one, else where the user left it. */
export function resolveCodeWindowPlacement(input: {
  readonly saved: CodeWindowPlacement | null;
  /** The usable area of each connected screen. */
  readonly workAreas: ReadonlyArray<Rectangle>;
  readonly mainWorkArea: Rectangle;
  readonly defaultSize: { readonly width: number; readonly height: number };
}): CodeWindowPlacement {
  const { saved, workAreas, mainWorkArea, defaultSize } = input;
  const others = workAreas.filter((area) => area.x !== mainWorkArea.x || area.y !== mainWorkArea.y);
  const savedArea = saved && workAreas.find((area) => contains(area, centerOf(saved.bounds)));
  if (saved && savedArea && (others.length === 0 || others.includes(savedArea))) return saved;
  const [other] = others;
  if (other) return { bounds: other, isMaximized: true };
  const width = Math.min(defaultSize.width, mainWorkArea.width);
  const height = Math.min(defaultSize.height, mainWorkArea.height);
  return {
    bounds: {
      x: Math.round(mainWorkArea.x + (mainWorkArea.width - width) / 2),
      y: Math.round(mainWorkArea.y + (mainWorkArea.height - height) / 2),
      width,
      height,
    },
    isMaximized: false,
  };
}

export function isOverDock(input: {
  readonly cursor: { readonly x: number; readonly y: number };
  readonly mainBounds: Rectangle;
  readonly cameFromMainDisplay: boolean;
}): boolean {
  const { cursor, mainBounds, cameFromMainDisplay } = input;
  return contains(
    cameFromMainDisplay ? { ...mainBounds, height: SAME_DISPLAY_DOCK_HEIGHT } : mainBounds,
    cursor,
  );
}

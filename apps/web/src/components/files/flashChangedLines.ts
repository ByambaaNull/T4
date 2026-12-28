const FLASH_MS = 1100;
const STAGGER_MS = 22;
const MAX_STAGGER_MS = 330;

/** Washes the lines an accepted edit wrote, top to bottom, so the eye finds what changed. */
export function flashChangedLines(surface: HTMLElement | null, lines: ReadonlyArray<number>): void {
  const view = surface?.ownerDocument.defaultView;
  const root = surface?.querySelector("diffs-container")?.shadowRoot;
  if (!view || !root || lines.length === 0) return;
  // The editor draws the new rows in the next frame.
  view.requestAnimationFrame(() =>
    view.requestAnimationFrame(() => {
      lines.forEach((line, index) => {
        root.querySelector(`[data-line="${line}"]`)?.animate(
          [
            {
              boxShadow:
                "inset 3px 0 0 var(--success), inset 0 0 0 100vmax color-mix(in srgb, var(--success) 26%, transparent)",
            },
            {
              boxShadow: "inset 3px 0 0 transparent, inset 0 0 0 100vmax transparent",
            },
          ],
          {
            duration: FLASH_MS,
            delay: Math.min(index * STAGGER_MS, MAX_STAGGER_MS),
            easing: "cubic-bezier(0.4, 0, 0.2, 1)",
            fill: "backwards",
          },
        );
      });
    }),
  );
}

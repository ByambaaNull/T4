import type { CSSProperties } from "react";

import type { ProviderInstanceEntry } from "~/providerInstances";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { useVisualEffects } from "~/visualEffects";
import { providerWaveColor } from "./providerWaveColor";

/** A light that travels around the composer while its AI works, in that AI's color. */
export function ComposerLiveEdge({ entry }: { readonly entry: ProviderInstanceEntry | undefined }) {
  const effects = useVisualEffects();
  if (effects !== "full") return null;
  const color = providerWaveColor(entry);
  return (
    <span
      aria-hidden
      className="composer-live-edge"
      style={color === null ? undefined : ({ "--live-edge-color": color } as CSSProperties)}
    >
      <span ref={observeVisibleAnimation} />
    </span>
  );
}

import type { VisualEffects } from "@t3tools/contracts/settings";

import { useMediaQuery } from "./hooks/useMediaQuery";
import { useClientSettings } from "./hooks/useSettings";

/** The chosen effects level, or "off" while the system asks for reduced motion. */
export function useVisualEffects(): VisualEffects {
  const effects = useClientSettings((settings) => settings.visualEffects);
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  return prefersReducedMotion ? "off" : effects;
}

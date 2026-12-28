import type { ProviderInstanceEntry } from "~/providerInstances";
import { normalizeProviderAccentColor } from "~/providerInstances";
import { providerLogoColor } from "./ProviderInstanceIcon";

/** The color an AI's effects use: the one you gave it, else its logo's, else null for text color. */
export function providerWaveColor(entry: ProviderInstanceEntry | null | undefined): string | null {
  if (!entry) return null;
  return normalizeProviderAccentColor(entry.accentColor) ?? providerLogoColor(entry.driverKind);
}

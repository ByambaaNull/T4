import type { CodeEditUsage } from "@t3tools/contracts/codeEdit";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { useGT, useLocale } from "gt-react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

/** Edits cost fractions of a cent, so two decimals would show most of them as free. */
export const formatEditCost = (usd: number, locale: string) =>
  new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    ...(usd > 0 && usd < 0.1 ? { maximumSignificantDigits: 2 } : {}),
  }).format(usd);

export function CodeEditUsageLabel({ usage }: { readonly usage: CodeEditUsage }) {
  const gt = useGT();
  const locale = useLocale();
  const tokens = formatTokens(usage.inputTokens + usage.outputTokens, locale);
  const cost = usage.costUsd === null ? null : formatEditCost(usage.costUsd, locale);
  const label =
    cost === null
      ? usage.estimated
        ? gt`about ${{ tokens }} tokens`
        : gt`${{ tokens }} tokens`
      : usage.estimated
        ? gt`about ${{ tokens }} tokens, ${{ cost }}`
        : gt`${{ tokens }} tokens, ${{ cost }}`;
  const sent = formatTokens(usage.inputTokens, locale);
  const written = formatTokens(usage.outputTokens, locale);
  return (
    <SharedTooltipTrigger
      render={
        <span className="shrink-0 cursor-default text-xs text-muted-foreground tabular-nums" />
      }
      label={
        cost === null
          ? gt`${{ sent }} sent, ${{ written }} written. The price of this model is not known.`
          : gt`${{ sent }} sent, ${{ written }} written. The price is what the API would charge; a subscription covers it.`
      }
    >
      {label}
    </SharedTooltipTrigger>
  );
}

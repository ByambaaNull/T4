const KEY = "t4.reportSeen";
const SAME_VISIT_MS = 3_600_000;

/**
 * Where the report starts by default: when the user opened it the time before, or null the first
 * time. Opening it again within the hour counts as the same visit, so nothing drops out of it.
 */
export function openReport(now: number): number | null {
  const [openedAt = 0, before = 0] = (localStorage.getItem(KEY) ?? "").split(",").map(Number);
  const start = now - openedAt < SAME_VISIT_MS ? before : openedAt;
  if (start !== before || openedAt === 0) localStorage.setItem(KEY, `${now},${start}`);
  return start > 0 ? start : null;
}

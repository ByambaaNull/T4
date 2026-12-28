import { createFileRoute } from "@tanstack/react-router";

import { WatchPage, type WatchSearch } from "../components/watch/WatchPage";

export const Route = createFileRoute("/_chat/watch")({
  validateSearch: (raw: Record<string, unknown>): WatchSearch =>
    raw.view === "report" ? { view: "report" } : {},
  component: WatchPage,
});

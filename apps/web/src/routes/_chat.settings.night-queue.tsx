import { createFileRoute } from "@tanstack/react-router";
import { NightQueueSettings } from "../components/settings/NightQueueSettings";

export const Route = createFileRoute("/_chat/settings/night-queue")({
  component: NightQueueSettings,
});

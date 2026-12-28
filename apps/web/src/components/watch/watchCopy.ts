import type { WatchActivity, WatchState } from "@t3tools/contracts/teamWatch";
import { msg } from "gt-react";

export const WATCH_STATE_LABELS = {
  needsYou: msg({ context: "what an AI is doing" })`Needs you`,
  stuck: msg({ context: "what an AI is doing" })`Looks stuck`,
  checking: msg({ context: "what an AI is doing" })`Testing`,
  working: msg({ context: "what an AI is doing" })`Working`,
  failed: msg({ context: "what an AI is doing" })`Failed`,
  stopped: msg({ context: "what an AI is doing" })`Stopped`,
  finished: msg({ context: "what an AI is doing" })`Finished`,
} satisfies Record<WatchState, unknown>;

export const WATCH_ACTIVITY_LABELS = {
  command: msg({ context: "what an AI is doing" })`Running`,
  edit: msg({ context: "what an AI is doing" })`Changing`,
  read: msg({ context: "what an AI is doing" })`Reading`,
  search: msg({ context: "what an AI is doing" })`Searching`,
  think: msg({ context: "what an AI is doing" })`Thinking`,
  write: msg({ context: "what an AI is doing" })`Writing an answer`,
  team: msg({ context: "what an AI is doing" })`Talking to its helpers`,
  tool: msg({ context: "what an AI is doing" })`Using`,
} satisfies Record<WatchActivity["kind"], unknown>;

export const WATCH_STATE_COLORS: Readonly<Record<WatchState, string>> = {
  needsYou: "text-warning-foreground",
  stuck: "text-warning-foreground",
  checking: "text-info-foreground",
  working: "text-info-foreground",
  failed: "text-destructive-foreground",
  stopped: "text-muted-foreground",
  finished: "text-success-foreground",
};

/** Paths show their end, which is the part that differs. */
export const shortDetail = ({ kind, detail }: WatchActivity) =>
  (kind === "edit" || kind === "read") && /[\\/]/u.test(detail)
    ? detail.split(/[\\/]/u).slice(-2).join("/")
    : detail;

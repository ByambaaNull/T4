import {
  EXTRA_JOBS,
  type SavedTeam,
  starterTeams,
  type TeamChoice,
} from "@t3tools/client-runtime/ai-team";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";

import { useLocalStorage } from "../../hooks/useLocalStorage";

const NO_SAVED_TEAM: SavedTeam = {};
const SavedRole = Schema.optional(Schema.NullOr(Schema.String));
const SavedTeamSchema = Schema.Struct({
  leader: SavedRole,
  builder: SavedRole,
  researcher: SavedRole,
  tester: SavedRole,
  backup: SavedRole,
  smart: Schema.optional(
    Schema.NullOr(
      Schema.Struct({ easy: Schema.NullOr(Schema.String), hard: Schema.NullOr(Schema.String) }),
    ),
  ),
  tokenLimit: Schema.optional(Schema.NullOr(Schema.Number)),
  fixRounds: Schema.optional(Schema.NullOr(Schema.Number)),
  extra: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.Number,
        kind: Schema.Literals(EXTRA_JOBS),
        name: Schema.optional(Schema.String),
        work: Schema.optional(Schema.String),
        mention: Schema.NullOr(Schema.String),
      }),
    ),
  ),
});
const NamedTeamsSchema = Schema.Array(
  Schema.Struct({ name: Schema.String, team: SavedTeamSchema }),
);
type NamedTeams = typeof NamedTeamsSchema.Type;
const NO_NAMED_TEAMS: NamedTeams = [];

/** The team last set up in the Team dialog. */
export const useCurrentTeam = () =>
  useLocalStorage("t3code:ai-team:v1", NO_SAVED_TEAM, SavedTeamSchema);

/** Teams the user saved, and ready-made ones they have not replaced by the same name. */
export function useNamedTeams(choices: ReadonlyArray<TeamChoice>) {
  const gt = useGT();
  const [named, setNamed] = useLocalStorage(
    "t3code:ai-team:named:v1",
    NO_NAMED_TEAMS,
    NamedTeamsSchema,
  );
  const starters = starterTeams(choices);
  const isSaved = (title: string) => named.some((entry) => entry.name === title);
  const ready = [
    { name: gt`Cheap team`, team: starters.cheap },
    { name: gt`Best team`, team: starters.best },
    { name: gt`Bug hunt`, team: starters.bugHunt },
  ].filter((entry) => !isSaved(entry.name));
  return { teams: [...ready, ...named], named, setNamed, isSaved };
}

import { COPY_TARGET_DRIVERS } from "@t3tools/client-runtime/skills-matrix";
import {
  type MarketAudit,
  type MarketSkill,
  type MarketSkillPreview,
  marketSkillRisk,
} from "@t3tools/contracts/agentTools";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useRef, useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const PROGRAM_FILE = /\.(?:sh|bash|ps1|bat|cmd|py|js|mjs|cjs|ts|rb|exe|dll|vbs)$/i;

interface SkillMarketProps {
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly onInstalled: () => void;
}

/** Finds skills in the open skills.sh directory. Nothing is saved until the user has looked inside. */
export function SkillMarketSection(props: SkillMarketProps) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = props;
  const search = useAtomCommand(serverEnvironment.searchSkillMarket, { reportFailure: false });
  const allowed = useAtomValue(serverEnvironment.installMarketSkill.permissionAtom(environmentId));
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [found, setFound] = useState<ReadonlyArray<MarketSkill> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<MarketSkill | null>(null);

  const run = async () => {
    const wanted = query.trim();
    if (wanted.length === 0 || searching) return;
    setSearching(true);
    setError(null);
    const result = await search({ environmentId, input: { query: wanted } });
    setSearching(false);
    if (result._tag === "Success") setFound(result.value);
    else {
      setFound(null);
      setError(formatEnvironmentQueryError(result.cause, m));
    }
  };

  return (
    <SettingsSection
      id="skill-market"
      title={gt`Skill market`}
      description={
        <T>
          Free skills from the open skills.sh directory. Anyone can publish there, so look inside
          before you install. Your search words are sent to skills.sh.
        </T>
      }
      headerAction={
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void run();
          }}
        >
          <Input
            type="search"
            size="sm"
            className="w-44"
            maxLength={100}
            value={query}
            disabled={!allowed}
            placeholder={gt`Search the market`}
            aria-label={gt`Search the skill market`}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={!allowed || searching || query.trim().length === 0}
          >
            {searching ? <Spinner size="sm" /> : <SearchIcon aria-hidden />}
            <T>Search</T>
          </Button>
        </form>
      }
    >
      {error !== null ? (
        <SettingsRow title={<T>Couldn't search the skill market</T>} description={error} />
      ) : found === null ? (
        <SettingsRow title={<T>Search for what you need, like unity, testing or web design</T>} />
      ) : found.length === 0 ? (
        <SettingsRow title={<T>No skills found. Try fewer or simpler words.</T>} />
      ) : null}
      {found?.map((skill) => (
        <SettingsRow
          key={`${skill.source}/${skill.slug}`}
          title={
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 truncate">{skill.name}</span>
              <RiskBadge audits={skill.audits} />
            </span>
          }
          description={gt`${{ source: skill.source }} · ${{ installs: skill.installs.toLocaleString() }} installs`}
          control={
            <Button
              size="sm"
              variant="outline"
              aria-label={gt`Look inside ${{ skill: skill.name }}`}
              onClick={() => setOpen(skill)}
            >
              <T context="opens a skill to read it before installing">Look inside</T>
            </Button>
          }
        />
      ))}
      <Dialog open={open !== null} onOpenChange={(next) => next || setOpen(null)}>
        <DialogPopup>
          {open === null ? null : (
            <MarketSkillDetails
              key={`${open.source}/${open.slug}`}
              {...props}
              skill={open}
              onClose={() => setOpen(null)}
            />
          )}
        </DialogPopup>
      </Dialog>
    </SettingsSection>
  );
}

function RiskBadge(props: {
  readonly audits: ReadonlyArray<MarketAudit>;
  readonly hiddenText?: boolean;
}) {
  const risk = marketSkillRisk(props.audits, props.hiddenText);
  if (risk === "safe")
    return (
      <Badge variant="success">
        <T context="safety scan result of a skill">Scans OK</T>
      </Badge>
    );
  if (risk === "unknown")
    return (
      <Badge variant="outline">
        <T context="safety scan result of a skill">Not scanned</T>
      </Badge>
    );
  return (
    <Badge variant={risk === "blocked" ? "error" : "warning"}>
      {risk === "blocked" ? (
        <T context="safety scan result of a skill">Dangerous</T>
      ) : (
        <T context="safety scan result of a skill">Check first</T>
      )}
    </Badge>
  );
}

function MarketSkillDetails(
  props: SkillMarketProps & { readonly skill: MarketSkill; readonly onClose: () => void },
) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, skill } = props;
  const preview = useAtomCommand(serverEnvironment.previewMarketSkill, { reportFailure: false });
  const install = useAtomCommand(serverEnvironment.installMarketSkill, { reportFailure: false });
  const [inside, setInside] = useState<MarketSkillPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<ReadonlyArray<ProviderInstanceId>>([]);
  const [accepted, setAccepted] = useState(false);
  const [installing, setInstalling] = useState(false);
  const agents = props.providers.filter(
    (provider) => provider.enabled && COPY_TARGET_DRIVERS.has(provider.driver),
  );

  const load = async () => {
    setError(null);
    setAccepted(false);
    const result = await preview({
      environmentId,
      input: { source: skill.source, slug: skill.slug },
    });
    if (result._tag === "Success") setInside(result.value);
    else setError(formatEnvironmentQueryError(result.cause, m));
  };
  const started = useRef(false);
  const startOnce = (node: HTMLElement | null) => {
    if (node === null || started.current) return;
    started.current = true;
    void load();
  };

  const risk = inside === null ? null : marketSkillRisk(inside.audits, inside.hiddenText);
  const programs = inside?.files.filter((file) => PROGRAM_FILE.test(file.path)) ?? [];
  const [first, ...others] = chosen;
  const save = async () => {
    if (inside === null || first === undefined) return;
    setInstalling(true);
    const result = await install({
      environmentId,
      input: {
        source: skill.source,
        slug: skill.slug,
        digest: inside.digest,
        to: [first, ...others],
        acceptRisk: accepted,
      },
    });
    setInstalling(false);
    if (result._tag === "Failure") {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    props.onInstalled();
    toastManager.add({
      type: "success",
      title: gt`Installed ${{ skill: result.value.name }}`,
      description: gt`New chats can use it.`,
    });
    props.onClose();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{skill.name}</DialogTitle>
        <DialogDescription>{skill.source}</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div ref={startOnce} className="grid gap-4 text-sm">
          {error === null ? null : (
            <div role="alert" className="text-destructive">
              {error}
            </div>
          )}
          {inside === null ? (
            error === null ? (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Spinner size="sm" />
                <T>Reading the skill…</T>
              </div>
            ) : (
              <Button size="sm" variant="outline" onClick={() => void load()}>
                <T>Try again</T>
              </Button>
            )
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <RiskBadge audits={inside.audits} hiddenText={inside.hiddenText} />
                <span className="text-muted-foreground">
                  {inside.audits.length === 0
                    ? gt`No safety scanner has checked it.`
                    : inside.audits.map(({ scanner, risk }) => `${scanner}: ${risk}`).join(" · ")}
                </span>
              </div>
              {inside.hiddenText ? (
                <div className="text-destructive">
                  <T>It has hidden text that you can't see but an AI can read.</T>
                </div>
              ) : null}
              {programs.length > 0 ? (
                <div>
                  <T>It has programs an AI could run on your computer:</T>{" "}
                  <span className="break-all text-muted-foreground">
                    {programs.map((file) => file.path).join(", ")}
                  </span>
                </div>
              ) : null}
              <div className="grid gap-2">
                <div className="font-medium">
                  <T>What it tells the AI</T>
                </div>
                <pre
                  tabIndex={0}
                  className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-3 text-xs"
                >
                  {inside.text}
                </pre>
                <details className="text-muted-foreground">
                  <summary>{gt`All files (${{ count: inside.files.length }})`}</summary>
                  <ul className="break-all pt-2 text-xs">
                    {inside.files.map((file) => (
                      <li key={file.path}>{file.path}</li>
                    ))}
                  </ul>
                </details>
              </div>
              {risk === "blocked" ? (
                <div className="text-destructive">
                  <T>A scanner rated it critical, so T4 won't install it.</T>
                </div>
              ) : (
                <>
                  <fieldset className="grid gap-2">
                    <legend className="pb-2 font-medium">
                      <T>Give it to</T>
                    </legend>
                    {agents.map((agent) => (
                      <label key={agent.instanceId} className="flex items-center gap-2">
                        <Checkbox
                          checked={chosen.includes(agent.instanceId)}
                          onCheckedChange={(checked) =>
                            setChosen(
                              checked === true
                                ? [...chosen, agent.instanceId]
                                : chosen.filter((id) => id !== agent.instanceId),
                            )
                          }
                        />
                        {agent.displayName ?? agent.driver}
                      </label>
                    ))}
                  </fieldset>
                  {risk === "safe" ? null : (
                    <label className="flex items-start gap-2">
                      <Checkbox
                        className="mt-0.5"
                        checked={accepted}
                        onCheckedChange={(checked) => setAccepted(checked === true)}
                      />
                      <span>
                        <T>
                          I looked at it and want it anyway. An AI will follow it with full access
                          to my files.
                        </T>
                      </span>
                    </label>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" onClick={props.onClose}>
          <T>Cancel</T>
        </Button>
        <Button
          disabled={
            installing ||
            risk === null ||
            risk === "blocked" ||
            first === undefined ||
            (risk !== "safe" && !accepted)
          }
          onClick={() => void save()}
        >
          {installing ? <Spinner size="sm" /> : null}
          <T context="installs a skill">Install</T>
        </Button>
      </DialogFooter>
    </>
  );
}

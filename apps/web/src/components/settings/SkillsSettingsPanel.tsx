import { useAtomValue } from "@effect/atom-react";
import {
  listSkills,
  type SkillEntry,
  withSkillSwitched,
} from "@t3tools/client-runtime/skills-matrix";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { T, useGT, useMessages } from "gt-react";
import { CopyIcon } from "lucide-react";
import { useState } from "react";

import { useManagedPolicy } from "../../state/managedPolicy";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { SkillMarketSection } from "./SkillMarketSection";
import { useSettingsScope } from "./SettingsScopeContext";

const NO_SKILLS_OFF: ReadonlyArray<string> = [];

/** Settings → Skills: every agent's skills in one list, to switch off or copy between agents. */
export function SkillsSettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  return (
    <SettingsPageContainer>
      {environment === null ? (
        <SettingsSection id="skills" title={gt`Skills`}>
          {null}
        </SettingsSection>
      ) : (
        <SkillRows key={environment.environmentId} environmentId={environment.environmentId} />
      )}
    </SettingsPageContainer>
  );
}

function SkillRows({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const { scope } = useSettingsScope();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const installed = useEnvironmentQuery(
    serverEnvironment.installedSkills({ environmentId, input: {} }),
    m,
  );
  const canCopy = useAtomValue(serverEnvironment.copySkill.permissionAtom(environmentId));
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const policy = useManagedPolicy(environmentId);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const copySkill = useAtomCommand(serverEnvironment.copySkill, { reportFailure: false });
  const [search, setSearch] = useState("");
  const [switching, setSwitching] = useState<string | null>(null);
  const [copying, setCopying] = useState<string | null>(null);
  const removeSkill = useAtomCommand(serverEnvironment.removeMarketSkill, { reportFailure: false });
  const [removing, setRemoving] = useState<SkillEntry | null>(null);
  const [deleting, setDeleting] = useState(false);

  const projectScoped = scope.kind === "project" || scope.kind === "checkout";
  const disabledSkills = settings?.disabledSkills ?? NO_SKILLS_OFF;
  const canSwitch =
    settings !== null &&
    canWriteSettings &&
    !projectScoped &&
    !isManagedSettingPath(policy, "disabledSkills");
  const skills = listSkills(config?.providers ?? [], installed.data ?? [], disabledSkills);
  const wanted = search.trim().toLowerCase();
  const shown = skills.filter(
    (skill) =>
      wanted.length === 0 ||
      skill.name.toLowerCase().includes(wanted) ||
      (skill.description ?? "").toLowerCase().includes(wanted),
  );

  const setOn = async (skill: SkillEntry, on: boolean) => {
    setSwitching(skill.name);
    const result = await updateSettings({
      environmentId,
      input: { patch: { disabledSkills: withSkillSwitched(disabledSkills, skill.name, on) } },
    });
    setSwitching(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't change ${{ skill: skill.name }}`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    }
  };
  const copy = async (
    skill: SkillEntry,
    from: ProviderInstanceId,
    to: SkillEntry["copyTo"][number],
  ) => {
    setCopying(skill.name);
    const result = await copySkill({
      environmentId,
      input: { from, to: to.instanceId, name: skill.name },
    });
    setCopying(null);
    installed.refresh();
    toastManager.add(
      result._tag === "Failure"
        ? {
            type: "error",
            title: gt`Couldn't copy ${{ skill: skill.name }}`,
            description: formatEnvironmentQueryError(result.cause, m),
          }
        : {
            type: "success",
            title: gt`Copied ${{ skill: skill.name }} to ${{ agent: to.label }}`,
            description: result.value.path,
          },
    );
  };

  const remove = async (skill: SkillEntry) => {
    setDeleting(true);
    const results = await Promise.all(
      skill.fromMarket.map((input) => removeSkill({ environmentId, input })),
    );
    setDeleting(false);
    setRemoving(null);
    installed.refresh();
    const failed = results.find((result) => result._tag === "Failure");
    toastManager.add(
      failed?._tag === "Failure"
        ? {
            type: "error",
            title: gt`Couldn't remove ${{ skill: skill.name }}`,
            description: formatEnvironmentQueryError(failed.cause, m),
          }
        : { type: "success", title: gt`Removed ${{ skill: skill.name }}` },
    );
  };

  return (
    <>
      <SkillMarketSection
        environmentId={environmentId}
        providers={config?.providers ?? []}
        onInstalled={installed.refresh}
      />
      <SettingsSection
        id="skills"
        title={gt`Skills`}
        description={
          <T>
            Every skill your agents can use. Turning one off hides it from Claude, Codex, OpenCode
            and GitHub Copilot in new sessions. Copying never replaces a skill or changes the
            original.
          </T>
        }
        headerAction={
          <Input
            type="search"
            size="sm"
            className="w-44"
            value={search}
            placeholder={gt`Search skills`}
            aria-label={gt`Search skills`}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        }
      >
        {projectScoped ? (
          <SettingsRow
            title={<T>These switches apply to the whole environment</T>}
            description={<T>Select All projects to change them.</T>}
          />
        ) : null}
        {installed.error !== null ? (
          <SettingsRow title={<T>Couldn't read your skills</T>} description={installed.error} />
        ) : installed.data === null ? (
          <SettingsRow title={<T>Reading your skills…</T>} />
        ) : shown.length === 0 ? (
          <SettingsRow
            title={
              skills.length === 0 ? <T>No skills found yet</T> : <T>No skills match your search</T>
            }
            description={
              skills.length === 0 ? (
                <T>Turn on an agent in Providers to see the skills in its folder.</T>
              ) : undefined
            }
          />
        ) : null}
        {shown.map((skill) => {
          const { copyFrom } = skill;
          return (
            <SettingsRow
              key={skill.name}
              title={
                <span className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 truncate">{skill.name}</span>
                  <span className="inline-flex shrink-0 items-center gap-1">
                    {skill.agents.map((agent) => (
                      <ProviderInstanceIcon
                        key={agent.instanceId}
                        driverKind={agent.driver}
                        displayName={agent.label}
                        badgeContent="none"
                        iconClassName="size-3.5"
                      />
                    ))}
                  </span>
                </span>
              }
              description={
                <>
                  <span className="block">
                    {skill.agents.map(({ label }) => label).join(" · ")}
                  </span>
                  {skill.description === undefined ? null : (
                    <span className="line-clamp-2">{skill.description}</span>
                  )}
                </>
              }
              control={
                <div className="flex items-center gap-3">
                  {skill.fromMarket.length > 0 ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!canCopy || deleting}
                      aria-label={gt`Remove ${{ skill: skill.name }}`}
                      onClick={() => setRemoving(skill)}
                    >
                      <T context="deletes a skill that came from the skill market">Remove</T>
                    </Button>
                  ) : null}
                  {copyFrom !== undefined && skill.copyTo.length > 0 ? (
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={!canCopy || copying !== null}
                            aria-label={gt`Copy ${{ skill: skill.name }} to another agent`}
                          />
                        }
                      >
                        {copying === skill.name ? <Spinner size="sm" /> : <CopyIcon aria-hidden />}
                        <T context="copies a skill to another agent">Copy to</T>
                      </MenuTrigger>
                      <MenuPopup align="end">
                        {skill.copyTo.map((agent) => (
                          <MenuItem
                            key={agent.instanceId}
                            onClick={() => void copy(skill, copyFrom, agent)}
                          >
                            {agent.label}
                          </MenuItem>
                        ))}
                      </MenuPopup>
                    </Menu>
                  ) : null}
                  <Switch
                    checked={skill.on}
                    disabled={!canSwitch || switching !== null}
                    aria-label={gt`Use ${{ skill: skill.name }}`}
                    onCheckedChange={(on) => void setOn(skill, on)}
                  />
                </div>
              }
            />
          );
        })}
      </SettingsSection>
      <AlertDialog open={removing !== null} onOpenChange={(open) => open || setRemoving(null)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Remove ${{ skill: removing?.name ?? "" }}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This deletes the skill's folder from every AI that got it from the market, with any
                changes made to it. You can install it again.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>
              <T>Cancel</T>
            </Button>
            <Button
              variant="destructive"
              disabled={deleting}
              onClick={() => {
                if (removing !== null) void remove(removing);
              }}
            >
              <T context="deletes a skill that came from the skill market">Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { DEFAULT_PHONE_ALERTS, type PhoneAlerts } from "@t3tools/contracts/settings";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useManagedPolicy } from "../../state/managedPolicy";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";

/** Long and random, because anyone who knows a topic can read what is sent to it. */
const newTopic = () =>
  `t4-${Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;

export function PhoneAlertSettings() {
  const { environment } = useSettingsScope();
  return environment === null ? null : (
    <PhoneAlertRows key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function PhoneAlertRows({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const policy = useManagedPolicy(environmentId);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const canTest = useAtomValue(serverEnvironment.testPhoneAlert.permissionAtom(environmentId));
  const test = useAtomCommand(serverEnvironment.testPhoneAlert, { reportFailure: false });
  const [testing, setTesting] = useState(false);
  const alerts = settings?.phoneAlerts ?? DEFAULT_PHONE_ALERTS;
  const disabled = settings === null || !canWrite || isManagedSettingPath(policy, "phoneAlerts");

  const change = async (next: Partial<PhoneAlerts>) => {
    const result = await updateSettings({
      environmentId,
      input: { patch: { phoneAlerts: { ...alerts, ...next } } },
    });
    if (result._tag === "Failure")
      toastManager.add({
        type: "error",
        title: gt`Couldn't change phone alerts`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
  };
  const sendTest = async () => {
    setTesting(true);
    const result = await test({ environmentId, input: {} });
    setTesting(false);
    if (result._tag === "Failure")
      toastManager.add({
        type: "error",
        title: gt`The test alert was not sent`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    else toastManager.add({ type: "success", title: gt`Test alert sent` });
  };

  return (
    <>
      <SettingsRow
        {...searchableSetting("phone-alerts")}
        description={
          <T>
            Get a message on your phone when an AI needs you, looks stuck, fails or finishes. It
            uses the free ntfy app. The name of the chat is sent through the server below.
          </T>
        }
        control={
          <Switch
            checked={alerts.enabled}
            disabled={disabled}
            aria-label={gt`Phone alerts`}
            onCheckedChange={(enabled) =>
              void change({ enabled, topic: alerts.topic === "" ? newTopic() : alerts.topic })
            }
          />
        }
      />
      {alerts.enabled ? (
        <>
          <SettingsRow
            title={<T>Your topic</T>}
            description={
              <T>
                Install ntfy on your phone, press +, and type this topic. Keep it private: anyone
                who knows it can read your alerts.
              </T>
            }
            control={
              <div className="flex w-full flex-wrap items-center gap-2 sm:w-80">
                <DraftInput
                  size="sm"
                  dir="ltr"
                  maxLength={64}
                  value={alerts.topic}
                  disabled={disabled}
                  aria-label={gt`Topic`}
                  onCommit={(value) => {
                    const topic = value.trim();
                    if (/^[\w-]{1,64}$/.test(topic)) void change({ topic });
                    else
                      toastManager.add({
                        type: "error",
                        title: gt`Use only letters, numbers, - and _ in a topic`,
                      });
                  }}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canTest || testing}
                  onClick={() => void sendTest()}
                >
                  <T>Send a test</T>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => void change({ topic: newTopic() })}
                >
                  <T>New topic</T>
                </Button>
              </div>
            }
          />
          <SettingsRow
            title={<T>Alert server</T>}
            description={<T>Leave this as it is unless you run your own ntfy server.</T>}
            control={
              <div className="w-full sm:w-80">
                <DraftInput
                  size="sm"
                  dir="ltr"
                  maxLength={300}
                  value={alerts.server}
                  disabled={disabled}
                  aria-label={gt`Alert server`}
                  onCommit={(value) => {
                    const server = value.trim() || DEFAULT_PHONE_ALERTS.server;
                    if (/^https?:\/\/[^\s/]+/i.test(server)) void change({ server });
                    else
                      toastManager.add({
                        type: "error",
                        title: gt`The address must start with https:// or http://`,
                      });
                  }}
                />
              </div>
            }
          />
        </>
      ) : null}
    </>
  );
}

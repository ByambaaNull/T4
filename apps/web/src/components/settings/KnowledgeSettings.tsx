import { configOf } from "@t3tools/client-runtime/tools-settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { McpServers } from "@t3tools/contracts/agentTools";
import { KNOWLEDGE_SOURCES, type KnowledgeSource } from "@t3tools/shared/knowledgeSources";
import { useGT } from "gt-react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

/** Switches for the online libraries T4 knows, so nobody has to type their addresses. */
export function KnowledgeSettings(props: {
  readonly environmentId: EnvironmentId;
  readonly configs: McpServers;
  readonly canEdit: boolean;
}) {
  const gt = useGT();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const rows: ReadonlyArray<{ name: KnowledgeSource; title: string; description: string }> = [
    {
      name: "context7",
      title: gt`Library docs (Context7)`,
      description: gt`AIs look up the current docs for the version your project uses. Signing in is optional.`,
    },
    {
      name: "deepwiki",
      title: gt`GitHub projects (DeepWiki)`,
      description: gt`AIs can ask how any public GitHub project works.`,
    },
  ];
  return (
    <SettingsSection
      id="knowledge"
      title={gt`Knowledge`}
      description={gt`Free, no account needed. The AI's question goes to that website. T4 tells AIs to never send your code or keys. New chats use it.`}
    >
      {rows.map(({ description, name, title }) => {
        const saved = configOf(props.configs, name);
        return (
          <SettingsRow
            key={name}
            title={title}
            description={description}
            control={
              <Switch
                aria-label={title}
                checked={saved?.enabled === true}
                disabled={!props.canEdit}
                onCheckedChange={(enabled) =>
                  void updateSettings({
                    environmentId: props.environmentId,
                    input: {
                      patch: {
                        mcpServers: {
                          [name]: {
                            enabled,
                            // One the user set up under this name keeps its own address and key.
                            transport: saved?.transport ?? {
                              type: "http",
                              url: KNOWLEDGE_SOURCES[name],
                              headers: [],
                            },
                          },
                        },
                      },
                    },
                  })
                }
              />
            }
          />
        );
      })}
    </SettingsSection>
  );
}

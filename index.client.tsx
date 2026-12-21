import type { PluginClientContext } from "@getpaseo/plugin/client";
import { openRouterIconSvg } from "./client/icon.ts";
import { OpenRouterSettingsScreen } from "./client/settings-screen.tsx";

export default function contribute(client: PluginClientContext) {
  const stopSettings = client.addSettingsScreen({
    id: "usage",
    title: "OpenRouter Usage",
    icon: { svg: openRouterIconSvg },
    Component: OpenRouterSettingsScreen,
  });

  const stopCommand = client.addCommandCenterItem({
    id: "settings",
    title: "OpenRouter Usage settings",
    icon: { svg: openRouterIconSvg },
    keywords: ["openrouter", "usage", "credits", "limit", "spend", "key"],
    context: "global",
    onSelect({ openSettings }) {
      openSettings("usage");
    },
  });

  return () => {
    stopCommand();
    stopSettings();
  };
}

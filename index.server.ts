import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  credentialStatusRpc,
  defaultUsageSettings,
  removeCredentialRpc,
  saveCredentialRpc,
  usageSettings,
} from "./shared/contracts.ts";
import { createOpenRouterService } from "./server/usage.ts";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(usageSettings);

  const service = createOpenRouterService({
    async getSettings() {
      const state = await settings.read();
      if (state.status === "ready") {
        return { settings: state.values, revision: state.revision };
      }
      return { settings: defaultUsageSettings, revision: state.revision };
    },
  });

  server.registerUsageSource(service.usageSource);
  server.handle(credentialStatusRpc, () => service.getCredentialStatus());
  server.handle(saveCredentialRpc, (input) => service.saveCredential(input));
  server.handle(removeCredentialRpc, (input) => service.removeCredential(input));

  return () => {};
}

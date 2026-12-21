import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const credentialSourceSchema = z.enum(["auto", "opencode", "saved"]);
export type CredentialSource = z.infer<typeof credentialSourceSchema>;

export const usageSettingsSchema = z.object({
  credentialSource: credentialSourceSchema.default("auto"),
  showCreditsWindow: z.boolean().default(true),
  showCreditsBalance: z.boolean().default(true),
  showKeyLimit: z.boolean().default(true),
  showPeriodSpend: z.boolean().default(false),
  showFreeModelQuota: z.boolean().default(false),
});

export type UsageSettings = z.infer<typeof usageSettingsSchema>;

export const defaultUsageSettings: UsageSettings = usageSettingsSchema.parse({});

export const usageSettings = defineSettings({
  id: "usage",
  scope: "host",
  version: 1,
  schema: usageSettingsSchema,
});

export const credentialKindSchema = z.enum(["apiKey", "managementKey"]);
export type CredentialKind = z.infer<typeof credentialKindSchema>;

export const activeCredentialSourceSchema = z.enum(["saved", "opencode", "env", "none"]);
export type ActiveCredentialSource = z.infer<typeof activeCredentialSourceSchema>;

export const credentialStatusSchema = z.object({
  activeSource: activeCredentialSourceSchema,
  hasSavedApiKey: z.boolean(),
  hasSavedManagementKey: z.boolean(),
  hasOpenCodeKey: z.boolean(),
  hasEnvApiKey: z.boolean(),
  hasEnvManagementKey: z.boolean(),
});

export type CredentialStatus = z.infer<typeof credentialStatusSchema>;

export const credentialStatusRpc = defineRpc({
  name: "credentials.status",
  input: z.object({}),
  output: credentialStatusSchema,
});

export const saveCredentialRpc = defineRpc({
  name: "credentials.save",
  input: z.object({
    kind: credentialKindSchema,
    key: z.string(),
  }),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true) }),
    z.object({ ok: z.literal(false), error: z.string() }),
  ]),
});

export const removeCredentialRpc = defineRpc({
  name: "credentials.remove",
  input: z.object({
    kind: credentialKindSchema,
  }),
  output: z.object({ ok: z.literal(true) }),
});

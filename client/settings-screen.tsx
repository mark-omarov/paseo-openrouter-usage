import { useCallback, useEffect, useRef, useState } from "react";
import {
  useRpc,
  useSettings,
  type SettingsState,
} from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
  type SettingsInputHandle,
} from "@getpaseo/plugin/client/ui";
import {
  credentialStatusRpc,
  removeCredentialRpc,
  saveCredentialRpc,
  usageSettings,
  type CredentialKind,
  type CredentialSource,
  type CredentialStatus,
  type UsageSettings,
} from "../shared/contracts.ts";

type ReadySettings = Extract<SettingsState<typeof usageSettings.schema>, { status: "ready" }>;

const SOURCE_OPTIONS: readonly { label: string; value: CredentialSource }[] = [
  { label: "Automatic", value: "auto" },
  { label: "OpenCode store only", value: "opencode" },
  { label: "Saved key only", value: "saved" },
];

const KEY_META: Record<
  CredentialKind,
  { title: string; description: string; saveHint: string; removeHint: string }
> = {
  apiKey: {
    title: "API key",
    description:
      "Optional override when OpenCode is not configured or when monitoring a dedicated key.",
    saveHint: "Verified against OpenRouter before saving on the daemon host.",
    removeHint: "Delete the saved API key from the daemon host.",
  },
  managementKey: {
    title: "Management key",
    description:
      "Optional. Needed only for organization accounts where member keys cannot read total credits.",
    saveHint: "Verified against OpenRouter's credits endpoint before saving.",
    removeHint: "Delete the saved management key from the daemon host.",
  },
};

function describeActiveSource(status: CredentialStatus | undefined): {
  summary: string;
  detail: string;
} {
  if (!status) {
    return { summary: "Checking credential sources…", detail: "" };
  }
  const available: string[] = [];
  if (status.hasSavedApiKey) available.push("saved API key");
  if (status.hasSavedManagementKey) available.push("saved management key");
  if (status.hasOpenCodeKey) available.push("OpenCode store");
  if (status.hasEnvApiKey) available.push("OPENROUTER_API_KEY");
  if (status.hasEnvManagementKey) available.push("OPENROUTER_MANAGEMENT_KEY");

  const detail =
    available.length > 0
      ? `Detected on host: ${available.join(", ")}.`
      : "Sign in to OpenRouter in OpenCode, save a key below, or set OPENROUTER_API_KEY on the host.";

  switch (status.activeSource) {
    case "saved":
      return { summary: "Using saved plugin key", detail };
    case "opencode":
      return { summary: "Using OpenCode credential store", detail };
    case "env":
      return { summary: "Using daemon environment variable", detail };
    case "none":
      return { summary: "No active OpenRouter key", detail };
  }
}

function KeyEditorSection({
  kind,
  hasSavedKey,
  onChanged,
}: {
  kind: CredentialKind;
  hasSavedKey: boolean;
  onChanged(): void;
}) {
  const saveCredential = useRpc(saveCredentialRpc);
  const removeCredential = useRpc(removeCredentialRpc);
  const toast = useToast();
  const inputRef = useRef<SettingsInputHandle>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const meta = KEY_META[kind];

  const handleSave = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await saveCredential({ kind, key: draft });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      inputRef.current?.replaceText("");
      setDraft("");
      toast.show(`${meta.title} saved`, { variant: "success" });
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [draft, kind, meta.title, onChanged, saveCredential, toast]);

  const handleRemove = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      await removeCredential({ kind });
      toast.show(`${meta.title} removed`);
      onChanged();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [kind, meta.title, onChanged, removeCredential, toast]);

  return (
    <SettingsSection title={meta.title}>
      <SettingsCard>
        <SettingsInput
          ref={inputRef}
          label={hasSavedKey ? "Replace saved key" : "Key"}
          hint={meta.description}
          placeholder="sk-or-v1-..."
          secureTextEntry
          disabled={busy}
          error={error}
          onChangeText={setDraft}
        />
        <SettingsAction
          label={meta.saveHint}
          actionLabel={busy ? "Checking…" : "Save"}
          disabled={busy || draft.trim().length === 0}
          onPress={handleSave}
        />
        {hasSavedKey ? (
          <SettingsAction
            label={meta.removeHint}
            actionLabel="Remove"
            disabled={busy}
            onPress={handleRemove}
          />
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}

function SettingsContent({ settings }: { settings: ReadySettings }) {
  const fetchStatus = useRpc(credentialStatusRpc);
  const [status, setStatus] = useState<CredentialStatus>();
  const [statusError, setStatusError] = useState<string | null>(null);

  const loadStatus = useCallback(() => {
    fetchStatus({}).then(
      (next) => {
        setStatus(next);
        setStatusError(null);
      },
      (cause: unknown) => {
        setStatusError(cause instanceof Error ? cause.message : String(cause));
      },
    );
  }, [fetchStatus]);

  useEffect(() => {
    loadStatus();
  }, [loadStatus, settings.values.credentialSource]);

  const updateField = useCallback(
    <Key extends keyof UsageSettings>(field: Key, value: UsageSettings[Key]) => {
      void settings.save({ ...settings.values, [field]: value }, settings.revision);
    },
    [settings],
  );

  const sourceSummary = describeActiveSource(status);

  return (
    <>
      <SettingsSection title="Usage card">
        <SettingsCard>
          <SettingsSwitch
            label="Credits summary bar"
            hint="Percentage meter pinned to Paseo's sidebar summary by default."
            value={settings.values.showCreditsWindow}
            disabled={settings.saving}
            onValueChange={(value) => updateField("showCreditsWindow", value)}
          />
          <SettingsSwitch
            label="Account credits"
            hint="Purchased, used, and remaining credits in USD."
            value={settings.values.showCreditsBalance}
            disabled={settings.saving}
            onValueChange={(value) => updateField("showCreditsBalance", value)}
          />
          <SettingsSwitch
            label="Key spending limit"
            hint="Spending cap and reset countdown when configured on the API key."
            value={settings.values.showKeyLimit}
            disabled={settings.saving}
            onValueChange={(value) => updateField("showKeyLimit", value)}
          />
          <SettingsSwitch
            label="Period spend"
            hint="UTC daily, weekly, monthly, and total spend for this key, pinnable to the sidebar."
            value={settings.values.showPeriodSpend}
            disabled={settings.saving}
            onValueChange={(value) => updateField("showPeriodSpend", value)}
          />
          <SettingsSwitch
            label="Free-model daily quota"
            hint="Daily request usage and tier limit for :free model variants."
            value={settings.values.showFreeModelQuota}
            disabled={settings.saving}
            onValueChange={(value) => updateField("showFreeModelQuota", value)}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Credentials">
        <SettingsCard>
          <SettingsSelect
            label="Credential source"
            hint="Automatic prefers a saved key, then OpenCode's credential store, then environment variables."
            value={settings.values.credentialSource}
            options={SOURCE_OPTIONS}
            disabled={settings.saving}
            error={settings.saveError}
            onValueChange={(value) => updateField("credentialSource", value)}
          />
          <SettingsRow
            label={sourceSummary.summary}
            hint={sourceSummary.detail}
            error={statusError}
          />
        </SettingsCard>
      </SettingsSection>

      <KeyEditorSection
        kind="apiKey"
        hasSavedKey={status?.hasSavedApiKey ?? false}
        onChanged={loadStatus}
      />

      <KeyEditorSection
        kind="managementKey"
        hasSavedKey={status?.hasSavedManagementKey ?? false}
        onChanged={loadStatus}
      />
    </>
  );
}

export function OpenRouterSettingsScreen() {
  const settings = useSettings(usageSettings);

  if (settings.status === "loading") {
    return <Loading />;
  }

  if (settings.status !== "ready") {
    return (
      <SettingsSection title="OpenRouter Usage">
        <SettingsCard>
          <SettingsAction
            label="Could not read plugin settings"
            hint={settings.error}
            actionLabel="Reload"
            onPress={() => {
              void settings.reload();
            }}
          />
          {settings.status === "invalid" ? (
            <SettingsAction
              label="Restore default settings"
              actionLabel="Reset"
              onPress={() => {
                void settings.reset();
              }}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>
    );
  }

  return <SettingsContent settings={settings} />;
}

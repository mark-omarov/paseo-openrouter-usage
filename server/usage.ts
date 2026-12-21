import {
  balanceToneFromRemaining,
  hashAccountKey,
  toneFromUsedPct,
  unavailable,
  usedPctOf,
  windowFromUsedPct,
  type UsageAccount,
  type UsageBalance,
  type UsageDetail,
  type UsageReport,
  type UsageScope,
  type UsageSourceRegistration,
  type UsageWindow,
} from "@getpaseo/plugin/server/usage";
import { z } from "zod";
import {
  defaultUsageSettings,
  type CredentialKind,
  type CredentialStatus,
  type UsageSettings,
} from "../shared/contracts.ts";
import {
  fetchCredits,
  fetchKeyInfo,
  type OpenRouterCredits,
  type OpenRouterKeyInfo,
} from "./api.ts";
import {
  deleteSavedKey,
  inspectCredentialStatus,
  readOpenCodeKey,
  readSavedKeys,
  resolveCredentials,
  resolveOpenCodePaths,
  resolveSavedKeysPath,
  serializeCredentialMutation,
  writeSavedKey,
  type SavedKeys,
} from "./credentials.ts";

const usageInputSchema = z
  .object({
    dataHome: z.string().optional(),
    dbPath: z.string().optional(),
    apiKeySource: z.enum(["saved", "opencode", "env"]).optional(),
    rev: z.string(),
  })
  .strict();

type UsageInput = z.infer<typeof usageInputSchema>;

export interface OpenRouterServiceOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  getSettings?: () => Promise<{ settings: UsageSettings; revision: string }>;
}

export interface OpenRouterService {
  usageSource: UsageSourceRegistration;
  getCredentialStatus(): Promise<CredentialStatus>;
  saveCredential(input: {
    kind: CredentialKind;
    key: string;
  }): Promise<{ ok: true } | { ok: false; error: string }>;
  removeCredential(input: { kind: CredentialKind }): Promise<{ ok: true }>;
}

const RESET_LABELS: Record<string, string> = {
  daily: "Daily key limit",
  weekly: "Weekly key limit",
  monthly: "Monthly key limit",
};

function roundUsd(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundSpend(value: number): number {
  const factor = Math.abs(value) > 0 && Math.abs(value) < 0.1 ? 10_000 : 100;
  return Math.round(value * factor) / factor;
}

function isOpenRouterUrl(url: string | undefined): boolean {
  return url?.toLowerCase().includes("openrouter.ai") ?? false;
}

function sessionTokens(scope: Extract<UsageScope, { kind: "session" }>): string[] {
  const candidates: Array<string | undefined> = [];
  if (scope.model?.startsWith("openrouter/")) {
    candidates.push(scope.env.OPENROUTER_API_KEY);
  }
  if (isOpenRouterUrl(scope.env.OPENAI_BASE_URL)) {
    candidates.push(scope.env.OPENAI_API_KEY);
  }
  if (isOpenRouterUrl(scope.env.ANTHROPIC_BASE_URL)) {
    candidates.push(scope.env.ANTHROPIC_AUTH_TOKEN, scope.env.ANTHROPIC_API_KEY);
  }
  return candidates.flatMap((token) => {
    const trimmed = token?.trim();
    return trimmed ? [trimmed] : [];
  });
}

function buildKeyLimitBalance(info: OpenRouterKeyInfo): UsageBalance | null {
  if (typeof info.limit !== "number" || info.limit <= 0) return null;
  const keyBudget = info.budgets?.find((budget) => budget.scope === "key_limit");
  const limit = roundUsd(keyBudget?.limit_usd ?? info.limit);
  const rawRemaining =
    keyBudget?.remaining_usd ??
    (typeof info.limit_remaining === "number" ? info.limit_remaining : null);
  const rawUsed =
    keyBudget?.spend_usd ??
    (rawRemaining !== null
      ? info.limit - rawRemaining
      : typeof info.usage === "number"
        ? info.usage
        : null);
  const remaining = rawRemaining !== null ? roundUsd(rawRemaining) : null;
  const used = rawUsed !== null ? roundUsd(Math.max(0, rawUsed)) : null;
  const label = (info.limit_reset && RESET_LABELS[info.limit_reset]) || "Key limit";
  const resetsAt = keyBudget?.resets_at ?? null;

  return {
    id: "key-limit",
    label,
    shortLabel: "",
    unit: "usd",
    used,
    remaining,
    limit,
    ...(resetsAt ? { resetsAt } : {}),
    tone: toneFromUsedPct(usedPctOf(used, limit)),
  };
}

function buildSpendBalances(info: OpenRouterKeyInfo): UsageBalance[] {
  const rows: Array<[string, string, string, number | undefined]> = [
    ["spend-daily", "Spent today (UTC)", "today", info.usage_daily],
    ["spend-weekly", "Spent this week (UTC)", "wk", info.usage_weekly],
    ["spend-monthly", "Spent this month (UTC)", "mo", info.usage_monthly],
    ["spend-total", "Total key spend", "key", info.usage],
  ];
  const balances: UsageBalance[] = [];
  for (const [id, label, shortLabel, amount] of rows) {
    if (typeof amount === "number" && Number.isFinite(amount)) {
      balances.push({
        id,
        label,
        shortLabel,
        unit: "usd",
        used: roundSpend(amount),
      });
    }
  }
  return balances;
}

function buildReport(options: {
  settings: UsageSettings;
  keyInfo?: OpenRouterKeyInfo;
  credits?: OpenRouterCredits;
}): UsageReport {
  const { settings, keyInfo, credits } = options;
  const windows: UsageWindow[] = [];
  const balances: UsageBalance[] = [];
  const details: UsageDetail[] = [];

  if (credits) {
    const usedPct = usedPctOf(credits.total_usage, credits.total_credits);
    const remaining = roundUsd(credits.total_credits - credits.total_usage);
    if (settings.showCreditsWindow && usedPct !== null) {
      windows.push(
        windowFromUsedPct({
          id: "credits",
          label: "Credits",
          shortLabel: "",
          summary: true,
          utilizationPct: usedPct,
        }),
      );
    }
    if (settings.showCreditsBalance) {
      balances.push({
        id: "credits",
        label: "Credits",
        shortLabel: "",
        unit: "usd",
        used: roundUsd(credits.total_usage),
        remaining,
        limit: roundUsd(credits.total_credits),
        tone:
          credits.total_credits > 0
            ? toneFromUsedPct(usedPct)
            : balanceToneFromRemaining(remaining),
      });
    }
  }

  if (settings.showKeyLimit && keyInfo) {
    const limitBalance = buildKeyLimitBalance(keyInfo);
    if (limitBalance) balances.push(limitBalance);
  }

  if (settings.showPeriodSpend && keyInfo) {
    balances.push(...buildSpendBalances(keyInfo));
  }

  if (settings.showFreeModelQuota && keyInfo?.free_model_daily_requests) {
    const quota = keyInfo.free_model_daily_requests;
    if (quota.limit > 0) {
      balances.push({
        id: "free-daily-requests",
        label: "Free models today (UTC)",
        shortLabel: "free",
        unit: "requests",
        used: quota.used,
        remaining: quota.remaining,
        limit: quota.limit,
        tone: toneFromUsedPct(usedPctOf(quota.used, quota.limit)),
      });
    }
  }

  if (keyInfo?.is_free_tier && (!credits || credits.total_credits <= 0)) {
    details.push({ id: "tier", label: "Tier", value: "Free" });
  }

  return {
    status: "available",
    windows,
    balances,
    details,
  };
}

export function createOpenRouterService(options: OpenRouterServiceOptions = {}): OpenRouterService {
  const hostEnv = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const readSettings =
    options.getSettings ??
    (async () => ({ settings: defaultUsageSettings, revision: "default" }));
  let keysGeneration = 0;

  function accountKeyFor(identity: string): string {
    return hashAccountKey(`openrouter:${identity}`);
  }

  async function discoverGlobal(): Promise<UsageAccount[]> {
    const { settings, revision } = await readSettings();
    const openCodePaths = resolveOpenCodePaths(hostEnv);
    const credentials = await resolveCredentials({
      mode: settings.credentialSource,
      hostEnv,
      openCodePaths,
    });
    if (credentials.source === "none") return [];

    const identitySource = credentials.apiKeySource ?? credentials.source;
    const identity = identitySource === "opencode" ? openCodePaths.dbPath : identitySource;
    return [
      {
        key: accountKeyFor(identity),
        provider: "opencode",
        input: {
          rev: `${revision}:${keysGeneration}`,
          ...(credentials.apiKeySource ? { apiKeySource: credentials.apiKeySource } : {}),
        } satisfies UsageInput,
      },
    ];
  }

  async function discoverSession(
    scope: Extract<UsageScope, { kind: "session" }>,
  ): Promise<UsageAccount[]> {
    const { settings, revision } = await readSettings();
    const rev = `${revision}:${keysGeneration}`;

    if (scope.provider === "opencode") {
      if (scope.model && !scope.model.startsWith("openrouter/")) return [];
      const sessionPaths = resolveOpenCodePaths({ ...hostEnv, ...scope.env });
      const [openCodeKey, saved]: [string | undefined, SavedKeys] = await Promise.all([
        settings.credentialSource === "saved" ? undefined : readOpenCodeKey(sessionPaths),
        settings.credentialSource === "opencode"
          ? {}
          : readSavedKeys(resolveSavedKeysPath(hostEnv)),
      ]);
      const envApiKey =
        settings.credentialSource === "auto"
          ? hostEnv.OPENROUTER_API_KEY?.trim() || undefined
          : undefined;
      const sessionToken = scope.env.OPENROUTER_API_KEY?.trim() || undefined;
      let selected: "saved" | "opencode" | "env" | undefined;

      if (sessionToken) {
        if (settings.credentialSource !== "opencode" && saved.apiKey === sessionToken) {
          selected = "saved";
        } else if (settings.credentialSource !== "saved" && openCodeKey === sessionToken) {
          selected = "opencode";
        } else if (envApiKey === sessionToken) {
          selected = "env";
        }
      } else if (openCodeKey && settings.credentialSource !== "saved") {
        selected =
          settings.credentialSource === "auto" && saved.apiKey === openCodeKey
            ? "saved"
            : "opencode";
      }

      if (!selected) return [];

      const customDataHome =
        selected === "opencode" &&
        scope.env.XDG_DATA_HOME &&
        scope.env.XDG_DATA_HOME !== hostEnv.XDG_DATA_HOME
          ? scope.env.XDG_DATA_HOME
          : undefined;
      const customDbPath =
        selected === "opencode" &&
        scope.env.OPENCODE_DB &&
        scope.env.OPENCODE_DB !== hostEnv.OPENCODE_DB
          ? scope.env.OPENCODE_DB
          : undefined;
      const identity = selected === "opencode" ? sessionPaths.dbPath : selected;
      const input: UsageInput = {
        rev,
        apiKeySource: selected,
        ...(customDataHome ? { dataHome: customDataHome } : {}),
        ...(customDbPath ? { dbPath: customDbPath } : {}),
      };

      return [
        {
          key: accountKeyFor(identity),
          harness: "OpenCode",
          provider: "opencode",
          input,
        },
      ];
    }

    const tokens = sessionTokens(scope);
    if (tokens.length === 0) return [];
    const hostPaths = resolveOpenCodePaths(hostEnv);
    const credentials = await resolveCredentials({
      mode: settings.credentialSource,
      hostEnv,
      openCodePaths: hostPaths,
    });
    if (!credentials.apiKey || !tokens.includes(credentials.apiKey)) return [];
    const identitySource = credentials.apiKeySource ?? credentials.source;
    const identity = identitySource === "opencode" ? hostPaths.dbPath : identitySource;

    return [
      {
        key: accountKeyFor(identity),
        provider: scope.provider,
        input: {
          rev,
          ...(credentials.apiKeySource ? { apiKeySource: credentials.apiKeySource } : {}),
        } satisfies UsageInput,
      },
    ];
  }

  async function fetchUsage(rawInput: unknown): Promise<UsageReport> {
    const parsedInput = usageInputSchema.parse(rawInput);
    const { settings } = await readSettings();
    const scopedEnv: NodeJS.ProcessEnv = {
      ...hostEnv,
      ...(parsedInput.dataHome ? { XDG_DATA_HOME: parsedInput.dataHome } : {}),
      ...(parsedInput.dbPath ? { OPENCODE_DB: parsedInput.dbPath } : {}),
    };
    const credentials = await resolveCredentials({
      mode: settings.credentialSource,
      hostEnv,
      openCodePaths: resolveOpenCodePaths(scopedEnv),
      ...(parsedInput.apiKeySource ? { apiKeySource: parsedInput.apiKeySource } : {}),
    });

    if (!credentials.apiKey && !credentials.managementKey) {
      throw new Error("No active OpenRouter credential found");
    }

    const creditsToken = credentials.managementKey ?? credentials.apiKey;
    const [keyResult, creditsResult] = await Promise.all([
      credentials.apiKey
        ? fetchKeyInfo(credentials.apiKey, fetchImpl).catch((error: unknown) => ({
            ok: false as const,
            kind: "network" as const,
            message: error instanceof Error ? error.message : String(error),
          }))
        : undefined,
      creditsToken
        ? fetchCredits(creditsToken, fetchImpl).catch((error: unknown) => ({
            ok: false as const,
            kind: "network" as const,
            message: error instanceof Error ? error.message : String(error),
          }))
        : undefined,
    ]);

    if (keyResult && !keyResult.ok) {
      if (keyResult.kind === "rejected") {
        return unavailable({
          kind: "rejected",
          status: keyResult.status,
          ...(credentials.source === "opencode" ? { refreshedBy: "opencode" } : {}),
        });
      }
      if (keyResult.kind === "network") {
        return { status: "error", error: keyResult.message };
      }
      return {
        status: "error",
        error:
          keyResult.kind === "http"
            ? `OpenRouter API returned HTTP ${keyResult.status}`
            : "OpenRouter returned an unexpected key response",
      };
    }

    if (creditsResult && !creditsResult.ok && (!keyResult || credentials.hasExplicitManagementKey)) {
      if (creditsResult.kind === "rejected") {
        return unavailable({ kind: "rejected", status: creditsResult.status });
      }
      if (creditsResult.kind === "network") {
        return { status: "error", error: creditsResult.message };
      }
      return {
        status: "error",
        error:
          creditsResult.kind === "http"
            ? `OpenRouter credits API returned HTTP ${creditsResult.status}`
            : "OpenRouter returned an unexpected credits response",
      };
    }

    return buildReport({
      settings,
      keyInfo: keyResult?.ok ? keyResult.data : undefined,
      credits: creditsResult?.ok ? creditsResult.data : undefined,
    });
  }

  return {
    usageSource: {
      id: "openrouter-usage",
      label: "OpenRouter",
      icon: "assets/icon.svg",
      providers: ["opencode"],
      locatorEnvKeys: ["OPENCODE_DB"],
      input: usageInputSchema,
      discover: (scope) =>
        scope.kind === "global" ? discoverGlobal() : discoverSession(scope),
      fetch: fetchUsage,
    },
    async getCredentialStatus() {
      const { settings } = await readSettings();
      return inspectCredentialStatus({ mode: settings.credentialSource, hostEnv });
    },
    async saveCredential({ kind, key }) {
      return serializeCredentialMutation(async () => {
        const trimmed = key.trim();
        if (!trimmed) {
          return { ok: false, error: "Enter an OpenRouter key before saving." };
        }
        try {
          const check =
            kind === "apiKey"
              ? await fetchKeyInfo(trimmed, fetchImpl)
              : await fetchCredits(trimmed, fetchImpl);
          if (!check.ok) {
            if (check.kind === "rejected") {
              return {
                ok: false,
                error:
                  kind === "managementKey" && check.status === 403
                    ? "OpenRouter rejected this key for account credits (HTTP 403). Create a management key in OpenRouter settings."
                    : `OpenRouter rejected this key (HTTP ${check.status}).`,
              };
            }
            return {
              ok: false,
              error:
                check.kind === "http"
                  ? `OpenRouter returned HTTP ${check.status}.`
                  : "OpenRouter returned an unexpected response.",
            };
          }
        } catch (error) {
          return {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }
        await writeSavedKey(resolveSavedKeysPath(hostEnv), kind, trimmed);
        keysGeneration += 1;
        return { ok: true };
      });
    },
    async removeCredential({ kind }) {
      return serializeCredentialMutation(async () => {
        await deleteSavedKey(resolveSavedKeysPath(hostEnv), kind);
        keysGeneration += 1;
        return { ok: true };
      });
    },
  };
}

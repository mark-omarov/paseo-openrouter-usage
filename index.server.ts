import { z } from "zod";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  hashAccountKey,
  toneFromUsedPct,
  unavailable,
  usedPctOf,
  type UsageAccount,
  type UsageBalance,
  type UsageDetail,
  type UsageReport,
  type UsageWindow,
  windowFromUsedPct,
} from "@getpaseo/plugin/server/usage";
import { getCredits, getKeyInfo } from "./server/api";
import { openCodeDbPath, readOpenRouterKey } from "./server/credentials";

const input = z.object({ dbPath: z.string() }).strict();

function discoverAccount(dbPath: string, harness?: string): UsageAccount[] {
  if (!readOpenRouterKey(dbPath)) return [];
  return [
    {
      key: hashAccountKey(`openrouter:${dbPath}`),
      ...(harness ? { harness } : {}),
      provider: "opencode",
      input: { dbPath },
    },
  ];
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

async function report(value: unknown): Promise<UsageReport> {
  const { dbPath } = input.parse(value);
  const key = readOpenRouterKey(dbPath);
  if (!key) {
    throw new Error("No active OpenRouter credential in OpenCode's store");
  }

  let info;
  try {
    info = await getKeyInfo(key);
  } catch (error) {
    return { status: "error", error: error instanceof Error ? error.message : String(error) };
  }
  if (!info.ok) {
    if (info.status === 401 || info.status === 403) {
      return unavailable({ kind: "rejected", status: info.status, refreshedBy: "opencode" });
    }
    return { status: "error", error: `OpenRouter API returned HTTP ${info.status}` };
  }

  const balances: UsageBalance[] = [];
  const details: UsageDetail[] = [];

  const credits = await getCredits(key);
  if (credits) {
    balances.push({
      id: "credits",
      label: "Credits",
      shortLabel: "",
      unit: "usd",
      used: round(credits.total_usage),
      remaining: round(credits.total_credits - credits.total_usage),
      limit: round(credits.total_credits),
      tone: toneFromUsedPct(usedPctOf(credits.total_usage, credits.total_credits)),
    });
  }

  if (typeof info.info.limit === "number" && info.info.limit > 0) {
    balances.push({
      id: "key-limit",
      label: "Key limit",
      shortLabel: "",
      unit: "usd",
      used: info.info.usage ?? null,
      limit: info.info.limit,
      remaining: info.info.limit_remaining ?? null,
      tone: toneFromUsedPct(usedPctOf(info.info.usage, info.info.limit)),
    });
  }

  if (info.info.rate_limit && info.info.rate_limit.requests >= 0) {
    details.push({
      id: "rate-limit",
      label: "Rate limit",
      value: `${info.info.rate_limit.requests} requests per ${info.info.rate_limit.interval}`,
    });
  }
  if (info.info.is_free_tier) {
    details.push({ id: "tier", label: "Tier", value: "Free" });
  }

  const windows: UsageWindow[] = [];
  if (credits) {
    windows.push(
      windowFromUsedPct({
        id: "credits",
        label: "Credits",
        shortLabel: "cr",
        summary: true,
        utilizationPct: usedPctOf(credits.total_usage, credits.total_credits),
      }),
    );
  }

  return {
    status: "available",
    windows,
    balances,
    details,
  };
}

export default function contribute(server: PluginServerContext) {
  server.registerUsageSource({
    id: "openrouter",
    label: "OpenRouter",
    icon: "icon.svg",
    providers: ["opencode"],
    input,
    discover: async (scope) => {
      if (scope.kind === "session") {
        if (scope.provider !== "opencode") return [];
        if (scope.model && !scope.model.startsWith("openrouter/")) return [];
        return discoverAccount(openCodeDbPath(), "OpenCode");
      }
      return discoverAccount(openCodeDbPath());
    },
    fetch: report,
  });
  return () => {};
}

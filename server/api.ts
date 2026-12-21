import { z } from "zod";

const OPENROUTER_API_BASE = "https://openrouter.ai/api/v1";
const REQUEST_TIMEOUT_MS = 15_000;

const keyBudgetSchema = z.object({
  scope: z.string(),
  limit_usd: z.number(),
  spend_usd: z.number(),
  remaining_usd: z.number(),
  reset_interval: z.string().nullable().optional(),
  resets_at: z.string().nullable().optional(),
});

const freeModelDailyRequestsSchema = z.object({
  used: z.number(),
  limit: z.number(),
  remaining: z.number(),
});

const keyInfoDataSchema = z.object({
  usage: z.number().optional(),
  usage_daily: z.number().optional(),
  usage_weekly: z.number().optional(),
  usage_monthly: z.number().optional(),
  limit: z.number().nullable().optional(),
  limit_remaining: z.number().nullable().optional(),
  limit_reset: z.string().nullable().optional(),
  is_free_tier: z.boolean().optional(),
  budgets: z.array(keyBudgetSchema).optional(),
  free_model_daily_requests: freeModelDailyRequestsSchema.optional(),
});

const creditsDataSchema = z.object({
  total_credits: z.number(),
  total_usage: z.number(),
  grant_credits: z.number().optional(),
  grant_usage: z.number().optional(),
});

const keyInfoEnvelopeSchema = z.object({ data: keyInfoDataSchema });
const creditsEnvelopeSchema = z.object({ data: creditsDataSchema });

export type OpenRouterKeyInfo = z.infer<typeof keyInfoDataSchema>;
export type OpenRouterCredits = z.infer<typeof creditsDataSchema>;

export type ApiResponse<T> =
  | { ok: true; data: T }
  | { ok: false; kind: "rejected"; status: 401 | 403 }
  | { ok: false; kind: "http"; status: number }
  | { ok: false; kind: "invalid" };

async function requestJson<T>(
  path: string,
  key: string,
  schema: z.ZodType<{ data: T }>,
  fetchImpl: typeof fetch = fetch,
): Promise<ApiResponse<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${OPENROUTER_API_BASE}${path}`, {
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
      },
      redirect: "error",
      signal: controller.signal,
    });
    if (response.status === 401 || response.status === 403) {
      return { ok: false, kind: "rejected", status: response.status };
    }
    if (!response.ok) {
      return { ok: false, kind: "http", status: response.status };
    }
    const raw: unknown = await response.json().catch(() => null);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      return { ok: false, kind: "invalid" };
    }
    return { ok: true, data: parsed.data.data };
  } finally {
    clearTimeout(timer);
  }
}

export function fetchKeyInfo(
  key: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ApiResponse<OpenRouterKeyInfo>> {
  return requestJson("/key", key, keyInfoEnvelopeSchema, fetchImpl);
}

export function fetchCredits(
  key: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ApiResponse<OpenRouterCredits>> {
  return requestJson("/credits", key, creditsEnvelopeSchema, fetchImpl);
}

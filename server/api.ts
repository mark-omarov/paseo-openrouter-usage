export interface OpenRouterKeyInfo {
  label?: string;
  usage?: number;
  limit?: number | null;
  limit_remaining?: number | null;
  is_free_tier?: boolean;
  rate_limit?: { requests: number; interval: string };
}

export interface OpenRouterCredits {
  total_credits: number;
  total_usage: number;
}

export type KeyInfoResult =
  | { ok: true; info: OpenRouterKeyInfo }
  | { ok: false; status: number };

async function getJson(url: string, key: string): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

export async function getKeyInfo(key: string): Promise<KeyInfoResult> {
  const { status, body } = await getJson("https://openrouter.ai/api/v1/key", key);
  const data = (body as { data?: OpenRouterKeyInfo } | null)?.data;
  if (status === 200 && data && typeof data === "object") {
    return { ok: true, info: data };
  }
  return { ok: false, status };
}

export async function getCredits(key: string): Promise<OpenRouterCredits | null> {
  try {
    const { status, body } = await getJson("https://openrouter.ai/api/v1/credits", key);
    const data = (body as { data?: OpenRouterCredits } | null)?.data;
    if (
      status === 200 &&
      data &&
      typeof data.total_credits === "number" &&
      typeof data.total_usage === "number"
    ) {
      return data;
    }
    return null;
  } catch {
    return null;
  }
}

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { defaultUsageSettings, type UsageSettings } from "../shared/contracts.ts";
import { readSavedKeys, resolveOpenCodePaths, resolveSavedKeysPath } from "./credentials.ts";
import { createOpenRouterService } from "./usage.ts";

async function withTempDirs(fn: (dirs: { dataHome: string; configHome: string }) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "paseo-openrouter-test-"));
  const dataHome = join(root, "data");
  const configHome = join(root, "config");
  await mkdir(join(dataHome, "opencode"), { recursive: true });
  await mkdir(configHome, { recursive: true });
  try {
    await fn({ dataHome, configHome });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function seedOpenCodeDb(
  dbPath: string,
  rows: Array<{
    id: string;
    integrationId: string | null;
    label: string;
    value: string;
    active: number | null;
    timeUpdated: number;
  }>,
) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    create table credential (
      id text primary key,
      integration_id text,
      label text not null,
      value text not null,
      active integer,
      time_created integer not null,
      time_updated integer not null
    );
  `);
  const insert = db.prepare(`
    insert into credential (id, integration_id, label, value, active, time_created, time_updated)
    values (?, ?, ?, ?, ?, ?, ?)
  `);
  for (const row of rows) {
    insert.run(
      row.id,
      row.integrationId,
      row.label,
      row.value,
      row.active,
      row.timeUpdated,
      row.timeUpdated,
    );
  }
  db.close();
}

test("discovers OpenCode credential by integration_id and computes resetting key limit spend", async () => {
  await withTempDirs(async ({ dataHome, configHome }) => {
    seedOpenCodeDb(join(dataHome, "opencode", "opencode.db"), [
      {
        id: "wrong",
        integrationId: "openai",
        label: "not-openrouter-proxy",
        value: JSON.stringify({ key: "sk-wrong" }),
        active: 1,
        timeUpdated: 200,
      },
      {
        id: "right",
        integrationId: "openrouter",
        label: "Team key",
        value: JSON.stringify({ key: "sk-or-v1-valid" }),
        active: null,
        timeUpdated: 100,
      },
    ]);

    const seenTokens: string[] = [];
    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      seenTokens.push(`${url}:${auth}`);
      if (url.endsWith("/key")) {
        return new Response(
          JSON.stringify({
            data: {
              usage: 140,
              usage_daily: 1.25,
              usage_weekly: 4.5,
              usage_monthly: 12.5,
              limit: 50,
              limit_remaining: 37.5,
              limit_reset: "monthly",
              is_free_tier: false,
              budgets: [
                {
                  scope: "key_limit",
                  limit_usd: 50,
                  spend_usd: 12.5,
                  remaining_usd: 37.5,
                  reset_interval: "monthly",
                  resets_at: "2027-01-01T00:00:00.000Z",
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          data: { total_credits: 100, total_usage: 25 },
        }),
        { status: 200 },
      );
    };

    const settings: UsageSettings = { ...defaultUsageSettings };
    const service = createOpenRouterService({
      env: { XDG_DATA_HOME: dataHome, XDG_CONFIG_HOME: configHome },
      fetchImpl: fetchMock,
      getSettings: async () => ({ settings, revision: "rev-1" }),
    });

    const accounts = await service.usageSource.discover({ kind: "global" });
    assert.equal(accounts.length, 1);

    const report = await service.usageSource.fetch(accounts[0]!.input);
    assert.equal(report.status, "available");
    assert.deepEqual(seenTokens.sort(), [
      "https://openrouter.ai/api/v1/credits:Bearer sk-or-v1-valid",
      "https://openrouter.ai/api/v1/key:Bearer sk-or-v1-valid",
    ]);
    assert.equal(report.windows.length, 1);
    assert.equal(report.windows[0]?.id, "credits");
    assert.equal(report.windows[0]?.usedPct, 25);

    const keyLimit = report.balances?.find((b) => b.id === "key-limit");
    assert.deepEqual(keyLimit, {
      id: "key-limit",
      label: "Monthly key limit",
      shortLabel: "",
      unit: "usd",
      used: 12.5,
      remaining: 37.5,
      limit: 50,
      resetsAt: "2027-01-01T00:00:00.000Z",
      tone: "ok",
    });
  });
});

test("falls back to OpenCode auth.json and keeps key usage when org member key gets 403 on credits", async () => {
  await withTempDirs(async ({ dataHome, configHome }) => {
    await writeFile(
      join(dataHome, "opencode", "auth.json"),
      JSON.stringify({ openrouter: { type: "api", key: "sk-or-v1-member" } }),
    );

    let keyStatus = 200;
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/key")) {
        if (keyStatus !== 200) return new Response("{}", { status: keyStatus });
        return new Response(
          JSON.stringify({
            data: {
              usage: 8,
              usage_daily: 0.5,
              limit: 20,
              limit_remaining: 12,
              limit_reset: null,
            },
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 403 });
    };

    const service = createOpenRouterService({
      env: { XDG_DATA_HOME: dataHome, XDG_CONFIG_HOME: configHome },
      fetchImpl: fetchMock,
    });

    const [account] = await service.usageSource.discover({ kind: "global" });
    assert.ok(account);

    const availableReport = await service.usageSource.fetch(account.input);
    assert.equal(availableReport.status, "available");
    assert.equal(availableReport.windows.length, 0);
    assert.equal(availableReport.balances?.length, 1);
    assert.equal(availableReport.balances?.[0]?.id, "key-limit");
    assert.equal(availableReport.balances?.[0]?.used, 8);

    keyStatus = 401;
    const rejectedReport = await service.usageSource.fetch(account.input);
    assert.deepEqual(rejectedReport, {
      status: "unavailable",
      problem: { kind: "rejected", status: 401, refreshedBy: "opencode" },
    });
  });
});

test("validates and stores saved keys with 0o600 permissions without exposing secrets in status", async () => {
  await withTempDirs(async ({ dataHome, configHome }) => {
    const env = { XDG_DATA_HOME: dataHome, XDG_CONFIG_HOME: configHome };
    const keysPath = resolveSavedKeysPath(env);
    let settings: UsageSettings = { ...defaultUsageSettings };

    const fetchMock: typeof fetch = async (input, init) => {
      const auth = new Headers(init?.headers).get("authorization");
      if (auth === "Bearer sk-bad") return new Response("{}", { status: 401 });
      if (String(input).endsWith("/credits")) {
        return new Response(
          JSON.stringify({ data: { total_credits: 40, total_usage: 10 } }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ data: { usage: 10, limit: null, limit_remaining: null } }),
        { status: 200 },
      );
    };

    const service = createOpenRouterService({
      env,
      fetchImpl: fetchMock,
      getSettings: async () => ({ settings, revision: "r1" }),
    });

    const rejected = await service.saveCredential({ kind: "apiKey", key: "sk-bad" });
    assert.equal(rejected.ok, false);
    await assert.rejects(() => stat(keysPath));

    const saved = await service.saveCredential({ kind: "apiKey", key: "  sk-good-api  " });
    assert.deepEqual(saved, { ok: true });

    if (process.platform !== "win32") {
      const info = await stat(keysPath);
      assert.equal(info.mode & 0o777, 0o600);
    }

    const status = await service.getCredentialStatus();
    assert.deepEqual(status, {
      activeSource: "saved",
      hasSavedApiKey: true,
      hasSavedManagementKey: false,
      hasOpenCodeKey: false,
      hasEnvApiKey: false,
      hasEnvManagementKey: false,
    });
    assert.equal(JSON.stringify(status).includes("sk-good-api"), false);
    assert.equal(JSON.stringify(status).includes(configHome), false);

    settings = { ...settings, credentialSource: "opencode" };
    assert.deepEqual(await service.usageSource.discover({ kind: "global" }), []);

    settings = { ...settings, credentialSource: "saved" };
    assert.equal((await service.usageSource.discover({ kind: "global" })).length, 1);

    await service.removeCredential({ kind: "apiKey" });
    await assert.rejects(() => stat(keysPath));
  });
});

test("applies display toggles and rotates discovery input revision while keeping account key stable", async () => {
  await withTempDirs(async ({ dataHome, configHome }) => {
    const env = {
      XDG_DATA_HOME: dataHome,
      XDG_CONFIG_HOME: configHome,
      OPENROUTER_API_KEY: "sk-or-env",
    };

    let revision = "rev-a";
    let settings: UsageSettings = {
      ...defaultUsageSettings,
      showCreditsWindow: false,
      showPeriodSpend: true,
      showFreeModelQuota: true,
    };

    const fetchMock: typeof fetch = async (input) => {
      if (String(input).endsWith("/credits")) {
        return new Response(
          JSON.stringify({ data: { total_credits: 50, total_usage: 12 } }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          data: {
            usage: 12,
            usage_daily: 0.0425,
            usage_weekly: 2.4,
            usage_monthly: 8.1,
            limit: null,
            limit_remaining: null,
            free_model_daily_requests: { used: 15, limit: 50, remaining: 35 },
          },
        }),
        { status: 200 },
      );
    };

    const service = createOpenRouterService({
      env,
      fetchImpl: fetchMock,
      getSettings: async () => ({ settings, revision }),
    });

    const [first] = await service.usageSource.discover({ kind: "global" });
    revision = "rev-b";
    settings = { ...settings, showCreditsBalance: false };
    const [second] = await service.usageSource.discover({ kind: "global" });

    assert.ok(first && second);
    assert.equal(first.key, second.key);
    assert.notDeepEqual(first.input, second.input);

    const report = await service.usageSource.fetch(second.input);
    assert.equal(report.status, "available");
    assert.equal(report.windows.length, 0);
    assert.deepEqual(
      report.balances?.map((b) => b.id),
      [
        "spend-daily",
        "spend-weekly",
        "spend-monthly",
        "spend-total",
        "free-daily-requests",
      ],
    );
    assert.equal(
      report.balances?.find((b) => b.id === "spend-daily")?.used,
      0.0425,
    );
  });
});

test("scopes session discovery strictly to sessions targeting OpenRouter", async () => {
  await withTempDirs(async ({ dataHome, configHome }) => {
    await writeFile(
      join(dataHome, "opencode", "auth.json"),
      JSON.stringify({ openrouter: { key: "sk-or-shared" } }),
    );
    const env = { XDG_DATA_HOME: dataHome, XDG_CONFIG_HOME: configHome };
    const service = createOpenRouterService({ env });

    const nonOpenRouter = await service.usageSource.discover({
      kind: "session",
      provider: "opencode",
      model: "anthropic/claude-sonnet-4",
      env,
    });
    assert.deepEqual(nonOpenRouter, []);

    const openRouterOnOpenCode = await service.usageSource.discover({
      kind: "session",
      provider: "opencode",
      model: "openrouter/anthropic/claude-sonnet-4",
      env,
    });
    assert.equal(openRouterOnOpenCode.length, 1);

    const matchingCodexProxy = await service.usageSource.discover({
      kind: "session",
      provider: "codex",
      env: {
        OPENAI_BASE_URL: "https://openrouter.ai/api/v1",
        OPENAI_API_KEY: "sk-or-shared",
      },
    });
    assert.equal(matchingCodexProxy.length, 1);

    const mismatchedCodexProxy = await service.usageSource.discover({
      kind: "session",
      provider: "codex",
      env: {
        OPENAI_BASE_URL: "https://openrouter.ai/api/v1",
        OPENAI_API_KEY: "sk-or-different-account",
      },
    });
    assert.deepEqual(mismatchedCodexProxy, []);
  });
});

test("does not resurrect a removed OpenCode v2 credential from stale auth.json", async () => {
  await withTempDirs(async ({ dataHome, configHome }) => {
    seedOpenCodeDb(join(dataHome, "opencode", "opencode.db"), []);
    await writeFile(
      join(dataHome, "opencode", "auth.json"),
      JSON.stringify({ openrouter: { key: "sk-or-stale" } }),
    );
    const service = createOpenRouterService({
      env: { XDG_DATA_HOME: dataHome, XDG_CONFIG_HOME: configHome },
    });
    assert.deepEqual(await service.usageSource.discover({ kind: "global" }), []);
  });
});

test("resolves OpenCode database overrides like OpenCode", () => {
  const env = { HOME: "/home/example", OPENCODE_DB: "custom.db" };
  assert.deepEqual(resolveOpenCodePaths(env), {
    dbPath: "/home/example/.local/share/opencode/custom.db",
    authPath: "/home/example/.local/share/opencode/auth.json",
  });
  assert.equal(
    resolveOpenCodePaths({ ...env, OPENCODE_DB: "/var/lib/opencode/custom.db" }).dbPath,
    "/var/lib/opencode/custom.db",
  );
  assert.equal(resolveOpenCodePaths({ ...env, OPENCODE_DB: ":memory:" }).dbPath, ":memory:");
});

test("matches OpenCode sessions to the credential they actually use", async () => {
  await withTempDirs(async ({ dataHome, configHome }) => {
    const otherDataHome = join(dataHome, "other");
    await mkdir(join(otherDataHome, "opencode"), { recursive: true });
    seedOpenCodeDb(join(dataHome, "opencode", "opencode.db"), [
      {
        id: "a",
        integrationId: "openrouter",
        label: "Account A",
        value: JSON.stringify({ key: "sk-or-a" }),
        active: 1,
        timeUpdated: 100,
      },
    ]);
    seedOpenCodeDb(join(otherDataHome, "opencode", "opencode.db"), [
      {
        id: "b",
        integrationId: "openrouter",
        label: "Account B",
        value: JSON.stringify({ key: "sk-or-b" }),
        active: 1,
        timeUpdated: 100,
      },
    ]);

    const tokens: string[] = [];
    const fetchMock: typeof fetch = async (input, init) => {
      tokens.push(new Headers(init?.headers).get("authorization") ?? "");
      if (String(input).endsWith("/credits")) {
        return new Response(
          JSON.stringify({ data: { total_credits: 10, total_usage: 2 } }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ data: { usage: 2, limit: null, limit_remaining: null } }),
        { status: 200 },
      );
    };
    const env = { XDG_DATA_HOME: dataHome, XDG_CONFIG_HOME: configHome };
    const service = createOpenRouterService({ env, fetchImpl: fetchMock });
    const [globalAccount] = await service.usageSource.discover({ kind: "global" });
    assert.ok(globalAccount);

    const storeWins = await service.usageSource.discover({
      kind: "session",
      provider: "opencode",
      model: "openrouter/anthropic/claude-sonnet-4",
      env: { ...env, OPENROUTER_API_KEY: "sk-or-other" },
    });
    assert.equal(storeWins.length, 1);
    assert.equal(storeWins[0]?.key, globalAccount.key);
    const storeReport = await service.usageSource.fetch(storeWins[0]!.input);
    assert.equal(storeReport.status, "available");
    assert.deepEqual([...new Set(tokens)], ["Bearer sk-or-a"]);
    tokens.length = 0;

    const [otherStoreAccount] = await service.usageSource.discover({
      kind: "session",
      provider: "opencode",
      model: "openrouter/anthropic/claude-sonnet-4",
      env: { ...env, XDG_DATA_HOME: otherDataHome },
    });
    assert.ok(otherStoreAccount);
    assert.notEqual(otherStoreAccount.key, globalAccount.key);
    const report = await service.usageSource.fetch(otherStoreAccount.input);
    assert.equal(report.status, "available");
    assert.deepEqual([...new Set(tokens)], ["Bearer sk-or-b"]);
  });
});

test("does not session-match management-only credentials", async () => {
  await withTempDirs(async ({ dataHome, configHome }) => {
    const env = {
      XDG_DATA_HOME: dataHome,
      XDG_CONFIG_HOME: configHome,
      OPENROUTER_MANAGEMENT_KEY: "sk-or-management",
    };
    const service = createOpenRouterService({ env });
    assert.equal((await service.usageSource.discover({ kind: "global" })).length, 1);
    assert.deepEqual(
      await service.usageSource.discover({
        kind: "session",
        provider: "opencode",
        model: "openrouter/anthropic/claude-sonnet-4",
        env,
      }),
      [],
    );
  });
});

test("serializes concurrent saved-key mutations", async () => {
  await withTempDirs(async ({ dataHome, configHome }) => {
    const env = { XDG_DATA_HOME: dataHome, XDG_CONFIG_HOME: configHome };
    const fetchMock: typeof fetch = async (input) => {
      if (String(input).endsWith("/credits")) {
        return new Response(
          JSON.stringify({ data: { total_credits: 10, total_usage: 2 } }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ data: { usage: 2, limit: null, limit_remaining: null } }),
        { status: 200 },
      );
    };
    const service = createOpenRouterService({ env, fetchImpl: fetchMock });
    await Promise.all([
      service.saveCredential({ kind: "apiKey", key: "sk-or-api" }),
      service.saveCredential({ kind: "managementKey", key: "sk-or-management" }),
    ]);
    assert.deepEqual(await readSavedKeys(resolveSavedKeysPath(env)), {
      apiKey: "sk-or-api",
      managementKey: "sk-or-management",
    });
  });
});

test("keeps global management keys but suppresses them for alternate OpenCode session accounts", async () => {
  await withTempDirs(async ({ dataHome, configHome }) => {
    seedOpenCodeDb(join(dataHome, "opencode", "opencode.db"), [
      {
        id: "b",
        integrationId: "openrouter",
        label: "Account B",
        value: JSON.stringify({ key: "sk-or-b" }),
        active: 1,
        timeUpdated: 100,
      },
    ]);
    const env = { XDG_DATA_HOME: dataHome, XDG_CONFIG_HOME: configHome };
    await mkdir(join(configHome, "paseo-openrouter-usage"), { recursive: true });
    await writeFile(
      resolveSavedKeysPath(env),
      JSON.stringify({ managementKey: "sk-or-management-a" }),
    );
    const creditTokens: string[] = [];
    const fetchMock: typeof fetch = async (input, init) => {
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      if (String(input).endsWith("/credits")) {
        creditTokens.push(auth);
        return new Response(
          JSON.stringify({ data: { total_credits: 10, total_usage: 2 } }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ data: { usage: 2, limit: null, limit_remaining: null } }),
        { status: 200 },
      );
    };
    const service = createOpenRouterService({ env, fetchImpl: fetchMock });

    const [globalAccount] = await service.usageSource.discover({ kind: "global" });
    assert.ok(globalAccount);
    await service.usageSource.fetch(globalAccount.input);
    assert.deepEqual(creditTokens, ["Bearer sk-or-management-a"]);
    creditTokens.length = 0;

    const [sessionAccount] = await service.usageSource.discover({
      kind: "session",
      provider: "opencode",
      model: "openrouter/anthropic/claude-sonnet-4",
      env,
    });
    assert.ok(sessionAccount);
    const report = await service.usageSource.fetch(sessionAccount.input);
    assert.equal(report.status, "available");
    assert.deepEqual(creditTokens, ["Bearer sk-or-b"]);
  });
});

test("saved-only mode does not override a different OpenCode store login", async () => {
  await withTempDirs(async ({ dataHome, configHome }) => {
    seedOpenCodeDb(join(dataHome, "opencode", "opencode.db"), [
      {
        id: "b",
        integrationId: "openrouter",
        label: "Account B",
        value: JSON.stringify({ key: "sk-or-b" }),
        active: 1,
        timeUpdated: 100,
      },
    ]);
    const env = { XDG_DATA_HOME: dataHome, XDG_CONFIG_HOME: configHome };
    await mkdir(join(configHome, "paseo-openrouter-usage"), { recursive: true });
    await writeFile(resolveSavedKeysPath(env), JSON.stringify({ apiKey: "sk-or-a" }));
    const settings: UsageSettings = { ...defaultUsageSettings, credentialSource: "saved" };
    const service = createOpenRouterService({
      env,
      getSettings: async () => ({ settings, revision: "saved-1" }),
    });

    assert.deepEqual(
      await service.usageSource.discover({
        kind: "session",
        provider: "opencode",
        model: "openrouter/anthropic/claude-sonnet-4",
        env: { ...env, OPENROUTER_API_KEY: "sk-or-a" },
      }),
      [],
    );

    const emptyDataHome = join(dataHome, "empty");
    const [fallback] = await service.usageSource.discover({
      kind: "session",
      provider: "opencode",
      model: "openrouter/anthropic/claude-sonnet-4",
      env: {
        ...env,
        XDG_DATA_HOME: emptyDataHome,
        OPENROUTER_API_KEY: "sk-or-a",
      },
    });
    assert.ok(fallback);
  });
});

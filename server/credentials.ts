import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type {
  ActiveCredentialSource,
  CredentialKind,
  CredentialSource,
  CredentialStatus,
} from "../shared/contracts.ts";

const savedKeysFileSchema = z.object({
  apiKey: z.string().min(1).optional(),
  managementKey: z.string().min(1).optional(),
});

const openCodeAuthFileSchema = z.object({
  openrouter: z
    .object({
      key: z.string().min(1).optional(),
    })
    .optional(),
});

export interface SavedKeys {
  apiKey?: string;
  managementKey?: string;
}

export interface OpenCodePaths {
  dbPath: string;
  authPath: string;
}

export interface ResolvedCredentials {
  source: ActiveCredentialSource;
  apiKeySource?: Exclude<ActiveCredentialSource, "none">;
  apiKey?: string;
  managementKey?: string;
  hasExplicitManagementKey: boolean;
}

function resolveHome(env: NodeJS.ProcessEnv): string {
  return env.HOME || env.USERPROFILE || homedir();
}

function resolveDataHome(env: NodeJS.ProcessEnv): string {
  return env.XDG_DATA_HOME || join(resolveHome(env), ".local", "share");
}

function resolveConfigHome(env: NodeJS.ProcessEnv): string {
  if (env.XDG_CONFIG_HOME) return env.XDG_CONFIG_HOME;
  const home = resolveHome(env);
  if (process.platform === "win32") {
    return env.APPDATA || join(home, "AppData", "Roaming");
  }
  return join(home, ".config");
}

export function resolveOpenCodePaths(env: NodeJS.ProcessEnv = process.env): OpenCodePaths {
  const dataDir = join(resolveDataHome(env), "opencode");
  const override = env.OPENCODE_DB ?? "opencode.db";
  return {
    dbPath: override === ":memory:" ? override : resolve(dataDir, override),
    authPath: join(dataDir, "auth.json"),
  };
}

export function resolveSavedKeysPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(resolveConfigHome(env), "paseo-openrouter-usage", "keys.json");
}

interface OpenCodeDbCredential {
  modern: boolean;
  key?: string;
}

function readOpenCodeDbCredential(dbPath: string): OpenCodeDbCredential {
  if (dbPath === ":memory:") return { modern: true };
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return { modern: false };
  }
  let modern = false;
  try {
    const columns = db.prepare("pragma table_info(credential)").all() as Array<{ name: string }>;
    modern = columns.some((column) => column.name === "integration_id");
    if (!modern) return { modern: false };
    const rows = db
      .prepare(
        `select value from credential
         where (active = 1 or active is null)
           and (lower(integration_id) = 'openrouter' or (integration_id is null and lower(label) like '%openrouter%'))
         order by case when active = 1 then 0 else 1 end,
                  case when lower(integration_id) = 'openrouter' then 0 else 1 end,
                  time_updated desc`,
      )
      .all() as Array<{ value: string }>;
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.value) as { key?: unknown };
        const key = typeof parsed.key === "string" ? parsed.key.trim() : "";
        if (key.length > 0) return { modern: true, key };
      } catch {
        continue;
      }
    }
    return { modern: true };
  } catch {
    return { modern };
  } finally {
    db.close();
  }
}

export async function readOpenCodeAuthFileKey(authPath: string): Promise<string | undefined> {
  try {
    const parsed = openCodeAuthFileSchema.safeParse(JSON.parse(await readFile(authPath, "utf8")));
    if (!parsed.success) return undefined;
    const key = parsed.data.openrouter?.key?.trim();
    return key || undefined;
  } catch {
    return undefined;
  }
}

export async function readOpenCodeKey(paths: OpenCodePaths): Promise<string | undefined> {
  const stored = readOpenCodeDbCredential(paths.dbPath);
  if (stored.modern) return stored.key;
  return readOpenCodeAuthFileKey(paths.authPath);
}

export async function readSavedKeys(keysPath: string): Promise<SavedKeys> {
  try {
    const parsed = savedKeysFileSchema.safeParse(JSON.parse(await readFile(keysPath, "utf8")));
    if (!parsed.success) return {};
    return {
      apiKey: parsed.data.apiKey?.trim() || undefined,
      managementKey: parsed.data.managementKey?.trim() || undefined,
    };
  } catch {
    return {};
  }
}

async function writeSavedKeys(keysPath: string, keys: SavedKeys): Promise<void> {
  const dir = dirname(keysPath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tempPath = join(dir, `.keys.${randomUUID()}.tmp`);
  await writeFile(tempPath, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });
  await chmod(tempPath, 0o600).catch(() => undefined);
  await rename(tempPath, keysPath);
}

export async function writeSavedKey(
  keysPath: string,
  kind: CredentialKind,
  key: string,
): Promise<void> {
  const current = await readSavedKeys(keysPath);
  await writeSavedKeys(keysPath, { ...current, [kind]: key.trim() });
}

export async function deleteSavedKey(keysPath: string, kind: CredentialKind): Promise<void> {
  const current = await readSavedKeys(keysPath);
  delete current[kind];
  if (!current.apiKey && !current.managementKey) {
    await rm(keysPath, { force: true });
    return;
  }
  await writeSavedKeys(keysPath, current);
}

let credentialMutationQueue: Promise<void> = Promise.resolve();

export function serializeCredentialMutation<T>(operation: () => Promise<T>): Promise<T> {
  const result = credentialMutationQueue.then(operation, operation);
  credentialMutationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export async function resolveCredentials(options: {
  mode: CredentialSource;
  hostEnv?: NodeJS.ProcessEnv;
  openCodePaths?: OpenCodePaths;
  apiKeySource?: Exclude<ActiveCredentialSource, "none">;
}): Promise<ResolvedCredentials> {
  const hostEnv = options.hostEnv ?? process.env;
  const openCodePaths = options.openCodePaths ?? resolveOpenCodePaths(hostEnv);

  if (options.mode === "saved") {
    if (options.apiKeySource && options.apiKeySource !== "saved") {
      return { source: "none", hasExplicitManagementKey: false };
    }
    const saved = await readSavedKeys(resolveSavedKeysPath(hostEnv));
    return {
      source: saved.apiKey || saved.managementKey ? "saved" : "none",
      ...(saved.apiKey ? { apiKeySource: "saved" as const } : {}),
      apiKey: saved.apiKey,
      managementKey: saved.managementKey,
      hasExplicitManagementKey: Boolean(saved.managementKey),
    };
  }

  if (options.mode === "opencode") {
    if (options.apiKeySource && options.apiKeySource !== "opencode") {
      return { source: "none", hasExplicitManagementKey: false };
    }
    const openCodeKey = await readOpenCodeKey(openCodePaths);
    return {
      source: openCodeKey ? "opencode" : "none",
      ...(openCodeKey ? { apiKeySource: "opencode" as const } : {}),
      apiKey: openCodeKey,
      managementKey: undefined,
      hasExplicitManagementKey: false,
    };
  }

  const [saved, openCodeKey] = await Promise.all([
    readSavedKeys(resolveSavedKeysPath(hostEnv)),
    readOpenCodeKey(openCodePaths),
  ]);
  const envApiKey = hostEnv.OPENROUTER_API_KEY?.trim() || undefined;
  const envManagementKey = hostEnv.OPENROUTER_MANAGEMENT_KEY?.trim() || undefined;
  const keys = {
    saved: saved.apiKey,
    opencode: openCodeKey,
    env: envApiKey,
  };
  const apiKeySource =
    options.apiKeySource ??
    (saved.apiKey ? "saved" : openCodeKey ? "opencode" : envApiKey ? "env" : undefined);
  const apiKey = apiKeySource ? keys[apiKeySource] : undefined;

  if (options.apiKeySource && !apiKey) {
    return { source: "none", hasExplicitManagementKey: false };
  }

  const managementKey =
    options.apiKeySource === "opencode"
      ? undefined
      : options.apiKeySource === "env"
        ? envManagementKey
        : options.apiKeySource === "saved"
          ? saved.managementKey
          : saved.managementKey ?? envManagementKey;
  const source =
    apiKey && apiKeySource
      ? apiKeySource
      : saved.managementKey
        ? "saved"
        : envManagementKey
          ? "env"
          : "none";

  return {
    source,
    ...(apiKey && apiKeySource ? { apiKeySource } : {}),
    apiKey,
    managementKey,
    hasExplicitManagementKey: Boolean(managementKey),
  };
}

export async function inspectCredentialStatus(options: {
  mode: CredentialSource;
  hostEnv?: NodeJS.ProcessEnv;
}): Promise<CredentialStatus> {
  const hostEnv = options.hostEnv ?? process.env;
  const [saved, openCodeKey, resolved] = await Promise.all([
    readSavedKeys(resolveSavedKeysPath(hostEnv)),
    readOpenCodeKey(resolveOpenCodePaths(hostEnv)),
    resolveCredentials({ mode: options.mode, hostEnv }),
  ]);
  return {
    activeSource: resolved.source,
    hasSavedApiKey: Boolean(saved.apiKey),
    hasSavedManagementKey: Boolean(saved.managementKey),
    hasOpenCodeKey: Boolean(openCodeKey),
    hasEnvApiKey: Boolean(hostEnv.OPENROUTER_API_KEY?.trim()),
    hasEnvManagementKey: Boolean(hostEnv.OPENROUTER_MANAGEMENT_KEY?.trim()),
  };
}

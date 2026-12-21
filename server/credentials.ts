import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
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
  apiKey?: string;
  managementKey?: string;
  hasExplicitManagementKey: boolean;
}

function resolveHome(env: NodeJS.ProcessEnv): string {
  return env.HOME || env.USERPROFILE || homedir();
}

function resolveDataHome(env: NodeJS.ProcessEnv): string {
  if (env.XDG_DATA_HOME) return env.XDG_DATA_HOME;
  const home = resolveHome(env);
  if (process.platform === "win32") {
    return env.LOCALAPPDATA || join(home, "AppData", "Local");
  }
  return join(home, ".local", "share");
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
  const dataHome = resolveDataHome(env);
  return {
    dbPath: env.OPENCODE_DB || join(dataHome, "opencode", "opencode.db"),
    authPath: join(dataHome, "opencode", "auth.json"),
  };
}

export function resolveSavedKeysPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(resolveConfigHome(env), "paseo-openrouter-usage", "keys.json");
}

export function readOpenCodeDbKey(dbPath: string): string | undefined {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return undefined;
  }
  try {
    const rows = db
      .prepare(
        `select value from credential
         where active = 1
           and (lower(integration_id) = 'openrouter' or (integration_id is null and lower(label) like '%openrouter%'))
         order by case when lower(integration_id) = 'openrouter' then 0 else 1 end, time_updated desc`,
      )
      .all() as Array<{ value: string }>;
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.value) as { key?: unknown };
        const key = typeof parsed.key === "string" ? parsed.key.trim() : "";
        if (key.length > 0) return key;
      } catch {
        continue;
      }
    }
    return undefined;
  } catch {
    return undefined;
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
  return readOpenCodeDbKey(paths.dbPath) ?? (await readOpenCodeAuthFileKey(paths.authPath));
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

export async function resolveCredentials(options: {
  mode: CredentialSource;
  hostEnv?: NodeJS.ProcessEnv;
  openCodePaths?: OpenCodePaths;
}): Promise<ResolvedCredentials> {
  const hostEnv = options.hostEnv ?? process.env;
  const keysPath = resolveSavedKeysPath(hostEnv);
  const openCodePaths = options.openCodePaths ?? resolveOpenCodePaths(hostEnv);
  const [saved, openCodeKey] = await Promise.all([
    readSavedKeys(keysPath),
    readOpenCodeKey(openCodePaths),
  ]);
  const envApiKey = hostEnv.OPENROUTER_API_KEY?.trim() || undefined;
  const envManagementKey = hostEnv.OPENROUTER_MANAGEMENT_KEY?.trim() || undefined;

  if (options.mode === "saved") {
    const hasSaved = Boolean(saved.apiKey || saved.managementKey);
    return {
      source: hasSaved ? "saved" : "none",
      apiKey: saved.apiKey,
      managementKey: saved.managementKey,
      hasExplicitManagementKey: Boolean(saved.managementKey),
    };
  }

  if (options.mode === "opencode") {
    return {
      source: openCodeKey ? "opencode" : "none",
      apiKey: openCodeKey,
      managementKey: undefined,
      hasExplicitManagementKey: false,
    };
  }

  if (saved.apiKey || saved.managementKey) {
    return {
      source: "saved",
      apiKey: saved.apiKey ?? openCodeKey ?? envApiKey,
      managementKey: saved.managementKey ?? envManagementKey,
      hasExplicitManagementKey: Boolean(saved.managementKey ?? envManagementKey),
    };
  }

  if (openCodeKey) {
    return {
      source: "opencode",
      apiKey: openCodeKey,
      managementKey: envManagementKey,
      hasExplicitManagementKey: Boolean(envManagementKey),
    };
  }

  if (envApiKey || envManagementKey) {
    return {
      source: "env",
      apiKey: envApiKey,
      managementKey: envManagementKey,
      hasExplicitManagementKey: Boolean(envManagementKey),
    };
  }

  return {
    source: "none",
    hasExplicitManagementKey: false,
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

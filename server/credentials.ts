import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openCodeDbPath(env: NodeJS.ProcessEnv = process.env): string {
  const dataHome = env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
  return join(dataHome, "opencode", "opencode.db");
}

export function readOpenRouterKey(dbPath: string): string | null {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null;
  }
  try {
    const rows = db
      .prepare(
        "select value from credential where active = 1 and lower(label) like '%openrouter%' order by time_updated desc",
      )
      .all() as Array<{ value: string }>;
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.value) as { key?: unknown };
        if (typeof parsed.key === "string" && parsed.key.length > 0) {
          return parsed.key;
        }
      } catch {
        continue;
      }
    }
    return null;
  } finally {
    db.close();
  }
}

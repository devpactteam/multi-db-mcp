import type { Config } from "./config.js";

const WRITE_KEYWORDS = [
  "insert", "update", "delete", "replace", "truncate", "drop", "create",
  "alter", "rename", "grant", "revoke", "commit", "rollback", "savepoint",
  "load", "unload", "copy", "merge", "upsert", "call", "execute",
];

const WRITE_RE = new RegExp(`\\b(${WRITE_KEYWORDS.join("|")})\\b`, "i");

export function assertReadOnly(sql: string): void {
  const normalized = sql
    .replace(/--/g, "  ")
    .replace(/\/\*/g, "  ")
    .replace(/\*\//g, "  ");
  if (WRITE_RE.test(normalized)) {
    throw new Error(`Query blocked by read-only guardrail: contains disallowed keyword.`);
  }
}

export function matchesGuard(name: string, allow: string[], exclude: string[]): boolean {
  const matches = (pattern: string) => {
    const re = new RegExp("^" + pattern.replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i");
    return re.test(name);
  };

  if (exclude.some(matches)) return false;
  if (allow.length === 0) return true;
  return allow.some(matches);
}

export function filterAllowed<T extends { name: string }>(
  items: T[],
  guardrails: Config["guardrails"],
  kind: "databases" | "tables"
): T[] {
  const { allow, exclude } = guardrails[kind];
  return items.filter((item) => matchesGuard(item.name, allow, exclude));
}

export function enforceTableGuard(name: string, guardrails: Config["guardrails"]): void {
  if (!matchesGuard(name, guardrails.tables.allow, guardrails.tables.exclude)) {
    throw new Error(`Table '${name}' is not accessible by the configured guardrails.`);
  }
}

export function enforceDatabaseGuard(name: string, guardrails: Config["guardrails"]): void {
  if (!matchesGuard(name, guardrails.databases.allow, guardrails.databases.exclude)) {
    throw new Error(`Database '${name}' is not accessible by the configured guardrails.`);
  }
}

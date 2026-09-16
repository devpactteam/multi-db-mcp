import { z } from "zod";
import * as fs from "node:fs";

const engineSchema = z.enum(["mysql", "postgres", "mongodb", "clickhouse"]);

const accessListSchema = z
  .object({
    allow: z.array(z.string()).default([]),
    exclude: z.array(z.string()).default([]),
  })
  .default({ allow: [], exclude: [] });

const guardrailsSchema = z.object({
  databases: accessListSchema,
  tables: accessListSchema,
});

const rawConnSchema = z.object({
  engine: engineSchema,
  host: z.string().min(1),
  port: z.coerce.number().int().positive().optional(),
  user: z.string().min(1),
  password: z.string().default(""),
  database: z.string().optional(),
  options: z.record(z.string(), z.unknown()).default({}),
});

export const configSchema = z.object({
  connection: rawConnSchema,
  guardrails: guardrailsSchema.default({ databases: { allow: [], exclude: [] }, tables: { allow: [], exclude: [] } }),
  queryDefaults: z
    .object({
      maxRows: z.coerce.number().int().positive().default(1000),
      timeoutMs: z.coerce.number().int().positive().default(30000),
    })
    .default({ maxRows: 1000, timeoutMs: 30000 }),
});

export type Engine = z.infer<typeof engineSchema>;
export type Config = z.infer<typeof configSchema>;

export function loadConfig(): Config {
  let raw: unknown;

  if (process.env.DATABASE_MCP_CONFIG) {
    const data = fs.readFileSync(process.env.DATABASE_MCP_CONFIG, "utf8");
    raw = JSON.parse(data);
  } else if (process.env.DATABASE_MCP_CONFIG_JSON) {
    raw = JSON.parse(process.env.DATABASE_MCP_CONFIG_JSON);
  } else {
    raw = buildConfigFromEnv();
  }

  const result = configSchema.safeParse(raw);
  if (!result.success) {
    throw new Error(`Invalid configuration: ${result.error.message}`);
  }
  return result.data;
}

function buildConfigFromEnv(): unknown {
  const engine = process.env.DB_ENGINE;
  if (!engine) {
    throw new Error(
      "No configuration found. Provide DATABASE_MCP_CONFIG, DATABASE_MCP_CONFIG_JSON, or DB_ENGINE/DB_HOST/DB_USER/DB_PASSWORD."
    );
  }

  return {
    connection: {
      engine,
      host: process.env.DB_HOST,
      port: process.env.DB_PORT ? Number(process.env.DB_PORT) : undefined,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD || "",
      database: process.env.DB_NAME,
      options: process.env.DB_OPTIONS ? JSON.parse(process.env.DB_OPTIONS) : {},
    },
    guardrails: process.env.DB_GUARDRAILS ? JSON.parse(process.env.DB_GUARDRAILS) : undefined,
    queryDefaults: {
      maxRows: process.env.DB_MAX_ROWS ? Number(process.env.DB_MAX_ROWS) : undefined,
      timeoutMs: process.env.DB_TIMEOUT_MS ? Number(process.env.DB_TIMEOUT_MS) : undefined,
    },
  };
}

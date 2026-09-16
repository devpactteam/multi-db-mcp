import mysql from "mysql2/promise";
import { Client as PgClient } from "pg";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import type { EngineAdapter, ColumnInfo, QueryResult, TableSummary } from "./base.js";
import { assertReadOnly } from "../utils.js";
import type { Config } from "../config.js";

export class MySqlAdapter implements EngineAdapter {
  private conn?: mysql.Connection;

  constructor(private cfg: Config) {}

  async connect(): Promise<void> {
    const c = this.cfg.connection;
    this.conn = await mysql.createConnection({
      host: c.host,
      port: c.port ?? 3306,
      user: c.user,
      password: c.password,
      database: c.database,
      ...c.options,
    });
  }

  async disconnect(): Promise<void> {
    await this.conn?.end();
  }

  async listDatabases(): Promise<string[]> {
    const [rows] = await this.conn!.query("SHOW DATABASES");
    return (rows as { Database: string }[]).map((r) => r.Database);
  }

  async listTables(database?: string): Promise<{ name: string; schema?: string }[]> {
    const db = database || this.cfg.connection.database;
    const [rows] = await this.conn!.query("SHOW TABLES IN ??", [db]);
    const key = Object.keys(rows as Record<string, string>[])[0];
    return (rows as Record<string, string>[]).map((r) => ({ name: r[key], schema: db }));
  }

  async getSchema(table: string, database?: string): Promise<ColumnInfo[]> {
    const db = database || this.cfg.connection.database;
    const [rows] = await this.conn!.query(
      "SELECT * FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?",
      [db, table]
    );
    return (rows as mysql.RowDataPacket[]).map((r) => ({
      name: r.COLUMN_NAME as string,
      type: r.COLUMN_TYPE as string,
      nullable: r.IS_NULLABLE === "YES",
      default: r.COLUMN_DEFAULT,
      extra: r.COLUMN_COMMENT as string | undefined,
    }));
  }

  async getSummary(table: string, database?: string): Promise<TableSummary> {
    const db = database || this.cfg.connection.database;
    const [rows] = await this.conn!.query(
      "SELECT TABLE_ROWS, DATA_LENGTH + INDEX_LENGTH AS size_bytes FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?",
      [db, table]
    );
    const r = (rows as mysql.RowDataPacket[])[0];
    if (!r) return {};
    return {
      rowCount: Number(r.TABLE_ROWS ?? 0),
      sizeBytes: Number(r.size_bytes ?? 0),
      sizeReadable: formatBytes(Number(r.size_bytes ?? 0)),
    };
  }

  async runSelect(query: string, maxRows: number): Promise<QueryResult> {
    assertReadOnly(query);
    const [rows] = await this.conn!.query({ sql: query, rowsAsArray: false });
    const arr = Array.isArray(rows) ? rows : [];
    const columns = arr.length > 0 ? Object.keys(arr[0]) : [];
    const truncated = arr.length > maxRows;
    const resultRows = arr.slice(0, maxRows) as Record<string, unknown>[];
    return { columns, rows: resultRows, rowCount: resultRows.length, truncated };
  }
}

export class PostgresAdapter implements EngineAdapter {
  private client?: PgClient;

  constructor(private cfg: Config) {}

  async connect(): Promise<void> {
    const c = this.cfg.connection;
    this.client = new PgClient({
      host: c.host,
      port: c.port ?? 5432,
      user: c.user,
      password: c.password,
      database: c.database,
      ...c.options,
    });
    await this.client.connect();
  }

  async disconnect(): Promise<void> {
    await this.client?.end();
  }

  async listDatabases(): Promise<string[]> {
    const res = await this.client!.query("SELECT datname FROM pg_database WHERE datistemplate = false");
    return res.rows.map((r) => r.datname as string);
  }

  async listTables(database?: string): Promise<{ name: string; schema?: string }[]> {
    const db = database || this.cfg.connection.database;
    const res = await this.client!.query(
      "SELECT table_schema, table_name FROM information_schema.tables WHERE table_catalog = $1 AND table_type = 'BASE TABLE'",
      [db]
    );
    return res.rows.map((r) => ({ schema: r.table_schema as string, name: r.table_name as string }));
  }

  async getSchema(table: string, database?: string): Promise<ColumnInfo[]> {
    const res = await this.client!.query(
      `SELECT column_name, data_type, is_nullable, column_default
       FROM information_schema.columns
       WHERE table_name = $1
       ORDER BY ordinal_position`,
      [table]
    );
    return res.rows.map((r) => ({
      name: r.column_name as string,
      type: r.data_type as string,
      nullable: r.is_nullable === "YES",
      default: r.column_default,
    }));
  }

  async getSummary(table: string, database?: string): Promise<TableSummary> {
    const res = await this.client!.query("SELECT pg_total_relation_size($1) AS size_bytes", [table]);
    const sizeBytes = Number(res.rows[0]?.size_bytes ?? 0);
    const safeTable = table.replace(/"/g, '""');
    const countRes = await this.client!.query(`SELECT COUNT(*) AS cnt FROM "${safeTable}"`);
    return {
      rowCount: Number(countRes.rows[0]?.cnt ?? 0),
      sizeBytes,
      sizeReadable: formatBytes(sizeBytes),
    };
  }

  async runSelect(query: string, maxRows: number): Promise<QueryResult> {
    assertReadOnly(query);
    const res = await this.client!.query(query);
    const rows = res.rows as Record<string, unknown>[];
    const truncated = rows.length > maxRows;
    return {
      columns: res.fields.map((f) => f.name),
      rows: rows.slice(0, maxRows),
      rowCount: Math.min(rows.length, maxRows),
      truncated,
    };
  }
}

export class ClickHouseAdapter implements EngineAdapter {
  private client?: ClickHouseClient;

  constructor(private cfg: Config) {}

  async connect(): Promise<void> {
    const c = this.cfg.connection;
    this.client = createClient({
      host: `http://${c.host}:${c.port ?? 8123}`,
      username: c.user,
      password: c.password,
      database: c.database,
      ...c.options,
    });
    await this.client.ping();
  }

  async disconnect(): Promise<void> {
    await this.client?.close();
  }

  async listDatabases(): Promise<string[]> {
    const res = await this.client!
      .query({ query: "SHOW DATABASES", format: "JSONEachRow" })
      .then((r) => r.json() as Promise<Record<string, string>[]>);
    return res.map((r) => r.name);
  }

  async listTables(database?: string): Promise<{ name: string; schema?: string }[]> {
    const query = database ? `SHOW TABLES FROM "${database}"` : "SHOW TABLES";
    const res = await this.client!
      .query({ query, format: "JSONEachRow" })
      .then((r) => r.json() as Promise<Record<string, string>[]>);
    return res.map((r) => ({ name: r.name, schema: database }));
  }

  async getSchema(table: string, database?: string): Promise<ColumnInfo[]> {
    const fullName = database ? `"${database}"."${table}"` : `"${table}"`;
    const res = await this.client!
      .query({ query: `DESCRIBE TABLE ${fullName}`, format: "JSONEachRow" })
      .then((r) => r.json() as Promise<Record<string, string>[]>);
    return res.map((r) => ({
      name: r.name,
      type: r.type,
      default: r.default_expression,
      extra: r.comment,
    }));
  }

  async getSummary(table: string, database?: string): Promise<TableSummary> {
    const fullName = database ? `"${database}"."${table}"` : `"${table}"`;
    const safeTable = table.replace(/'/g, "\\'");
    const safeDb = (database || this.cfg.connection.database || "default").replace(/'/g, "\\'");
    const [rowsRes, bytesRes] = await Promise.all([
      this.client!
        .query({ query: `SELECT COUNT() AS cnt FROM ${fullName}`, format: "JSONEachRow" })
        .then((r) => r.json() as Promise<{ cnt: string }[]>),
      this.client!
        .query({
          query: `SELECT total_bytes FROM system.tables WHERE name = '${safeTable}' AND database = '${safeDb}'`,
          format: "JSONEachRow",
        })
        .then((r) => r.json() as Promise<{ total_bytes: string }[]>),
    ]);
    const sizeBytes = Number(bytesRes[0]?.total_bytes ?? 0);
    return {
      rowCount: Number(rowsRes[0]?.cnt ?? 0),
      sizeBytes,
      sizeReadable: formatBytes(sizeBytes),
    };
  }

  async runSelect(query: string, maxRows: number): Promise<QueryResult> {
    assertReadOnly(query);
    const res = await this.client!
      .query({ query, format: "JSONEachRow" })
      .then((r) => r.json() as Promise<Record<string, unknown>[]>);
    const truncated = res.length > maxRows;
    const rows = res.slice(0, maxRows);
    const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
    return { columns, rows, rowCount: rows.length, truncated };
  }
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

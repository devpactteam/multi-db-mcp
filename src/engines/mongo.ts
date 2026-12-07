import { MongoClient, type Db, type Sort } from "mongodb";
import type { EngineAdapter, ColumnInfo, QueryResult, TableSummary } from "./base.js";
import type { Config } from "../config.js";

export class MongoAdapter implements EngineAdapter {
  private client?: MongoClient;
  private db?: Db;

  constructor(private cfg: Config) {}

  async connect(): Promise<void> {
    const c = this.cfg.connection;
    const url = c.options?.url as string | undefined;
    const auth = encodeURIComponent(c.user) + ":" + encodeURIComponent(c.password);
    const uri = url || `mongodb://${auth}@${c.host}:${c.port ?? 27017}`;
    this.client = new MongoClient(uri, { ...(c.options as Record<string, unknown> | undefined) });
    await this.client.connect();
    if (c.database) this.db = this.client.db(c.database);
  }

  async disconnect(): Promise<void> {
    await this.client?.close();
  }

  private getDb(database?: string): Db {
    const name = database || this.cfg.connection.database;
    if (!name) throw new Error("No MongoDB database specified.");
    return this.client!.db(name);
  }

  async listDatabases(): Promise<string[]> {
    const res = await this.client!.db().admin().listDatabases();
    return res.databases.map((d) => d.name);
  }

  async listTables(database?: string): Promise<{ name: string; schema?: string }[]> {
    const db = this.getDb(database);
    // Metadata needs decoded documents even when the client defaults to raw BSON.
    const collections = await db.listCollections({}, {
      nameOnly: true,
      authorizedCollections: true,
      raw: false,
    }).toArray();
    return collections.map((collection) => {
      if (typeof collection?.name !== "string" || collection.name.length === 0) {
        throw new Error("MongoDB listCollections returned an entry without a valid collection name.");
      }
      return { name: collection.name, schema: db.databaseName };
    });
  }

  async getSchema(table: string, database?: string): Promise<ColumnInfo[]> {
    const db = this.getDb(database);
    const sample = await db.collection(table).findOne();
    if (!sample) return [];
    return Object.entries(sample).map(([name, value]) => ({
      name,
      type: inferBsonType(value),
    }));
  }

  async getSummary(table: string, database?: string): Promise<TableSummary> {
    const db = this.getDb(database);
    const stats = await db.command({ collStats: table });
    const sizeBytes = Number(stats.size ?? 0);
    return {
      rowCount: Number(stats.count ?? 0),
      sizeBytes,
      sizeReadable: formatBytes(sizeBytes),
    };
  }

  async runSelect(query: string, maxRows: number): Promise<QueryResult> {
    const parsed = parseMongoQuery(query);
    const db = this.getDb(parsed.database);
    const coll = db.collection(parsed.collection);

    let cursor = coll.find(parsed.filter || {});
    if (parsed.projection) cursor = cursor.project(parsed.projection);
    if (parsed.sort) cursor = cursor.sort(parsed.sort as Sort);
    if (parsed.skip) cursor = cursor.skip(parsed.skip);
    if (parsed.limit) cursor = cursor.limit(Math.min(parsed.limit, maxRows));
    else cursor = cursor.limit(maxRows);

    const rows = await cursor.toArray();
    const truncated = rows.length > maxRows;
    const resultRows = rows.slice(0, maxRows).map(normalizeObjectIds);
    const columns = resultRows.length > 0 ? Object.keys(resultRows[0]) : [];
    return { columns, rows: resultRows, rowCount: resultRows.length, truncated };
  }
}

function inferBsonType(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return Number.isInteger(value) ? "int" : "double";
  if (typeof value === "string") return "string";
  if (value instanceof Date) return "date";
  if (Array.isArray(value)) return "array";
  if (typeof value === "object") return "object";
  return typeof value;
}

function normalizeObjectIds(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (
      v &&
      typeof v === "object" &&
      "toHexString" in v &&
      typeof (v as { toHexString: () => string }).toHexString === "function"
    ) {
      out[k] = (v as { toHexString: () => string }).toHexString();
    } else if (Array.isArray(v)) {
      out[k] = v.map((item) =>
        item && typeof item === "object" && "toHexString" in item
          ? (item as { toHexString: () => string }).toHexString()
          : item
      );
    } else {
      out[k] = v;
    }
  }
  return out;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

interface ParsedMongoQuery {
  database?: string;
  collection: string;
  filter?: Record<string, unknown>;
  projection?: Record<string, unknown>;
  sort?: Record<string, unknown>;
  skip?: number;
  limit?: number;
}

function parseMongoQuery(query: string): ParsedMongoQuery {
  let parsed: unknown;
  try {
    parsed = JSON.parse(query);
  } catch {
    throw new Error("MongoDB query must be valid JSON.");
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("MongoDB query must be a JSON object.");
  }

  const obj = parsed as Record<string, unknown>;

  if (!obj.collection || typeof obj.collection !== "string") {
    throw new Error("MongoDB query JSON must contain a 'collection' string.");
  }

  return {
    database: obj.database ? String(obj.database) : undefined,
    collection: obj.collection,
    filter: obj.filter as Record<string, unknown> | undefined,
    projection: obj.projection as Record<string, unknown> | undefined,
    sort: obj.sort as Record<string, unknown> | undefined,
    skip: obj.skip ? Number(obj.skip) : undefined,
    limit: obj.limit ? Number(obj.limit) : undefined,
  };
}

import type { Config, Engine } from "./config.js";
import type { EngineAdapter } from "./engines/base.js";
import { MySqlAdapter, PostgresAdapter, ClickHouseAdapter } from "./engines/sql.js";
import { MongoAdapter } from "./engines/mongo.js";

export function createAdapter(config: Config): EngineAdapter {
  switch (config.connection.engine) {
    case "mysql":
      return new MySqlAdapter(config);
    case "postgres":
      return new PostgresAdapter(config);
    case "clickhouse":
      return new ClickHouseAdapter(config);
    case "mongodb":
      return new MongoAdapter(config);
    default:
      throw new Error(`Unsupported engine: ${config.connection.engine as Engine}`);
  }
}

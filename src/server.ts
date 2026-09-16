import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { createAdapter } from "./engine-factory.js";
import { loadConfig, type Config } from "./config.js";
import {
  filterAllowed,
  enforceDatabaseGuard,
  enforceTableGuard,
  assertReadOnly,
} from "./utils.js";

const tools: Tool[] = [
  {
    name: "list_databases",
    description: "List accessible databases on the connected server.",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "list_tables",
    description: "List accessible tables/collections. Optionally filter by database.",
    inputSchema: {
      type: "object",
      properties: {
        database: { type: "string", description: "Optional database name" },
      },
    },
  },
  {
    name: "get_schema",
    description: "Get column/schema information for a table or collection.",
    inputSchema: {
      type: "object",
      properties: {
        table: { type: "string", description: "Table or collection name" },
        database: { type: "string", description: "Optional database name" },
      },
      required: ["table"],
    },
  },
  {
    name: "get_summary",
    description: "Get row count and size summary for a table or collection.",
    inputSchema: {
      type: "object",
      properties: {
        table: { type: "string", description: "Table or collection name" },
        database: { type: "string", description: "Optional database name" },
      },
      required: ["table"],
    },
  },
  {
    name: "select_data",
    description: "Run a read-only SELECT/SQL query or MongoDB find JSON. Blocked if it contains writes.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "SQL SELECT query or MongoDB find JSON" },
        maxRows: { type: "number", description: "Maximum rows to return (default from config)" },
      },
      required: ["query"],
    },
  },
];

export async function startServer(): Promise<void> {
  const config = loadConfig();
  const adapter = createAdapter(config);

  const server = new Server(
    { name: "database-mcp", version: "1.0.0" },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    try {
      await ensureConnected(adapter);
      const result = await handleToolCall(req.params.name, req.params.arguments ?? {}, config, adapter);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: "text", text: JSON.stringify({ error: message }, null, 2) }],
        isError: true,
      };
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Connect to the database in the background so credential/network errors do
  // not prevent the MCP handshake from completing.
  ensureConnected(adapter).catch(() => {
    // Errors are surfaced on the next tool call; no need to crash the process.
  });

  process.on("SIGINT", async () => {
    await adapter.disconnect();
    await server.close();
    process.exit(0);
  });
}

async function handleToolCall(
  name: string,
  args: Record<string, unknown>,
  config: Config,
  adapter: import("./engines/base.js").EngineAdapter
) {
  switch (name) {
    case "list_databases": {
      const dbs = await adapter.listDatabases();
      return {
        databases: filterAllowed(dbs.map(name => ({ name })), config.guardrails, "databases").map(d => d.name),
      };
    }

    case "list_tables": {
      const database = args.database ? String(args.database) : undefined;
      if (database) enforceDatabaseGuard(database, config.guardrails);
      const tables = await adapter.listTables(database);
      return {
        tables: filterAllowed(tables, config.guardrails, "tables").map(t => ({ name: t.name, schema: t.schema })),
      };
    }

    case "get_schema": {
      const table = String(args.table);
      const database = args.database ? String(args.database) : undefined;
      enforceTableGuard(table, config.guardrails);
      if (database) enforceDatabaseGuard(database, config.guardrails);
      const schema = await adapter.getSchema(table, database);
      return { table, database, schema };
    }

    case "get_summary": {
      const table = String(args.table);
      const database = args.database ? String(args.database) : undefined;
      enforceTableGuard(table, config.guardrails);
      if (database) enforceDatabaseGuard(database, config.guardrails);
      const summary = await adapter.getSummary(table, database);
      return { table, database, summary };
    }

    case "select_data": {
      const query = String(args.query);
      if (config.connection.engine !== "mongodb") {
        assertReadOnly(query);
      }
      const maxRows = args.maxRows ? Number(args.maxRows) : config.queryDefaults.maxRows;
      const result = await adapter.runSelect(query, maxRows);
      return { query, maxRows, ...result };
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function ensureConnected(adapter: import("./engines/base.js").EngineAdapter): Promise<void> {
  // Adapters without an explicit connect check can be reconnected safely; call
  // connect only when not already connected.
  try {
    await adapter.connect();
  } catch (err) {
    // If already connected, ignore. Otherwise rethrow.
    if (err instanceof Error && err.message.includes("already connected")) {
      return;
    }
    throw err;
  }
}

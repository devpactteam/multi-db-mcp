import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer as createHttpServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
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

const RELEASE_VERSION = "1.2.0";

const tools: Tool[] = [
  {
    name: "get_release_version",
    description: "Return the release version compiled into the running MCP server.",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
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
  const transport = process.env.MCP_TRANSPORT ?? "stdio";
  const authSetting = process.env.MCP_AUTH_ENABLED ?? "false";
  if (authSetting !== "true" && authSetting !== "false") throw new Error("MCP_AUTH_ENABLED must be true or false");
  const authEnabled = authSetting === "true";
  const token = process.env.MCP_AUTH_TOKEN;
  if (authEnabled && (!token || !/^[\x21-\x7e]+$/.test(token))) throw new Error("MCP_AUTH_TOKEN must be a non-empty token without spaces or control characters when authentication is enabled");
  if (transport === "stdio") {
    if (authEnabled) throw new Error("MCP_AUTH_ENABLED requires MCP_TRANSPORT=http; stdio clients cannot provide an HTTP token");
    const adapter = createAdapter(config);
    const server = createMcpServer(config, adapter);
    await server.connect(new StdioServerTransport());
    process.on("SIGINT", async () => {
      await server.close();
      await adapter.disconnect();
      process.exit(0);
    });
    return;
  }
  if (transport !== "http") throw new Error("MCP_TRANSPORT must be stdio or http");
  const port = Number(process.env.MCP_PORT ?? "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("MCP_PORT must be between 1 and 65535");
  const host = process.env.MCP_HOST ?? "127.0.0.1";
  const httpServer = createHttpServer(async (req, res) => {
    if (req.url !== "/mcp") { res.writeHead(404).end(); return; }
    if (authEnabled && !validToken(req.headers.authorization, token!)) {
      res.writeHead(401, { "WWW-Authenticate": 'Bearer realm="database-mcp"', "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    if (req.method !== "POST") { res.writeHead(405, { Allow: "POST" }).end(); return; }
    const adapter = createAdapter(config);
    const server = createMcpServer(config, adapter);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => { void server.close().finally(() => adapter.disconnect()).catch(() => {}); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      console.error("MCP request failed:", err);
      if (!res.headersSent) res.writeHead(500).end();
      else res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, host, () => { httpServer.off("error", reject); resolve(); });
  });
  console.error(`Database MCP HTTP server listening on ${host}:${port}/mcp`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => httpServer.close(() => process.exit(0)));
}

function validToken(authorization: string | undefined, expected: string): boolean {
  const match = authorization?.match(/^Bearer ([\x21-\x7e]+)$/i);
  if (!match) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(match[1]), digest(expected));
}

function createMcpServer(config: Config, adapter: import("./engines/base.js").EngineAdapter): Server {
  let connection: Promise<void> | undefined;

  const server = new Server(
    { name: "database-mcp", version: RELEASE_VERSION },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    try {
      const { name, arguments: args } = req.params;
      if (name !== "get_release_version") {
        connection ??= adapter.connect().catch((err) => { connection = undefined; throw err; });
        await connection;
      }
      const result = await handleToolCall(name, args ?? {}, config, adapter);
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

  return server;
}

async function handleToolCall(
  name: string,
  args: Record<string, unknown>,
  config: Config,
  adapter: import("./engines/base.js").EngineAdapter
) {
  switch (name) {
    case "get_release_version":
      return { version: RELEASE_VERSION };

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


# Database MCP Server

A read-only, dynamic Model Context Protocol (MCP) server for inspecting MySQL, PostgreSQL, MongoDB, and ClickHouse databases. Connect with host, user, password, and engine, then expose safe tools to list databases, tables, schemas, summaries, and run `SELECT` / `find` / `EXPLAIN` queries.

## Features

- **Multi-engine**: MySQL, PostgreSQL, MongoDB, ClickHouse
- **Read-only guardrails**: Blocks `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `DROP`, `CREATE`, `ALTER`, and other write keywords
- **Configurable access control**: Allow/exclude databases and tables with wildcard patterns
- **MCP tools**:
  - `list_databases`
  - `list_tables`
  - `get_schema`
  - `get_summary`
  - `select_data`

## Installation

```bash
# Clone or copy this project, then install dependencies
cd database-mcp
npm install

# Build the TypeScript source
npm run build
```

## Configuration

You can configure the server in three ways. The first source found wins:

1. `DATABASE_MCP_CONFIG` — path to a JSON config file
2. `DATABASE_MCP_CONFIG_JSON` — inline JSON string
3. Environment variables (`DB_ENGINE`, `DB_HOST`, `DB_USER`, ...)

### JSON config file

Create `config.json` next to the project, then run with `DATABASE_MCP_CONFIG=./config.json`.
Complete per-engine templates are available in `config_files/sample/`:

- `mysql.sample.json`
- `postgres.sample.json`
- `mongodb.sample.json`
- `clickhouse.sample.json`

```json
{
  "connection": {
    "engine": "mysql",
    "host": "localhost",
    "port": 3306,
    "user": "reader",
    "password": "secret",
    "database": "shop",
    "options": {}
  },
  "guardrails": {
    "databases": {
      "allow": ["shop", "analytics"],
      "exclude": ["mysql", "information_schema", "performance_schema", "sys"]
    },
    "tables": {
      "allow": ["orders", "users", "products"],
      "exclude": ["passwords", "*_secret"]
    }
  },
  "queryDefaults": {
    "maxRows": 1000,
    "timeoutMs": 30000
  }
}
```

### Environment variables

```bash
export DB_ENGINE=mysql
export DB_HOST=localhost
export DB_PORT=3306
export DB_USER=reader
export DB_PASSWORD=secret
export DB_NAME=shop
export DB_MAX_ROWS=1000
export DB_TIMEOUT_MS=30000
# optional
export DB_OPTIONS='{}'
export DB_GUARDRAILS='{"databases":{"allow":["shop"],"exclude":["mysql"]},"tables":{"allow":["orders"],"exclude":["passwords"]}}'
```

### Configuration fields

| Field | Description |
|-------|-------------|
| `connection.engine` | `mysql`, `postgres`, `mongodb`, or `clickhouse` |
| `connection.host` | Database host |
| `connection.port` | Database port (optional; defaults: MySQL 3306, PostgreSQL 5432, MongoDB 27017, ClickHouse 8123) |
| `connection.user` | Username |
| `connection.password` | Password |
| `connection.database` | Default database/collection |
| `connection.options` | Extra driver options |
| `guardrails.databases.allow` | Allowed database patterns (`*` wildcards supported) |
| `guardrails.databases.exclude` | Excluded database patterns |
| `guardrails.tables.allow` | Allowed table patterns |
| `guardrails.tables.exclude` | Excluded table patterns |
| `queryDefaults.maxRows` | Default row limit for `select_data` |
| `queryDefaults.timeoutMs` | Reserved for future query timeout enforcement |

## Usage with Codex

Add the server to your Codex MCP settings file.

```json
{
  "mcpServers": {
    "database": {
      "command": "node",
      "args": ["/full/path/to/database-mcp/dist/index.js"],
      "env": {
        "DATABASE_MCP_CONFIG": "/full/path/to/database-mcp/config.json"
      }
    }
  }
}
```

Restart Codex. The tools will appear automatically and you can ask things like:

- "List the tables in the shop database."
- "Show me the schema of the orders table."
- "Run a SELECT showing top 10 orders by total."

## Usage with Claude Code

Add the server to your Claude Code MCP config (`~/.claude-code/settings.json` or project-local `.claude-code/settings.json`):

```json
{
  "mcpServers": {
    "database": {
      "command": "node",
      "args": ["/full/path/to/database-mcp/dist/index.js"],
      "env": {
        "DATABASE_MCP_CONFIG": "/full/path/to/database-mcp/config.json"
      }
    }
  }
}
```

Restart Claude Code, then use natural language to invoke the tools.

## Running locally

```bash
# From source
DATABASE_MCP_CONFIG=./config.json npm run dev

# From built output
DATABASE_MCP_CONFIG=./config.json npm start
```

## Query examples

### MySQL / PostgreSQL / ClickHouse

```sql
SELECT id, email, created_at FROM users LIMIT 10;
EXPLAIN SELECT * FROM orders WHERE status = 'pending';
```

### MongoDB

Pass a JSON object. The `collection` field is required.

```json
{
  "collection": "users",
  "filter": { "active": true },
  "projection": { "email": 1, "createdAt": 1 },
  "sort": { "createdAt": -1 },
  "limit": 10
}
```

## Security notes

- The server inspects every SQL query and rejects any containing write keywords.
- Only `SELECT`, `SHOW`, `DESCRIBE`, `EXPLAIN`, and read-only `WITH`/`FROM` style queries are intended to pass.
- Guardrails filter listings and also block schema/summary access to excluded tables.
- For production use, connect with a dedicated read-only database user.

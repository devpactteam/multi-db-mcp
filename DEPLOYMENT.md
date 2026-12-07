# Production deployment guide

Both instances are installed on `188.121.120.137` and run as systemd services. Each has its own `.env` and bearer token.

| Service | Directory | Nginx public port | Local application port |
| --- | --- | --- | --- |
| `mysql-mcp-server` | `/home/ubuntu/mysql-mcp-server` | 18080 | 19091 |
| `mongo-mcp-server` | `/home/ubuntu/mongo-mcp-server` | 18081 | 19092 |

The Nginx configuration files are `/etc/nginx/conf.d/mysql-mcp-server.conf` and `/etc/nginx/conf.d/mongo-mcp-server.conf`. UFW permits both public ports. Both services use a separate Node 22 runtime under `/home/ubuntu/.local/opt/`.

## Configure database connections

Connect with `ssh ubuntu@188.121.120.137`. Edit the `.env` file in each instance's directory and replace its `DB_*` placeholders with the connection details for a dedicated read-only database account. Change the host, port, engine, or database if necessary. Preserve `MCP_AUTH_TOKEN` unless rotating it. Keep each file private with `chmod 600 /home/ubuntu/{mysql-mcp-server,mongo-mcp-server}/.env`. Restart the changed service:

```bash
sudo systemctl restart mysql-mcp-server
sudo systemctl restart mongo-mcp-server
sudo systemctl status mysql-mcp-server mongo-mcp-server --no-pager
```

A database connection is attempted when a tool is called. After configuration, ask Codex to list databases or tables. Database permissions must restrict sensitive data: the MCP server's table and database guardrails do not constrain arbitrary `select_data` queries.

## Connect securely using SSH

The public endpoints on ports 18080 and 18081 use **plain HTTP**. Tokens and query results sent directly to those endpoints can be read on the network. Until HTTPS is configured, each developer with authorized SSH access can use tunnels:

```bash
ssh -N -L 18080:127.0.0.1:18080 -L 18081:127.0.0.1:18081 ubuntu@188.121.120.137
```

Keep the tunnel running. Obtain each token from `MCP_AUTH_TOKEN` in the corresponding server `.env` and share it through a secure channel. Never commit tokens to Git. On each developer's machine, set the appropriate environment variables in the environment that launches Codex:

```bash
export MYSQL_MCP_TOKEN='paste-mysql-token-here'
export MONGO_MCP_TOKEN='paste-mongo-token-here'
```

Add the following to `~/.codex/config.toml`:

```toml
[mcp_servers.mysql]
url = "http://127.0.0.1:18080/mcp"
bearer_token_env_var = "MYSQL_MCP_TOKEN"

[mcp_servers.mongo]
url = "http://127.0.0.1:18081/mcp"
bearer_token_env_var = "MONGO_MCP_TOKEN"
```

Start or restart Codex from the environment containing the tokens and run `codex mcp list`. GUI/IDE processes must also inherit the variables. Once HTTPS is configured, use its HTTPS URLs instead of the tunnel URLs.

## Operations

- Each instance has a separate token. To revoke one, generate `openssl rand -hex 32`, replace `MCP_AUTH_TOKEN` in that instance's `.env`, restart its service, and distribute the replacement securely.
- Check logs with `sudo journalctl -u mysql-mcp-server -n 50 --no-pager` or replace the service name with `mongo-mcp-server`.
- Validate Nginx changes with `sudo nginx -t` before `sudo systemctl reload nginx`.
- Restrict the UFW rules to trusted IPs or remove them if everyone uses SSH tunnels. Do not send tokens directly to the public HTTP ports.
- Both checkouts use Git commit `0eabcdb8da0d6798c03d21c0ba9c5e8e9f228d2e`.

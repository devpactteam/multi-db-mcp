#!/usr/bin/env node
import "dotenv/config";
import { startServer } from "./server.js";

startServer().catch((err) => {
  console.error("Fatal error starting database MCP server:", err);
  process.exit(1);
});

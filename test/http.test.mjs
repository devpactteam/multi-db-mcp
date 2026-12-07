import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

async function port() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const value = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return value;
}
async function start(extra) {
  const p = await port();
  const child = spawn(process.execPath, ['dist/index.js'], { env: { ...process.env, DATABASE_MCP_CONFIG: '', DATABASE_MCP_CONFIG_JSON: '', DB_ENGINE: 'mysql', DB_HOST: '127.0.0.1', DB_USER: 'test', MCP_TRANSPORT: 'http', MCP_HOST: '127.0.0.1', MCP_PORT: String(p), ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  child.stderr.on('data', data => { errors += data; });
  for (let i = 0; i < 100; i++) {
    if (errors.includes('listening on')) return { child, url: `http://127.0.0.1:${p}/mcp` };
    if (child.exitCode !== null) throw new Error(errors);
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  child.kill();
  throw new Error(`Server did not start: ${errors}`);
}
function request(url, token, body = { jsonrpc: '2.0', id: 1, method: 'tools/list' }) {
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(token === undefined ? {} : { Authorization: token }) }, body: JSON.stringify(body) });
}
test('HTTP authentication protects all MCP requests and allows valid bearer tokens', async t => {
  const { child, url } = await start({ MCP_AUTH_ENABLED: 'true', MCP_AUTH_TOKEN: 'test-secret' });
  t.after(() => child.kill('SIGTERM'));
  for (const token of [undefined, 'Bearer wrong', 'Basic test-secret']) assert.equal((await request(url, token)).status, 401);
  assert.equal((await fetch(url, { method: 'GET' })).status, 401);
  const init = await request(url, 'Bearer test-secret', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
  assert.equal(init.status, 200);
  assert.match(await init.text(), /database-mcp/);
  const list = await request(url, 'Bearer test-secret');
  assert.equal(list.status, 200);
  assert.match(await list.text(), /select_data/);
});
test('HTTP authentication can be disabled', async t => {
  const { child, url } = await start({ MCP_AUTH_ENABLED: 'false', MCP_AUTH_TOKEN: '' });
  t.after(() => child.kill('SIGTERM'));
  assert.equal((await request(url)).status, 200);
});
test('enabled authentication without a token fails at startup', async () => {
  await assert.rejects(start({ MCP_AUTH_ENABLED: 'true', MCP_AUTH_TOKEN: '' }), /MCP_AUTH_TOKEN/);
});

test('get_release_version reports the running release without a database connection', async t => {
  const { child, url } = await start({
    MCP_AUTH_ENABLED: 'false',
    DATABASE_MCP_CONFIG_JSON: JSON.stringify({
      connection: { engine: 'mysql', host: '127.0.0.1', port: await port(), user: 'test' },
    }),
  });
  t.after(() => child.kill('SIGTERM'));
  const client = new Client({ name: 'release-version-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));

  const { tools } = await client.listTools();
  assert.ok(tools.some(tool => tool.name === 'get_release_version'));
  const response = await client.callTool({ name: 'get_release_version', arguments: {} });
  assert.ok(!response.isError);
  const version = client.getServerVersion().version;
  assert.match(version, /^\d+\.\d+\.\d+/);
  assert.deepEqual(JSON.parse(response.content[0].text), { version });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { BSON, Long } from 'mongodb';

const OP_REPLY = 1;
const OP_QUERY = 2004;
const OP_MSG = 2013;

// Mock the wire response so the real driver still decodes the cursor batch.
async function startMongoMock(t) {
  const sockets = new Set();
  const commands = [];
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let pending = Buffer.alloc(0);

    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 16 && pending.length >= pending.readInt32LE(0)) {
        const length = pending.readInt32LE(0);
        const message = pending.subarray(0, length);
        pending = pending.subarray(length);
        const legacyQuery = message.readInt32LE(12) === OP_QUERY;
        const offset = legacyQuery ? message.indexOf(0, 20) + 9 : 21;
        const command = BSON.deserialize(message.subarray(offset));
        commands.push(command);
        const body = BSON.serialize(mongoResponse(command));
        const header = Buffer.alloc(legacyQuery ? 36 : 21);
        header.writeInt32LE(header.length + body.length, 0);
        header.writeInt32LE(message.readInt32LE(4), 8);
        header.writeInt32LE(legacyQuery ? OP_REPLY : OP_MSG, 12);
        if (legacyQuery) header.writeInt32LE(1, 32);
        socket.write(Buffer.concat([header, body]));
      }
    });
  });
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise(resolve => server.close(resolve));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, commands };
}

function mongoResponse(command) {
  if (command.ismaster || command.hello) {
    return { ok: 1, ismaster: true, isWritablePrimary: true, minWireVersion: 0, maxWireVersion: 17 };
  }
  if (command.saslStart) return { ok: 1 };
  if (command.listDatabases) return { ok: 1, databases: [{ name: 'catalog' }] };
  if (command.listCollections) {
    const database = command.$db;
    if (database === 'denied') return { ok: 0, code: 13, errmsg: 'Collection listing denied' };
    const firstBatch = database === 'catalog'
      ? [{ name: 'orders', type: 'collection' }, { name: 'products', type: 'collection' }]
      : database === 'malformed' ? [{ type: 'collection' }] : [];
    return { ok: 1, cursor: { id: Long.ZERO, ns: `${database}.$cmd.listCollections`, firstBatch } };
  }
  return { ok: 0, code: 59, errmsg: 'Unexpected mock command' };
}

async function startMcp(t, options = {}) {
  const { port, commands } = await startMongoMock(t);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['dist/index.js'],
    env: {
      DATABASE_MCP_CONFIG: '',
      DATABASE_MCP_CONFIG_JSON: JSON.stringify({
        connection: {
          engine: 'mongodb', host: '127.0.0.1', port, user: 'test', password: 'test',
          database: 'catalog',
          options: { authMechanism: 'PLAIN', serverSelectionTimeoutMS: 2000, ...options },
        },
      }),
      MCP_TRANSPORT: 'stdio',
      MCP_AUTH_ENABLED: 'false',
    },
  });
  const client = new Client({ name: 'mongo-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(transport);
  return { client, commands };
}

function listTables(client, args) {
  return client.callTool({ name: 'list_tables', arguments: args });
}

test('MongoDB list_tables returns each collection name once with inherited raw BSON enabled', async t => {
  const { client, commands } = await startMcp(t, { raw: true });
  const databases = await client.callTool({ name: 'list_databases' });
  assert.deepEqual(JSON.parse(databases.content[0].text), { databases: ['catalog'] });

  for (const args of [{ database: 'catalog' }, {}]) {
    const response = await listTables(client, args);
    assert.ok(!response.isError);
    assert.deepEqual(JSON.parse(response.content[0].text), {
      tables: [{ name: 'orders', schema: 'catalog' }, { name: 'products', schema: 'catalog' }],
    });
  }
  assert.deepEqual(
    commands.filter(command => command.listCollections)
      .map(command => [command.$db, command.nameOnly, command.authorizedCollections]),
    [['catalog', true, true], ['catalog', true, true]],
  );
});

test('MongoDB list_tables returns an empty list for an empty database', async t => {
  const { client } = await startMcp(t);
  const response = await listTables(client, { database: 'empty' });
  assert.ok(!response.isError);
  assert.deepEqual(JSON.parse(response.content[0].text), { tables: [] });
});

test('MongoDB list_tables surfaces a listing failure as an MCP error', async t => {
  const { client } = await startMcp(t);
  const response = await listTables(client, { database: 'denied' });
  assert.equal(response.isError, true);
  assert.deepEqual(JSON.parse(response.content[0].text), { error: 'Collection listing denied' });
});

test('MongoDB list_tables surfaces missing collection names as an MCP error', async t => {
  const { client } = await startMcp(t);
  const response = await listTables(client, { database: 'malformed' });
  assert.equal(response.isError, true);
  assert.deepEqual(JSON.parse(response.content[0].text), {
    error: 'MongoDB listCollections returned an entry without a valid collection name.',
  });
});

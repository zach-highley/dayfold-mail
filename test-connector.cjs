'use strict';
// TEST only. A fake child process and in-memory pipes. No credentials or provider traffic.
const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {PassThrough} = require('node:stream');
const {setImmediate: tick} = require('node:timers/promises');
const {bridge} = require('./connector.cjs');

const account = {id: 'a'.repeat(32), address: 'tester@example.test', provider: 'Google'};
const second = {id: 'b'.repeat(32), address: 'another@example.test', provider: 'IMAP'};
const item = {id: 'c'.repeat(32), account: account.id, subject: 'TEST private'};
const snapshot = {accounts: [account, second], items: [item], senders: [account.id]};
const message = {from: account.address, to: [second.address], cc: [], bcc: [], subject: 'TEST', text: 'TEST'};

function fixture(t, options = {}) {
  const writes = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), killed: false,
    signalCode: null, exitCode: null, kill() {this.killed = true}
  });
  child.stdin.on('data', line => writes.push(JSON.parse(line.toString())));
  const connector = bridge(child, options);
  t.after(() => connector.close());
  function respond(value) {
    const body = Buffer.from(JSON.stringify({ok: true, value}) + '\n');
    child.stdout.write(body.subarray(0, 8));
    child.stdout.write(body.subarray(8));
  }
  async function start() {
    const ready = connector.sync();
    await tick();
    respond(snapshot);
    return ready;
  }
  return {connector, writes, respond, start, child};
}

test('TEST serialized sync, read and attachment requests', async t => {
  const {connector, writes, respond} = fixture(t);
  const initial = connector.sync();
  const read = connector.read(account, item);
  const file = connector.read(account, item, '1');
  await tick();
  assert.deepEqual(writes, [{action: 'sync'}]);
  respond(snapshot);
  assert.deepEqual(await initial, snapshot);
  await tick();
  assert.deepEqual(writes[1], {action: 'read', account: {id: account.id, address: account.address},
    item: {id: item.id}, part: ''});
  respond({text: 'TEST\nsecond line 🌊'});
  assert.equal((await read).text, 'TEST\nsecond line 🌊');
  await tick();
  assert.equal(writes[2].part, '1');
  respond({name: 'TEST.txt', base64: 'YWJj'});
  assert.equal((await file).base64, 'YWJj');
});

test('TEST disabled sender and mismatched account fail without reaching the worker', async t => {
  const {connector, writes, start} = fixture(t);
  const current = await start();
  current.senders.push(second.id);
  await assert.rejects(connector.send({...message, from: second.address}));
  await assert.rejects(connector.read(second, item));
  await assert.rejects(connector.read(account, item, '../'));
  assert.equal(writes.length, 1);
});

test('TEST exact approved payload and positive receipt', async t => {
  const {connector, writes, start, respond} = fixture(t);
  await start();
  const input = structuredClone(message);
  const action = connector.send(input);
  input.to[0] = 'changed@example.test';
  await tick();
  assert.deepEqual(writes[1], {action: 'send', confirmed: true,
    account: {id: account.id, address: account.address}, message});
  respond(true);
  assert.equal(await action, true);
});

test('TEST provider error stays private and an uncertain send is never repeated', async t => {
  const {connector, writes, start, child} = fixture(t);
  await start();
  const sent = connector.send(message);
  await tick();
  child.stdout.write('{"ok":false,"error":"TEST-private"}\n');
  await assert.rejects(sent, {message: 'Mail connection unavailable'});
  await start();
  assert.equal(writes.filter(row => row.action === 'send').length, 1);
});

test('TEST interrupted sync invalidates sender capabilities', async t => {
  const {connector, writes, start, child} = fixture(t);
  await start();
  const next = connector.sync();
  await tick();
  child.stdout.write('{"ok":false}\n');
  await assert.rejects(next);
  await assert.rejects(connector.send(message));
  assert.equal(writes.length, 2);
});

test('TEST malformed and oversized output closes the worker and rejects the queue', async t => {
  for (const body of ['TEST-invalid\n', 'x'.repeat(100), '{}\n{}\n']) {
    const {connector, child, writes} = fixture(t, {limit: 32});
    const requests = [connector.sync(), connector.sync()];
    await tick();
    child.stdout.write(body);
    await Promise.all(requests.map(p => assert.rejects(p, {message: 'Mail connection unavailable'})));
    assert.equal(writes.length, 1);
    assert.equal(child.killed, true);
  }
});

test('TEST EOF, process errors, deadline and explicit close clean up both pipes', async t => {
  for (const event of ['end', 'error', 'timeout', 'close']) {
    const {connector, child} = fixture(t, {timeout: event === 'timeout' ? 20 : 1000});
    const request = connector.sync();
    const rejected = assert.rejects(request, {message: 'Mail connection unavailable'});
    await tick();
    if (event === 'end') child.stdout.end();
    if (event === 'error') child.emit('error', Error('TEST-private'));
    if (event === 'close') connector.close();
    await rejected;
    connector.close();
    assert.ok(child.stdin.destroyed && child.stdout.destroyed && child.killed);
    await assert.rejects(connector.sync());
  }
});

test('TEST actual JSON pipes to Python with two synthetic providers', async t => {
  const {spawn} = require('node:child_process');
  const script = `
import sys
sys.path.insert(0, '.')
from connect import Account, Bridge, serve
from test_connect import provider, ADDRESS, OTHER
serve(Bridge([Account('Google', ADDRESS, provider(ADDRESS), True),
              Account('IMAP', OTHER, provider(OTHER), False)]), sys.stdin, sys.stdout)
`;
  const child = spawn('python3', ['-I', '-B', '-c', script], {
    cwd: __dirname, env: {PATH: process.env.PATH}, stdio: ['pipe', 'pipe', 'ignore']
  });
  const connector = bridge(child, {timeout: 5000});
  t.after(() => connector.close());
  const data = await connector.sync();
  assert.equal(data.items.length, 4);
  assert.deepEqual(data.senders, [data.accounts[0].id]);
  assert.equal((await connector.read(data.accounts[0], data.items[0])).text, 'TEST body');
  const attachment = await connector.read(data.accounts[0], data.items[0], '1');
  assert.equal(attachment.base64, 'YWJj');
  await assert.rejects(connector.send({...message, from: second.address}));
  assert.equal(await connector.send(message), true);
});

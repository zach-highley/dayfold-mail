'use strict';
// TEST only. A fake child process and in-memory pipes. No credentials or provider traffic.
const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {PassThrough} = require('node:stream');
const {setImmediate: tick} = require('node:timers/promises');
const {bridge, managed} = require('./connector.cjs');

const account = {id: 'a'.repeat(32), address: 'tester@example.test', provider: 'Google'};
const second = {id: 'b'.repeat(32), address: 'another@example.test', provider: 'IMAP'};
const item = {id: 'c'.repeat(32), account: account.id, subject: 'TEST private'};
const snapshot = {accounts: [account, second], items: [item], senders: [account.id]};
const message = {from: account.address, to: [second.address], cc: [], bcc: [], subject: 'TEST', text: 'TEST'};

function fakeChild() {
  const writes = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), killed: false,
    signalCode: null, exitCode: null, kill() {this.killed = true}
  });
  child.stdin.on('data', line => writes.push(JSON.parse(line.toString())));
  function respond(value) {
    const body = Buffer.from(JSON.stringify({ok: true, value}) + '\n');
    child.stdout.write(body.subarray(0, 8));
    child.stdout.write(body.subarray(8));
  }
  return {child, writes, respond};
}

function fixture(t, options = {}) {
  const {child, writes, respond} = fakeChild();
  const connector = bridge(child, options);
  t.after(() => connector.close());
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
  await assert.rejects(connector.send(message, second.id));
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

test('TEST file and reply submission freezes the reviewed envelope, rejects stale and unreviewed fields', async t => {
  const {connector, writes, start, child, respond} = fixture(t);
  await start();
  const file = {name:'TEST.bin', type:'application/octet-stream', base64:'AAE='};
  const prepared = {...message, attachments:[file], replyId:item.id};
  for (const edit of [{replyId:'<TEST@example.test>'}, {replyId:'d'.repeat(32)}, {threadId:'TEST'},
    {headers:{}}, {attachments:[{id:'stale'}]}, {attachments:[{...file, digest:'TEST'}]},
    {attachments:Array(6).fill(file)}, {attachments:null}]) {
    await assert.rejects(connector.send({...prepared, ...edit}, account.id));
  }
  assert.equal(writes.length, 1);
  const copy = structuredClone(prepared);
  const submitted = connector.send(copy, account.id);
  copy.attachments[0].base64 = 'AgM=';
  await tick();
  assert.deepEqual(writes.at(-1).message, prepared);
  child.stdout.write('{"ok":false,"error":"TEST-private"}\n');
  await assert.rejects(submitted, {message:'Mail connection unavailable'});
  const refresh = connector.sync();
  await tick();
  respond({...snapshot, items:[{...item, account:second.id}]});
  await refresh;
  await assert.rejects(connector.send(prepared, account.id));
  assert.equal(writes.filter(w => w.action === 'send').length, 1);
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
  const parent = data.items[0], accountId = data.accounts[0].id;
  const draft = {...message, subject:'Re: ' + parent.subject, replyId:parent.id};
  const file = {name:'TEST.txt', type:'text/plain', base64:'VEVTVA=='};
  await assert.rejects(connector.send({...draft, attachments:[{...file, base64:'!'}]}, accountId));
  await assert.rejects(connector.send({...draft, subject:'TEST wrong'}, accountId));
  assert.equal(await connector.send({...draft, attachments:[file]}, accountId), true);
  const maximum = {...file, base64:Buffer.alloc(8 * 1024 * 1024, 84).toString('base64')};
  await assert.rejects(connector.send({...message, attachments:[maximum, {...file, name:'extra'}]}, accountId));
  assert.equal(await connector.send({...message, attachments:[maximum]}, accountId), true);
});

test('TEST managed setup, pinned callback and disconnect through isolated JSON pipes', async t => {
  const {spawn} = require('node:child_process');
  const fs = require('node:fs');
  const path = require('node:path');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'TEST-connections-')));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const origin = 'https://mail.example.test';
  const redirectUri = origin + '/oauth/google/callback';
  const script = `
import sys
sys.path.insert(0, '.')
from unittest.mock import patch
from providers.test_connections import Memory, provider
import connect
sys.argv = ['TEST', '--managed']
with patch.object(connect.google_auth, '_post', return_value=dict(
    access_token='TEST-ACCESS', refresh_token='TEST-REFRESH', token_type='Bearer',
    expires_in=3600, scope=connect.google_auth.READ)), \\
    patch('providers.vault.Vault._backend', return_value=Memory()), \\
    patch.object(connect.gmail, 'Gmail', side_effect=lambda _, address: provider(address)), \\
    patch.object(connect.standard_mail, 'StandardMail', side_effect=lambda **kwargs: provider(kwargs['address'])):
    sys.exit(connect.main())
`;
  const child = spawn('python3', ['-I', '-B', '-c', script], {
    cwd: __dirname, env: {PATH: process.env.PATH}, stdio: ['pipe', 'pipe', 'ignore']
  });
  const apple = {...second, address: 'dayfold-test-only@icloud.com', provider: 'iCloud'};
  const link = bridge(child, {timeout: 5000, settings: {root, origin, allowed: [account, apple]}});
  t.after(() => link.close());
  assert.equal((await link.connections()).googleStatus, 'missing');
  fs.writeFileSync(path.join(root, 'google-client.json'), JSON.stringify({web: {
    client_id:'TEST.apps.googleusercontent.com', client_secret:'TEST-only', redirect_uris:[redirectUri]
  }}), {mode:0o600});
  assert.equal((await link.connections()).googleReady, true);
  const login = await link.google({address:account.address}, 'TEST-peer');
  const callback = new URL(redirectUri);
  callback.searchParams.set('state', new URL(login.url).searchParams.get('state'));
  callback.searchParams.set('code', 'TEST-CODE');
  await assert.rejects(link.callback(callback.href, 'other-peer'));
  assert.deepEqual(await link.callback(callback.href, 'TEST-peer'), {id:account.id});
  const single = await link.sync();
  assert.deepEqual(single.accounts, [account]);
  await link.icloud({address:apple.address, password:'test-test-test-test', allowSend:true});
  const both = await link.sync();
  assert.deepEqual(both.senders, [apple.id]);
  assert.deepEqual(both.accounts, [account, apple]);
  assert.doesNotMatch(JSON.stringify(await link.connections()), /TEST-REFRESH|TEST-ACCESS|test-test-test-test/);
  assert.equal(await link.disconnect({id:apple.id}), true);
  await assert.rejects(link.send({...message, from:apple.address}));
  assert.deepEqual((await link.sync()).accounts, [account]);
});

test('TEST managed response projection and local-only IMAP', async t => {
  const origin = 'http://127.0.0.1:8811';
  const {connector, writes, respond} = fixture(t, {settings:{root:'/TEST', origin}});
  assert.equal(writes[0].action, 'configure');
  const status = connector.connections();
  await tick();
  respond({accounts:[{...account, status:'connected', refresh:'TEST-private'}], clientType:'desktop',
    googleStatus:'missing', redirectUri:origin+'/oauth/google/callback', imapReady:true, extra:'TEST-private'});
  const view = await status;
  assert.equal(view.imapReady, true);
  assert.doesNotMatch(JSON.stringify(view), /TEST-private/);
  const options = {address:account.address, imapHost:'mail.example.test', password:'TEST-private'};
  const added = connector.imap(options);
  await tick();
  assert.deepEqual(writes[2], {action:'imap', ...options, allowSend:false});
  respond({id:account.id, unexpected:'TEST-private'});
  assert.deepEqual(await added, {id:account.id});
  for (const settings of [{origin, allowed:[account]}, {origin:'https://mail.example.test'}]) {
    const remote = fixture(t, {settings});
    await assert.rejects(remote.connector.imap(options));
    assert.equal(remote.writes.length, 1);
  }
});

test('TEST malformed authorization links never reach clients', async t => {
  const origin = 'https://mail.example.test';
  const {connector, respond} = fixture(t, {settings:{origin}});
  const login = connector.google({address:account.address}, 'TEST-peer');
  await tick();
  respond({url:'https://accounts.google.com/o/oauth2/v2/auth?client_secret=TEST-private'});
  await assert.rejects(login, {message:'Mail connection unavailable'});
});

test('TEST managed child loss rejects existing queue, no send replay after new sync', async t => {
  const children = [];
  const link = managed(() => {
    const next = fakeChild();
    children.push(next);
    return next.child;
  }, {origin:'https://mail.example.test'});
  t.after(() => link.close());
  const first = link.sync();
  await tick();
  children[0].respond(snapshot);
  await first;
  const send = assert.rejects(link.send(message));
  const queued = assert.rejects(link.connections());
  await tick();
  assert.equal(children[0].writes.at(-1).action, 'send');
  children[0].child.stdout.end();
  await Promise.all([send, queued]);
  await assert.rejects(link.send(message));
  assert.equal(children.length, 1);
  const fresh = link.sync();
  await tick();
  assert.deepEqual(children[1].writes.map(w => w.action), ['configure','sync']);
  children[1].respond(snapshot);
  await fresh;
  link.close();
  await assert.rejects(link.connections());
  assert.equal(children.length, 2);
});

test('TEST managed quota wait releases pipe for cancellation and closes promptly', async t => {
  const {connector, writes, respond} = fixture(t, {settings:{origin:'https://mail.example.test'}});
  const scan = assert.rejects(connector.sync());
  await tick();
  respond({pending:true, scanned:123, waitMs:50_000});
  await tick();
  assert.deepEqual(connector.progress(), {scanned:123, waiting:true});
  const cancelled = connector.cancel('TEST-peer');
  await tick();
  assert.deepEqual(writes.at(-1), {action:'cancel', peer:'TEST-peer'});
  respond(true);
  assert.equal(await cancelled, true);
  connector.close();
  await scan;
});

test('TEST managed sync only publishes a complete snapshot after slices', async t => {
  const {connector, writes, child, respond} = fixture(t, {settings:{origin:'https://mail.example.test'}});
  child.stdin.on('data', () => {
    if (writes.length === 2) respond({pending:true, scanned:100, waitMs:0});
    else respond(snapshot);
  });
  assert.deepEqual(await connector.sync(), snapshot);
  assert.deepEqual(writes.map(row => row.action), ['configure','sync','sync']);
  assert.equal(connector.progress(), null);
});

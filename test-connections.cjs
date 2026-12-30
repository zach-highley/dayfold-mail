'use strict';
// TEST only. No listener, credential vault, network, provider SDK or real account.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {Readable} = require('node:stream');
const {setImmediate: settle} = require('node:timers/promises');
const {handler} = require('./http.cjs');
const {management, workspace} = require('./connections.cjs');

const remote = 'https://mail.example.test', local = 'http://127.0.0.1:8811';
const owner = '192.0.2.10', other = '192.0.2.11';
const google = {id:'a'.repeat(32), provider:'Google', address:'test@example.test'};
const apple = {id:'b'.repeat(32), provider:'iCloud', address:'dayfold-test-only@icloud.com'};
const imap = {id:'c'.repeat(32), provider:'IMAP', address:'imap@example.test'};
const login = {address:google.address, allowSend:false};
const secret = 'TEST-private';
const cloudInput = {address:apple.address, password:secret, allowSend:false};
const imapInput = {address:imap.address, allowSend:true, password:secret, imapHost:'imap.example.test',
  smtpHost:'smtp.example.test', smtpPort:587};
const client = {client_id:'TEST.apps.googleusercontent.com', client_secret:secret};
const callback = '/oauth/google/callback';
const navigation = {'sec-fetch-site':'cross-site', 'sec-fetch-mode':'navigate'};

function fixture(t, {origin = remote, restricted = false} = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'TEST-dayfold-enrollment-')));
  const redirect = origin + callback;
  const settings = {accounts:[], vaultReady:true, googleReady:true, googleStatus:'ready', redirectUri:redirect,
    clientType:origin === remote ? 'web' : 'desktop', imapReady:!restricted && origin === local, token:secret};
  const published = [], changes = [];
  let snapshot;
  const enroll = (account, allowSend) => {
    settings.accounts.push({...account, allowSend, status:'connected', connected:true, password:secret});
    return {id:account.id, refresh:secret};
  };
  function source() {
    const at = Math.floor(Date.now()/1000);
    return {at, indexTime:at, items:[], accounts:settings.accounts, token:secret,
      senders:settings.accounts.filter(a => a.allowSend).map(a => a.id)};
  }
  const link = {
    connections:t.mock.fn(async () => settings),
    sync:t.mock.fn(async () => source()),
    google:t.mock.fn(async () => {
      const query = new URLSearchParams({redirect_uri:redirect, state:'TEST-state'});
      return {url:'https://accounts.google.com/o/oauth2/v2/auth?' + query};
    }),
    cancel:t.mock.fn(async () => true),
    callback:t.mock.fn(async () => enroll(google, false)),
    icloud:t.mock.fn(async input => enroll(apple, input.allowSend)),
    imap:t.mock.fn(async input => enroll(imap, input.allowSend)),
    disconnect:t.mock.fn(async ({id}) => {
      settings.accounts = settings.accounts.filter(a => a.id !== id);
      return true;
    })
  };
  const mail = {beginChange:t.mock.fn(() => true), endChange:t.mock.fn(), invalidate:t.mock.fn()};
  const failure = t.mock.fn();
  const manager = management({root, origin, restricted, link, mail,
    canInstall:peer => peer === 'TEST-owner', onFailure:failure,
    onChange:(id, removed) => {changes.push([id, removed]); snapshot = null;},
    onSnapshot:value => {published.push(value); snapshot = value;}
  });
  t.after(() => {manager.close(); fs.rmSync(root, {recursive:true, force:true});});
  const serve = handler({origin, management:manager, mail, read:() => snapshot,
    permitted:ip => [owner, other].includes(ip), device:ip => ip === owner ? 'TEST-owner' : 'TEST-other',
    choices:{version:() => 0, list:() => []}});
  async function request(url, payload, ip = owner, headers = {}) {
    const post = payload !== undefined;
    const input = Readable.from(post ? [Buffer.from(JSON.stringify(payload))] : [], {objectMode:false});
    Object.assign(input, {url, method:post ? 'POST' : 'GET', socket:{remoteAddress:ip},
      headers:{host:new URL(origin).host, 'x-inbox':'1',
        ...(post ? {origin, 'content-type':'application/json'} : {}), ...headers}});
    const result = {headers:{}};
    await serve(input, {
      setHeader(key, value) {result.headers[key] = value;},
      writeHead(status) {result.status = status;},
      end(text) {result.value = text ? JSON.parse(text) : null;}
    });
    assert.match(result.headers['Cache-Control'], /no-store/);
    assert.equal(result.headers['Referrer-Policy'], 'no-referrer');
    assert.doesNotMatch(JSON.stringify(result), /TEST-private|TEST-code/);
    return result;
  }
  const call = (action, ...args) => request('/api/' + action, ...args);
  const status = async peer => (await call('connections', {}, peer)).value;
  const visit = async (query, peer) => {
    const res = await request(callback + '?' + query, undefined, peer, navigation);
    assert.equal(res.status, 303);
    assert.equal(res.value, null);
    return res.headers.Location;
  };
  return {root, redirect, call, request, status, visit, settings, manager, mail, link, changes, published, failure, source};
}

test('TEST onboarding before first sync and an owner-only, create-once Google import', async t => {
  const {root, call, status, redirect} = fixture(t);
  assert.equal((await call('status')).status, 428);
  assert.equal((await call('inbox')).status, 428);
  assert.equal((await status()).canInstall, true);
  assert.equal((await status(other)).canInstall, false);
  const web = {...client, redirect_uris:[redirect], project_id:'unused'};
  const upload = config => ({client:config});
  assert.equal((await call('googleClient', upload({web}), other)).status, 403);
  for (const config of [{installed:client}, {web, installed:client}, {web:{...web, redirect_uris:[remote]}}]) {
    assert.equal((await call('googleClient', upload(config))).status, 400);
  }
  assert.deepEqual(fs.readdirSync(root), []);
  assert.equal((await call('googleClient', upload({web}))).status, 200);
  const file = join(root, 'google-client.json');
  assert.equal(fs.statSync(root).mode & 0o777, 0o700);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal((await call('googleClient', upload({web:{...web, client_secret:'replaced'}}))).status, 409);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {web:{...client, redirect_uris:[redirect]}});
  assert.deepEqual(fs.readdirSync(root), ['google-client.json']);
  fs.chmodSync(root, 0o755);
  assert.throws(() => workspace(root));
});

const query = 'state=TEST-state&code=TEST-code';
test('TEST only a cross-site navigation with the exact pending device and single state can finish login', async t => {
  const {call, request, status, visit, manager, link, changes, published} = fixture(t);
  const started = await call('connectGoogle', login);
  assert.equal(started.status, 200);
  assert.equal(new URL(started.value.url).searchParams.get('state'), 'TEST-state');
  assert.equal((await status()).googlePending, true);
  assert.equal((await status(other)).canCancel, false);
  assert.equal(await manager.refresh(), false);
  for (const action of ['syncAccounts', 'connectGoogle', 'connectICloud', 'disconnect']) {
    assert.equal((await call(action, login)).status, 409);
  }
  assert.equal((await request(callback + '?' + query, {}, owner, navigation)).status, 403);
  assert.equal((await call('callback', {url:query})).status, 404);
  assert.equal((await request(callback + '?' + query, undefined, owner, {'sec-fetch-mode':'cors'})).status, 403);
  for (const invalid of ['code=TEST-code', query + '&state=TEST-state', 'state=bad']) {
    assert.equal(await visit(invalid), '/#connections-failed');
  }
  assert.equal(await visit(query, other), '/#connections-failed');
  assert.equal(link.callback.mock.callCount(), 0);
  assert.deepEqual(published, []);
  assert.equal(await visit(query), '/#connections');
  await settle();
  assert.deepEqual(link.callback.mock.calls[0].arguments, [remote + callback + '?' + query, 'TEST-owner']);
  assert.equal(await visit(query), '/#connections-failed');
  assert.equal(link.callback.mock.callCount(), 1);
  assert.equal(link.sync.mock.callCount(), 1);
  assert.deepEqual(changes, [[google.id, false]]);
  assert.deepEqual((await call('inbox')).value.accounts, [google]);
  assert.equal((await status()).googlePending, false);
});

test('TEST cancel belongs to the initiating device and timeout releases the refresh hold', async t => {
  const {call, status, visit, link, manager} = fixture(t);
  const start = Date.now();
  const now = t.mock.method(Date, 'now', () => start);
  await call('connectGoogle', login);
  assert.equal((await call('cancelGoogle', {}, other)).status, 403);
  assert.equal((await status()).canCancel, true);
  assert.equal((await call('cancelGoogle', {})).status, 200);
  assert.deepEqual(link.cancel.mock.calls[0].arguments, ['TEST-owner']);
  assert.equal(await visit(query), '/#connections-failed');
  await call('connectGoogle', login);
  now.mock.mockImplementation(() => start + 300_001);
  assert.equal(await visit(query), '/#connections-failed');
  assert.equal(link.callback.mock.callCount(), 0);
  assert.equal((await status()).googlePending, false);
  assert.equal(await manager.refresh(), true);
});

test('TEST provider failure and locked vault preserve the last published snapshot', async t => {
  const {call, manager, settings, published, status, failure, link, mail} = fixture(t);
  await call('connectICloud', cloudInput);
  await settle();
  assert.equal(published.length, 1);
  assert.deepEqual(published[0].accounts, [apple]);
  settings.vaultReady = false;
  assert.equal(await manager.refresh(), false);
  assert.equal((await status()).vaultReady, false);
  assert.equal(link.sync.mock.callCount(), 1);
  settings.vaultReady = true;
  link.sync.mock.mockImplementationOnce(async () => {throw Error(secret);});
  assert.equal(await manager.refresh(), false);
  assert.equal((await status()).syncStatus, 'failed');
  assert.equal(published.length, 1);
  assert.equal(failure.mock.callCount(), 2);
  assert.equal(mail.invalidate.mock.callCount(), 2);
  assert.equal(await manager.refresh(), true);
  assert.equal((await status()).syncStatus, 'idle');
  assert.equal(published.length, 2);
});

test('TEST local IMAP, iCloud, sender permissions and disconnect through the management handler', async t => {
  const {call, status, changes, link, mail} = fixture(t, {origin:local});
  assert.equal((await call('googleClient', {client:{installed:client}})).status, 200);
  assert.equal((await call('connectICloud', {...cloudInput, imapHost:'other.example.test'})).status, 400);
  assert.equal((await call('connectICloud', cloudInput)).status, 200);
  await settle();
  assert.equal((await call('connectIMAP', imapInput)).status, 200);
  await settle();
  assert.deepEqual(link.imap.mock.calls[0].arguments, [imapInput]);
  assert.equal((await status()).accounts.length, 2);
  assert.deepEqual((await call('inbox')).value.senders, [imap.id]);
  mail.beginChange.mock.mockImplementationOnce(() => false);
  assert.equal((await call('disconnect', {id:imap.id})).status, 409);
  assert.equal(link.disconnect.mock.callCount(), 0);
  for (const id of [imap.id, apple.id]) {
    assert.equal((await call('disconnect', {id})).status, 200);
    await settle();
  }
  assert.deepEqual(changes, [[apple.id,false], [imap.id,false], [imap.id,true], [apple.id,true]]);
  assert.equal((await call('inbox')).status, 428);
  assert.equal((await call('status')).status, 428);
  assert.equal(mail.beginChange.mock.callCount(), mail.endChange.mock.callCount() + 1);
});

test('TEST remote and pinned setups reject custom mail hosts, unauthorized requests never reach a provider', async t => {
  for (const options of [{origin:remote}, {origin:local, restricted:true}]) {
    const {call, link} = fixture(t, options);
    assert.equal((await call('connectIMAP', imapInput)).status, 400);
    assert.equal(link.imap.mock.callCount(), 0);
    for (const headers of [{origin:'https://other.example.test'}, {'sec-fetch-site':'cross-site'}, {'x-inbox':''}]) {
      assert.equal((await call('connectICloud', cloudInput, owner, headers)).status, 403);
    }
    assert.equal(link.icloud.mock.callCount(), 0);
    link.icloud.mock.mockImplementationOnce(async () => {throw Error(secret);});
    assert.equal((await call('connectICloud', cloudInput)).status, 422);
  }
});

test('TEST progress remains available during a scan and concurrent mutations wait', async t => {
  const {call, settings, source, manager, link, status, published} = fixture(t);
  settings.accounts.push({...google, connected:false, status:'saved', allowSend:false});
  const result = Promise.withResolvers();
  link.sync.mock.mockImplementationOnce(() => result.promise);
  link.progress = () => ({scanned:180, waiting:true});
  const pending = manager.refresh();
  await settle();
  const view = await status();
  assert.equal(view.busy, true);
  assert.equal(view.syncStatus, 'syncing');
  assert.deepEqual(view.progress, {scanned:180, waiting:true});
  assert.equal(link.connections.mock.callCount(), 1);
  assert.equal((await call('connectGoogle', login)).status, 409);
  assert.equal(await manager.refresh(), false);
  settings.accounts = [{...settings.accounts[0], connected:true, status:'connected'}];
  result.resolve(source());
  assert.equal(await pending, true);
  assert.deepEqual(published[0].accounts, [google]);
});

test('TEST inconsistent sender access or a failed reconnect prevents publication', async t => {
  const {settings, manager, link, source, published} = fixture(t);
  settings.accounts = [{...apple, connected:true, status:'connected', allowSend:false}];
  for (const patch of [{senders:[apple.id]}, {accounts:[google]}, {accounts:[]}]) {
    link.sync.mock.mockImplementationOnce(async () => ({...source(), ...patch}));
    assert.equal(await manager.refresh(), false);
  }
  link.sync.mock.mockImplementationOnce(async () => {
    const snapshot = source();
    settings.accounts = [{...settings.accounts[0], connected:false, status:'reconnect'}];
    return snapshot;
  });
  assert.equal(await manager.refresh(), false);
  assert.deepEqual(published, []);
});

test('TEST send lock preserves pending login, provider refusal consumes it without exposing errors', async t => {
  const {call, status, visit, mail, link, changes} = fixture(t);
  await call('connectGoogle', login);
  mail.beginChange.mock.mockImplementationOnce(() => false);
  assert.equal(await visit(query), '/#connections-failed');
  assert.equal(link.callback.mock.callCount(), 0);
  assert.equal((await status()).googlePending, true);
  link.callback.mock.mockImplementationOnce(async () => {throw Error(secret);});
  assert.equal(await visit(query), '/#connections-failed');
  assert.equal((await status()).googlePending, false);
  assert.equal(await visit(query), '/#connections-failed');
  assert.equal(link.callback.mock.callCount(), 1);
  assert.equal(mail.endChange.mock.callCount(), 1);
  assert.deepEqual(changes, []);
});

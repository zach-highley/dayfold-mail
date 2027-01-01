'use strict';
// TEST. Exercise the shipped scripts with an isolated synthetic clock, empty
// browser environment and an in-memory stand-in for WKScriptMessageHandlerWithReply.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const script = name => new vm.Script(readFileSync(join(__dirname, 'public', name), 'utf8'), {filename: name});
const search = script('search.js'), device = script('ondevice.js'), client = script('client.js');
const start = 1800000000;
const row = (n = 1, changes = {}) => ({
  id: n.toString(16).padStart(32, '0'), category: 'other', categorySource: 'rules', categoryRev: n,
  time: start - n, subject: 'TEST subject ' + n, name: 'TEST ' + n, snippet: 'TEST preview',
  sender: 'sender@example.test', account: 'TEST account', header: 'TEST header',
  text: 'TEST full body', to: ['recipient@example.test'], attachments: [{name: 'TEST attachment'}], ...changes
});
const pause = () => {
  const began = Promise.withResolvers(), finish = Promise.withResolvers();
  return {...finish, started: began.promise, handle() { began.resolve(); return finish.promise; }};
};

function fixture(rows = [row()]) {
  const native = [], server = [], handlers = {};
  const flags = {available: true, enabled: true, reason: ''};
  let ms = start * 1000, theme = 'auto';
  const now = () => Math.floor(ms / 1000);
  const tick = seconds => { ms += seconds * 1000; };
  const snapshot = () => ({at: now(), indexTime: now(), accounts: [{id: 'TEST account', address: 'test@example.test'}],
    capabilities: {drafts: true, read: false}});
  async function postMessage(value) {
    const message = structuredClone(value);
    native.push(message);
    const {action} = message;
    if (handlers[action]) return handlers[action](message);
    switch (action) {
      case 'appearance': return {value: theme = message.value ?? theme};
      case 'serverSettings': return {};
      case 'enable': flags.enabled = true; return {...flags};
      case 'disable': flags.enabled = false; return {...flags};
      case 'status': return {...flags};
      case 'classify': return {category: 'warm', ignored: 'TEST native metadata'};
      case 'brief':
      case 'suggest': return {text: 'TEST result', ignored: 'TEST native metadata'};
      default: throw Error('Unexpected native action');
    }
  }
  const ctx = vm.createContext({
    Date: class extends Date { static now() { return ms; } }, now, document: {hidden: false},
    webkit: {messageHandlers: {dayfoldAI: {postMessage}}},
    data: snapshot(), all: rows,
    async api(action, payload) {
      server.push({action, payload: structuredClone(payload)});
      if (action !== 'prediction') throw Error('Unexpected server action');
      return {};
    },
    fetch() { server.push({action: 'fetch'}); throw Error('Network disabled'); }
  });
  search.runInContext(ctx);
  device.runInContext(ctx);
  return {ctx, ai: ctx.dayfoldAI, flags, native, server, handlers, tick, refresh() { ctx.data = snapshot(); }};
}
const actions = f => f.native.map(m => m.action);
const fields = (r, brief = false) => ({
  name: r.name.slice(0, 60), subject: r.subject.slice(0, brief ? 100 : 180),
  preview: r.snippet.slice(0, brief ? 180 : 540)
});

test('TEST plain browser or absent reply bridge installs no on-device provider', () => {
  for (const webkit of [undefined, {}, {messageHandlers: {dayfoldAI: {}}}]) {
    const ctx = vm.createContext({webkit});
    device.runInContext(ctx);
    assert.equal(ctx.dayfoldAI, undefined);
    assert.equal(ctx.dayfoldAppearance, undefined);
  }
});

test('TEST appearance, server settings and explicit opt-in match native action names', async () => {
  const f = fixture(), a = f.ctx.dayfoldAppearance;
  assert.deepEqual(f.native, []);
  assert.equal(await a.get(), 'auto');
  await a.set('nightshift');
  assert.equal(await a.get(), 'nightshift');
  await a.openServerSettings();
  assert.equal((await f.ai.enable(false)).enabled, false);
  assert.equal((await f.ai.status()).enabled, false);
  assert.equal((await f.ai.enable(true)).enabled, true);
  assert.deepEqual(f.native, [
    {action: 'appearance'}, {action: 'appearance', value: 'nightshift'}, {action: 'appearance'},
    {action: 'serverSettings'}, {action: 'disable'}, {action: 'status'}, {action: 'enable'}
  ]);
  assert.deepEqual(f.server, []);
});

test('TEST background, disabled, unavailable, missing or stale snapshots do no model work', async () => {
  for (const change of [
    f => { f.ctx.document.hidden = true; }, f => { f.flags.enabled = false; },
    f => { f.flags.available = false; }, f => { f.ctx.data = null; },
    f => { f.ctx.data.at -= 361; }, f => { f.ctx.data.indexTime -= 3601; },
    f => { f.ctx.data.at += 61; }, f => { f.ctx.data.indexTime += 61; }
  ]) {
    const f = fixture();
    change(f);
    await f.ai.onSync();
    assert(f.native.every(m => m.action === 'status'));
    assert.deepEqual(f.server, []);
  }
});

test('TEST manual choices, already sorted messages, old and empty previews are skipped', async () => {
  const excluded = [{categorySource: 'manual'}, {categorySource: 'ai'}, {category: 'support'},
    {old: true}, {done: true}, {later: start + 100}, {subject: '', snippet: ''},
    {time: start - 30 * 86400}, {time: start + 61}];
  const f = fixture(excluded.map((change, i) => row(i + 1, change)));
  await f.ai.onSync();
  assert(f.native.every(m => m.action === 'status'));
  assert.deepEqual(f.server, []);
});

test('TEST newest eight only, serial classification, one-minute throttle, exact category-only writes', async () => {
  const rows = Array.from({length: 15}, (_, i) => row(i + 1));
  rows[0].snippet = 'TEST text asking for an action. ' + 'x'.repeat(900);
  rows[0].subject = 's'.repeat(220);
  rows[0].name = 'n'.repeat(100);
  const f = fixture(rows.slice().reverse()), wait = pause();
  f.handlers.classify = wait.handle;
  const running = f.ai.onSync();
  await wait.started;
  await f.ai.onSync();
  assert.deepEqual(actions(f), ['status', 'classify']);
  delete f.handlers.classify;
  wait.resolve({category: 'warm', extra: 'TEST unused'});
  await running;
  assert.deepEqual(f.native.filter(m => m.action === 'classify'),
    rows.slice(0, 8).map(r => ({action: 'classify', rows: [fields(r)]})));
  assert.deepEqual(f.server, rows.slice(0, 8).map(r => ({
    action: 'prediction', payload: {id: r.id, category: 'warm', rev: r.categoryRev}
  })));
  f.tick(59);
  await f.ai.onSync();
  assert.equal(f.server.length, 8);
  f.ctx.all = [rows[8]];
  f.tick(2);
  await f.ai.onSync();
  assert.equal(f.server.length, 9);
});

test('TEST briefs cap useful rows and suggestions project one bounded preview without message metadata', async () => {
  const rows = Array.from({length: 17}, (_, i) => row(i + 1, {
    name: i + 'n'.repeat(150), subject: 's'.repeat(300), snippet: 'p'.repeat(900)
  }));
  const blank = row(55, {subject: '', snippet: ''});
  const f = fixture();
  assert.deepEqual(structuredClone(await f.ai.brief([blank, blank, ...rows])), {text: 'TEST result'});
  assert.deepEqual(structuredClone(await f.ai.suggest(rows[0])), {text: 'TEST result'});
  for (const rows of [[blank], []]) assert.match((await f.ai.brief(rows)).text, /no recent/i);
  await assert.rejects(f.ai.suggest(blank));
  assert.deepEqual(f.native.filter(m => m.action !== 'status'), [
    {action: 'brief', rows: rows.slice(0, 12).map(r => fields(r, true))},
    {action: 'suggest', rows: [fields(rows[0])]}
  ]);
  assert.deepEqual(f.server, []);
});

test('TEST status or classification races never commit results to a replaced inbox', async () => {
  for (const phase of ['status', 'classify']) {
    for (const change of ['replace', 'disable', 'hide']) {
      const f = fixture(), wait = pause();
      f.handlers[phase] = wait.handle;
      const running = f.ai.onSync();
      await wait.started;
      if (change === 'replace') f.refresh();
      if (change === 'disable') await f.ai.enable(false);
      if (change === 'hide') f.ctx.document.hidden = true;
      wait.resolve(phase === 'status' ? {enabled: true, available: true} : {category: 'support'});
      await running;
      if (phase === 'status') assert(!actions(f).includes('classify'));
      assert.deepEqual(f.server, [], phase + ' / ' + change);
    }
  }
});

test('TEST disabling and re-enabling invalidates stale result and interactive requests pause automatic work', async () => {
  for (const action of ['suggest', 'brief']) {
    const f = fixture(), wait = pause();
    f.handlers[action] = wait.handle;
    const request = action === 'suggest' ? f.ai.suggest(row()) : f.ai.brief([row()]);
    await wait.started;
    await f.ai.onSync();
    assert(!actions(f).includes('classify'));
    await f.ai.enable(false);
    await f.ai.enable(true);
    wait.resolve({text: 'TEST stale'});
    await assert.rejects(request);
    assert.deepEqual(f.server, []);
    await f.ai.onSync();
    assert.equal(f.server.length, 1);
  }
});

test('TEST interruption does not postpone otherwise eligible mail for six hours', async () => {
  for (const reason of ['interaction', 'disable']) {
    const f = fixture(), classify = pause(), suggest = pause();
    f.handlers.classify = classify.handle;
    f.handlers.suggest = suggest.handle;
    const sync = f.ai.onSync();
    await classify.started;
    let request;
    if (reason === 'disable') await f.ai.enable(false);
    else {
      request = f.ai.suggest(row());
      await suggest.started;
    }
    classify.reject(Error('TEST interrupted'));
    await sync;
    assert.deepEqual(f.server, []);
    if (reason === 'disable') await f.ai.enable(true);
    else { suggest.resolve({text: 'TEST draft'}); await request; }
    delete f.handlers.classify;
    f.tick(61); f.refresh();
    await f.ai.onSync();
    assert.equal(f.server.length, 1, reason);
  }
});

test('TEST invalid category and refusals persist nothing, rejected content backs off without blocking other rows', async () => {
  for (const category of ['missing', 'constructor', '', ['warm'], null]) {
    const f = fixture();
    f.handlers.classify = () => ({category});
    await f.ai.onSync();
    assert.deepEqual(f.server, []);
  }
  const f = fixture();
  f.handlers.classify = () => { throw Error('TEST refusal'); };
  await f.ai.onSync();
  assert.deepEqual(f.server, []);
  f.ctx.all.push(row(2));
  delete f.handlers.classify;
  f.tick(61); f.refresh();
  await f.ai.onSync();
  assert.deepEqual(f.server.map(m => m.payload.id), [row(2).id]);
  f.ctx.all = [row()];
  f.tick(6 * 3600); f.refresh();
  await f.ai.onSync();
  assert.equal(f.server.at(-1).payload.id, row().id);
});

test('TEST status failure releases the sync lock and failed writes never back off like refused previews', async () => {
  const f = fixture([row(1), row(2)]);
  f.handlers.status = () => { throw Error('TEST unavailable'); };
  await assert.rejects(f.ai.onSync());
  assert.deepEqual(f.server, []);
  delete f.handlers.status;
  const save = f.ctx.api;
  f.ctx.api = async (action, payload) => { await save(action, payload); throw Error('503'); };
  await f.ai.onSync();
  assert.deepEqual(f.server.map(m => m.payload.id), [row(1).id]);
  f.ctx.api = async (action, payload) => {
    await save(action, payload);
    if (payload.id === row(1).id) throw Error('409');
  };
  f.tick(61); f.refresh();
  await f.ai.onSync();
  assert.deepEqual(f.server.map(m => m.payload.id), [row(1).id, row(1).id, row(2).id]);
  assert(f.server.every(m => m.action === 'prediction'));
});

test('TEST real client handles unavailable on-device drafts and briefs without any fallback or compose', async () => {
  const f = fixture(), el = new Map(), notices = [];
  const get = id => {
    if (!el.has(id)) el.set(id, {isConnected: true, replaceChildren() {}, append() {}});
    return el.get(id);
  };
  Object.assign(f.ctx, {
    $: get, mobile: () => false, current: () => f.ctx.all[0], match: () => true, due: () => false, focus: () => false,
    modal: () => get('dialog'), canAssist: () => true, notice: value => notices.push(value),
    compose: () => notices.push('unexpected composition'), load() {}, refreshAssistance() {}
  });
  f.ctx.document.querySelector = get;
  f.ctx.document.addEventListener = () => {};
  f.ctx.window = {addEventListener() {}};
  f.ctx.document.body = {classList:{contains:()=>false}};
  f.handlers.suggest = () => { throw Error('TEST unavailable'); };
  f.handlers.brief = () => ({text: '  '});
  script('inbox-policy.js').runInContext(f.ctx);
  script('reading.js').runInContext(f.ctx);
  client.runInContext(f.ctx);
  f.ctx.wireMessage(f.ctx.all[0]);
  await get('suggest').onclick({currentTarget: get('suggest')});
  get('today').onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(actions(f).filter(a => a !== 'status'), ['suggest', 'brief']);
  assert.deepEqual(f.server, []);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /unavailable/i);
  assert.match(get('digest').textContent, /unavailable/i);
  assert.equal(get('suggest').disabled, false);
});

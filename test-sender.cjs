'use strict';
// TEST. Frozen fictional snapshots, no services or account access.
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const sender = require('./public/sender.js');
const fixture = (id, name) => Object.freeze({id, address:name + '@example.test', provider:'TEST'});
const read = fixture('a'.repeat(32), 'read');
const work = fixture('b'.repeat(32), 'work');
const home = fixture('c'.repeat(32), 'home');
const data = Object.freeze({
  accounts: Object.freeze([read, work, home]),
  senders: Object.freeze([home.id, work.id]),
  richSenders: Object.freeze([home.id]),
  capabilities: Object.freeze({drafts:true, send:true})
});
const selected = (account, others = {}) => ({...data, ...others, senderPreference:{account, revision:1}});

test('TEST automatic selects the first eligible mailbox in account order, regardless of file support', () => {
  assert.deepEqual(sender.options(data), [work, home]);
  for (const view of ['inbox', 'asks', 'cat-finance', 'star', '', undefined]) {
    assert.equal(sender.address(data, view), work.address);
    assert.equal(sender.address(selected(''), view), work.address);
  }
  assert.equal(sender.address(selected(home.id), 'inbox'), home.address);
});

test('TEST an explicit mailbox outranks both preferred and automatic, including a read-only mailbox', () => {
  for (const a of data.accounts) {
    assert.equal(sender.address(selected(home.id), a.id), a.address);
    assert.equal(sender.address(data, a.id), a.address);
    assert.equal(sender.address(selected('missing'), a.id), a.address);
  }
});

test('TEST an unavailable preference never silently substitutes another identity', () => {
  const revoked = selected(home.id, {senders:[work.id]});
  assert.deepEqual(sender.options(revoked), [work]);
  assert.equal(sender.address(revoked, 'inbox'), home.address);
  assert.equal(sender.valid(revoked.senderPreference, revoked), false);
  const removed = selected(home.id, {accounts:[read, work]});
  assert.equal(sender.address(removed, 'inbox'), '');
  assert.equal(sender.address(selected(work.id, {accounts:[read, work]}), home.id), '');
  assert.equal(sender.address({...data, accounts:[read, work]}, home.id), '');
  assert.equal(sender.valid(removed.senderPreference, removed), false);
  assert.equal(sender.valid({revision:1, account:''}, removed), true);
  assert.equal(sender.address(selected(home.id, {accounts:[work, {...home, address:'new@example.test'}]})), 'new@example.test');
  for (const account of [null, undefined, 0, {}, work.address]) {
    assert.equal(sender.address(selected(account)), '');
  }
});

test('TEST legacy omission allows all sending identities, explicit send restrictions still win', () => {
  const legacy = {...data, accounts:[fixture('a1','legacy'), read]};
  delete legacy.senders;
  assert.deepEqual(sender.options(legacy), legacy.accounts);
  assert.equal(sender.address(legacy), 'legacy@example.test');
  assert.equal(sender.valid({revision:0, account:'a1'}, legacy), true);
  for (const changes of [{senders:[]}, {senders:null}, {senders:work.id}, {capabilities:{send:false}},
    {capabilities:{send:1}}, {capabilities:undefined}]) {
    const limited = {...data, ...changes};
    assert.deepEqual(sender.options(limited), []);
    assert.equal(sender.address(limited), read.address);
    assert.equal(sender.valid({revision:0, account:work.id}, limited), false);
    assert.equal(sender.valid({revision:0, account:''}, limited), true);
  }
  for (const unavailable of [null, {}, {accounts:[]}, {accounts:[null]}]) {
    assert.equal(sender.address(unavailable), '');
    assert.deepEqual(sender.options(unavailable), []);
  }
});

test('TEST invalid or ambiguous IDs and duplicate addresses never select an arbitrary account', () => {
  for (const extra of [{...work, address:'elsewhere@example.test'}, {...read, address:work.address.toUpperCase()}]) {
    const ambiguous = selected(work.id, {accounts:[work, extra, home]});
    assert.equal(sender.address(ambiguous), '');
    assert.equal(sender.address(ambiguous, work.id), '');
    assert.equal(sender.valid(ambiguous.senderPreference, ambiguous), false);
    assert.deepEqual(sender.options(ambiguous), [home]);
  }
});

test('TEST preference requires exactly a bounded integer revision and a sendable ID or automatic', () => {
  assert.equal(sender.valid({revision:0, account:''}, data), true);
  assert.equal(sender.valid({revision:Number.MAX_SAFE_INTEGER - 1, account:home.id}, data), true);
  for (const revision of [null, NaN, Infinity, '0', -1, 0.5, true, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER+1])
    assert.equal(sender.valid({revision, account:home.id}, data), false);
  for (const account of [read.id, home.id.toUpperCase(), 'missing', home.address, 5, null, {}, [], false, ' ', 'z'.repeat(33)])
    assert.equal(sender.valid({revision:0, account}, data), false);
  for (const body of [null, [], 0, 'TEST', {}, {revision:0}, {account:''},
    {revision:0, account:'', send:true}, Object.create({revision:0, account:''})])
    assert.equal(sender.valid(body, data), false);
});

test('TEST browser global and CommonJS expose the same pure interface', () => {
  const browser = {};
  vm.runInNewContext(readFileSync(require.resolve('./public/sender.js'), 'utf8'), browser);
  assert.deepEqual(Object.keys(browser.outgoingSender), Object.keys(sender));
  assert.equal(browser.outgoingSender.address(data, 'inbox'), work.address);
  assert.equal(browser.outgoingSender.valid({account:home.id, revision:1}, data), true);
});

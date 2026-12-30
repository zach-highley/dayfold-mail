'use strict';
// TEST only. Synthetic messages, disposable SQLite databases and a bare
// browser script context. No mail provider, network or live data.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const vm = require('node:vm');
const {DatabaseSync} = require('node:sqlite');
const {Worker} = require('node:worker_threads');
const {labels, project} = require('./categories.cjs');
const {delivery} = require('./delivery.cjs');
const policy = require('./public/inbox-policy.js');

const source = fs.readFileSync(require.resolve('./public/inbox-policy.js'), 'utf8');
const browser = vm.runInNewContext(source + '\ninboxPolicy', {});
const now = 1800000000;
const base = Object.freeze({
  id:'b'.repeat(32), account:'a'.repeat(32), category:'updates', categorySource:'rules',
  sender:'news@example.test', subject:'TEST monthly newsletter', snippet:'TEST', reason:'',
  important:false, flagged:false, priority:false, unread:true, time:now - 20,
  star:false, done:false, later:0, rev:0
});
const prefs = Object.freeze({revision:1, filterOnly:Object.freeze(['updates'])});
const request = {revision:0, category:'updates', filterOnly:true};
const subkeys = ['finance.purchases', 'finance.receipts', 'finance.refunds', 'finance.statements',
  'updates.developer', 'updates.newsletters', 'updates.offers'];

function check(row, settings, filtered, visible, clock = now) {
  Object.freeze(row);
  for (const api of [browser, policy]) {
    assert.equal(api.filterOnly(row, settings), filtered);
    assert.equal(api.keepInInbox(row, settings, clock), visible);
  }
}

test('TEST browser and Node agree on normalized rule, AI and manual rows for every filter', () => {
  for (const category of labels) {
    const options = {revision:1, filterOnly:[category]};
    const eligible = category !== 'other';
    for (const categorySource of ['rules', 'manual']) {
      const row = {...base, category, categorySource};
      check(row, options, eligible, !eligible);
      check({...row, unread:false, star:0, done:0}, options, eligible, !eligible);
      check(row, {revision:0, filterOnly:[]}, false, true);
    }
    check({...base, category, categorySource:'ai'}, options, false, true);
  }
  const account = {id:base.account, address:'test@example.test'};
  const [automatic] = project([base], [account], []);
  check(automatic, prefs, true, false);
  const [corrected] = project([base], [account], [{id:base.id, rev:2, manual:'personal'}]);
  check(corrected, {revision:3, filterOnly:['personal']}, true, false);
  check(corrected, prefs, false, true);
});

test('TEST unknown signals, priority, flags, reminders and any prior restore stay visible', () => {
  for (const reason of ['C', 'S', 'P', 'B', 'A', 'D', 'attention', 'unknown', undefined, null]) {
    check({...base, reason}, prefs, false, true);
  }
  for (const change of [{category:'other'}, {category:'unknown'}, {categorySource:''}, {categorySource:'unknown'},
    {priority:true}, {flagged:true}, {important:true}, {star:true}, {star:1}, {rev:1}, {rev:4},
    {needsReply:true}, {needsReply:'unknown'}, {subfilter:'service'},
    {later:now - 1}, {later:now}, {later:-1}, {rev:'0'}, {done:'false'}, {later:'0'}]) {
    check({...base, ...change}, prefs, false, true);
  }
  for (const key of ['categorySource','category','priority','important','flagged','star','done','later','rev']) {
    const row = {...base};
    delete row[key];
    check(row, prefs, false, true);
  }
});

test('TEST Archive wins explicitly, and future Later never hides flagged mail', () => {
  for (const change of [{star:true}, {flagged:true}, {priority:true}, {categorySource:'ai'}]) {
    check({...base, ...change, done:true, rev:1}, prefs, false, false);
  }
  check({...base, done:1, star:1, rev:1}, undefined, false, false);
  check({...base, later:now + 1, rev:1}, prefs, false, false);
  check({...base, later:now + 1, rev:1, star:true}, prefs, false, true);
  check({...base, later:now + 1, rev:1, flagged:true}, prefs, false, true);
  check({...base, later:now + 1, rev:1}, prefs, false, true, now + 1);
  check({...base, later:now + 1}, prefs, false, true, NaN);
});

test('TEST malformed or missing preferences always leave eligible messages in Inbox', () => {
  for (const options of [undefined, null, false, {}, {filterOnly:['updates']},
    {revision:-1, filterOnly:['updates']}, {revision:'1', filterOnly:['updates']},
    {revision:2, filterOnly:'updates'}, {revision:2, filterOnly:['updates','unknown']},
    {revision:2, filterOnly:['updates','other']}, {revision:2, filterOnly:['updates','updates']},
    {revision:2, filterOnly:new Array(1000000)}]) check(base, options, false, true);
});

test('TEST every subfilter inherits, overrides or keeps across both parent settings and runtimes', () => {
  assert.deepEqual(policy.parents, labels.filter(key => key !== 'other'));
  assert.deepEqual(policy.subfilters, subkeys);
  for (const key of subkeys) {
    const [category, subfilter] = key.split('.');
    for (const parent of [false,true]) for (const choice of [undefined,true,false]) {
      const filterOnly = parent ? [category] : [];
      if (choice !== undefined) filterOnly.push(choice ? key : '!' + key);
      const settings = {revision:1, filterOnly};
      const effective = choice ?? parent;
      for (const api of [browser,policy]) {
        assert.equal(api.setting(category, settings), parent);
        assert.equal(api.setting(key, settings), choice);
        assert.equal(api.selected(category, settings), parent);
        assert.equal(api.selected(category, settings, subfilter), effective);
      }
      const row = {...base, category, subfilter, protected:false, needsReply:false};
      check(row, settings, effective, !effective);
      check({...row, rev:2, keep:false}, settings, effective, !effective);
      for (const extra of [{protected:true}, {important:true}, {needsReply:true}, {categorySource:'ai'},
        {star:true}, {priority:true}, {flagged:true}, {rev:2,keep:true}, {later:now - 1}]) {
        check({...row, ...extra}, settings, false, true);
      }
    }
  }
});

test('TEST bills, service, unknown groups and malformed policy values stay visible', () => {
  const settings = {revision:1, filterOnly:['updates','finance']};
  for (const category of settings.filterOnly) {
    for (const subfilter of ['bills','service','other','unknown','__proto__',null,{},['receipts']]) {
      check({...base,category,subfilter},settings,false,true);
    }
  }
  check({...base,subfilter:'other',routine:true},settings,true,false);
  check({...base,subfilter:'other',routine:true,protected:true},settings,false,true);
  check({...base,category:'finance',subfilter:'other',routine:true},settings,false,true);
  for (const bad of [['finance.bills'],['updates.service'],['!updates'],['!'],['!!updates.offers'],
    ['finance.receipts','!finance.receipts'],['!updates.offers','!updates.offers'],['other'],
    ['updates.receipts'],['finance.purchases '],['updates.other'],[null],[1],[{}]]) {
    const invalid = {revision:1,filterOnly:['updates',...bad]};
    for (const api of [browser, policy]) {
      assert.equal(api.valid(invalid),false);
      assert.equal(api.setting('updates.offers',invalid),undefined);
      assert.equal(api.selected('updates',invalid,'offers'),false);
    }
    check({...base,subfilter:'newsletters'},invalid,false,true);
  }
});

function fixture(t) {
  const folder = fs.mkdtempSync(join(tmpdir(), 'TEST-delivery-'));
  const file = join(folder, 'settings.sqlite');
  const db = new DatabaseSync(file);
  const store = delivery(file);
  t.after(() => {
    store.close();
    db.close();
    fs.rmSync(folder, {recursive:true, force:true});
  });
  return {db, store, file};
}

test('TEST defaults, changes, CAS, no-ops and undo append one revision per actual change', t => {
  const {store, db, file} = fixture(t);
  assert.deepEqual(store.read(), {revision:0, filterOnly:[]});
  assert.equal(store.version(), 0);
  assert.equal(store.change({revision:0, undo:true}, now).status, 409);
  assert.deepEqual(store.change(request, now), {status:200, value:prefs});
  assert.deepEqual(store.change({...request, revision:1}, now), {status:200, value:prefs});
  assert.equal(store.version(), 1);
  assert.equal(store.change(request, now).status, 409);
  const next = store.change({...request, revision:1, category:'finance'}, now + 1);
  assert.deepEqual(next.value, {revision:2, filterOnly:['finance','updates']});
  next.value.filterOnly.length = 0;
  assert.deepEqual(store.read().filterOnly, ['finance','updates']);
  const second = delivery(file);
  try {
    assert.equal(second.change({revision:1, undo:true}, now + 2).status, 409);
    assert.deepEqual(second.change({revision:2, undo:true}, now + 2).value, {revision:3, filterOnly:['updates']});
    assert.equal(store.version(), 3);
    assert.deepEqual(store.change({...request, revision:3, filterOnly:false}, now + 3).value,
      {revision:4, filterOnly:[]});
    assert.deepEqual(second.change({revision:4, undo:true}, now + 4).value, {revision:5, filterOnly:['updates']});
  } finally { second.close(); }
  assert.deepEqual(db.prepare('SELECT revision,undo FROM delivery_history ORDER BY revision').all()
    .map(r => [r.revision, r.undo]), [[1,0],[2,0],[3,1],[4,0],[5,1]]);
  for (const sql of ['DELETE FROM delivery_history', 'UPDATE delivery_history SET at=0',
    "INSERT OR REPLACE INTO delivery_history VALUES(1,0,0,'[]')"]) {
    assert.throws(() => db.exec(sql), /append-only/);
  }
});

test('TEST invalid writes and failed transactions leave both the history and current policy intact', t => {
  const {db, store} = fixture(t);
  for (const payload of [null, undefined, [], {}, Object.create(request), {...request, revision:0.5},
    {...request, revision:Number.MAX_SAFE_INTEGER}, {...request, revision:-1}, {...request, revision:'0'},
    {...request, filterOnly:1}, {...request, category:'other'}, {...request, category:'__proto__'},
    {...request, category:['updates']}, {...request, undo:true}, {...request, extra:true},
    {revision:0, undo:1}, {revision:0, undo:false}]) {
    assert.equal(store.change(payload, now).status, 400);
  }
  assert.equal(store.change(request, NaN).status, 400);
  for (const category of ['updates.service','finance.bills','other','finance.other','travel.place',
    'updates.refunds','finance.newsletters','!finance.receipts','!finance','!','']) {
    for (const filterOnly of [false,true,null]) {
      assert.equal(store.change({revision:0,category,filterOnly},now).status,400);
    }
  }
  assert.equal(store.change({...request,filterOnly:null},now).status,400);
  assert.equal(store.change({...request,category:subkeys[0],filterOnly:'false'},now).status,400);
  db.exec("CREATE TRIGGER reject_insert BEFORE INSERT ON delivery_history BEGIN SELECT RAISE(ABORT,'TEST failure'); END");
  assert.throws(() => store.change(request, now), /TEST failure/);
  assert.equal(store.version(), 0);
  db.exec('DROP TRIGGER reject_insert');
  assert.equal(store.change(request, now).status, 200);
  assert.deepEqual(store.change({revision:1, undo:true}, now + 1).value, {revision:2, filterOnly:[]});
});

test('TEST explicit exceptions survive parent changes, restart, reset, undo and stale clients', t => {
  const {store,file} = fixture(t);
  const edit = (category,filterOnly) => {
    const result = store.change({revision:store.version(),category,filterOnly}, now);
    assert.equal(result.status,200);
    return result.value;
  };
  const key = 'finance.receipts';
  assert.deepEqual(edit(key,null),{revision:0,filterOnly:[]});
  assert.deepEqual(edit(key,false),{revision:1,filterOnly:['!' + key]});
  assert.equal(edit(key,false).revision,1);
  assert.deepEqual(edit('finance',true).filterOnly,['finance','!' + key]);
  assert.deepEqual(edit(key,true).filterOnly,['finance',key]);
  assert.deepEqual(edit('finance',false).filterOnly,[key]);
  assert.deepEqual(edit(key,null),{revision:5,filterOnly:[]});
  assert.deepEqual(store.change({revision:5,undo:true},now).value,{revision:6,filterOnly:[key]});
  assert.equal(store.change({revision:5,category:key,filterOnly:false},now).status,409);
  for (const category of policy.parents) edit(category,true);
  for (const category of subkeys) edit(category,false);
  const all = store.read();
  assert.deepEqual(all.filterOnly,[...policy.parents,...subkeys.map(k=>'!'+k)]);
  assert(JSON.stringify(all.filterOnly).length <= 256);
  const second = delivery(file);
  try { assert.deepEqual(second.read(),all); } finally { second.close(); }
});

test('TEST simultaneous writers cannot both commit the same revision', async t => {
  const {file, store} = fixture(t);
  const gate = new Int32Array(new SharedArrayBuffer(4));
  let ready = 0;
  function attempt(category) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(`
        const {parentPort, workerData} = require('node:worker_threads');
        const {gate, file, target, category, now} = workerData;
        const db = require(target).delivery(file);
        parentPort.postMessage('ready');
        if (Atomics.wait(gate, 0, 0, 5000) === 'timed-out') throw Error('TEST timeout');
        const result = db.change({category, revision:0, filterOnly:true}, now);
        db.close();
        parentPort.postMessage(result.status);
      `, {eval:true, workerData:{gate, file, category, now, target:require.resolve('./delivery.cjs')}});
      worker.on('error', reject);
      worker.on('message', value => {
        if (value !== 'ready') return resolve(value);
        if (++ready === 2) { Atomics.store(gate, 0, 1); Atomics.notify(gate, 0); }
      });
    });
  }
  const result = await Promise.all([attempt('travel'), attempt('updates')]);
  assert.deepEqual([...result].sort(), [200,409]);
  assert.deepEqual(store.read(), {revision:1, filterOnly:[result[0] === 200 ? 'travel' : 'updates']});
});

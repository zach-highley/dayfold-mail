'use strict';
// TEST. All IDs are synthetic. Only memory and private temporary databases are used.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {Worker} = require('node:worker_threads');
const {preferences} = require('./preferences.cjs');

const now = 1800000000;
const a = 'a'.repeat(32), b = 'b'.repeat(32), c = 'c'.repeat(32);
const ids = new Set([a,b,c]);
const defaults = {revision:0, seasonal:true, markOpened:true};
const automatic = {id:a, rev:0, state:'read', automatic:true};
const ok = value => ({status:200, value});

function fixture(t, durable=false) {
  const dir = durable ? fs.mkdtempSync(join(tmpdir(), 'TEST-preferences-')) : null;
  const file = dir ? join(dir, 'prefs.sqlite') : ':memory:';
  const store = preferences(file);
  t.after(() => {
    store.close();
    if (dir) fs.rmSync(dir, {recursive:true, force:true});
  });
  return {store, file};
}

test('TEST settings and individual marks use independent revisions and one cache version', t => {
  const {store:s} = fixture(t);
  assert.deepEqual(s.read(), defaults);
  assert.deepEqual(s.marks(ids), []);
  assert.equal(s.version(), 0);
  assert.deepEqual(s.change(defaults,now), ok(defaults));
  assert.equal(s.version(), 0);
  const prefs = {...defaults, seasonal:false};
  assert.deepEqual(s.change(prefs,now), ok({...prefs,revision:1}));
  assert.equal(s.version(), 1);
  assert.deepEqual(s.change(prefs,now), {status:409});
  const first = {id:a,rev:1,state:'read'};
  assert.deepEqual(s.mark(automatic,ids,now), ok(first));
  assert.equal(s.version(), 2);
  assert.deepEqual(s.mark(first,ids,now), ok(first));
  assert.equal(s.version(), 2);
  const second = {id:a,rev:2,state:'unread'};
  assert.deepEqual(s.mark({...first,state:'unread'},ids,now), ok(second));
  assert.deepEqual(s.mark(first,ids,now), {status:409});
  assert.deepEqual(s.mark({...automatic,id:b},ids,now), ok({...first,id:b}));
  assert.equal(s.version(), 4);
  assert.deepEqual(s.read(), {...prefs,revision:1});
  assert.deepEqual(s.marks(ids), [second,{...first,id:b}]);
  assert.deepEqual(s.marks(new Set([c,b])), [{...first,id:b}]);
  assert.deepEqual(s.marks(new Set()), []);
});

test('TEST disabled auto-read and previous explicit decisions survive multiple connections and restart', t => {
  const {store:s,file} = fixture(t,true);
  const other = preferences(file);
  try {
    assert.deepEqual(other.read(), defaults);
    const off = {...defaults,markOpened:false};
    assert.deepEqual(s.change(off,now), ok({...off,revision:1}));
    assert.deepEqual(other.mark(automatic,ids,now), {status:409});
    assert.equal(other.version(), 1);
    for (const [id,state] of [[a,'provider'],[b,'unread'],[c,'read']]) {
      assert.deepEqual(other.mark({id,rev:0,state},ids,now), ok({id,rev:1,state}));
    }
    assert.deepEqual(s.change({...defaults,revision:1},now), ok({...defaults,revision:2}));
    const back = {id:c,rev:2,state:'provider'};
    assert.deepEqual(other.mark({...back,rev:1},ids,now), ok(back));
    assert.equal(s.version(), 6);
  } finally { other.close(); }
  const reopened = preferences(file);
  try {
    assert.deepEqual(reopened.read(), {...defaults,revision:2});
    const saved = [{id:a,rev:1,state:'provider'},{id:b,rev:1,state:'unread'},{id:c,rev:2,state:'provider'}];
    assert.deepEqual(reopened.marks(ids), saved);
    for (const {id,rev} of saved) {
      assert.deepEqual(reopened.mark({...automatic,id},ids,now+1), {status:409});
      assert.deepEqual(reopened.mark({...automatic,id,rev},ids,now+1), {status:409});
    }
    assert.deepEqual(reopened.marks(ids), saved);
    assert.equal(reopened.version(), 6);
  } finally { reopened.close(); }
});

test('TEST malformed, extra and unknown fields never advance either ledger', t => {
  const {store:s} = fixture(t);
  for (const input of [null, [], {}, Object.create(defaults), {...defaults,seasonal:0},
    {...defaults,markOpened:'yes'}, {...defaults,revision:-1}, {...defaults,revision:Number.MAX_SAFE_INTEGER},
    {...defaults,revision:1.2}, {...defaults,text:'TEST'}]) {
    assert.deepEqual(s.change(input,now), {status:400});
  }
  for (const input of [null, [], {}, Object.create(automatic), {...automatic,state:'provider'},
    {...automatic,state:'unread'}, {...automatic,automatic:false}, {...automatic,automatic:1},
    {...automatic,rev:-1}, {...automatic,rev:'0'}, {...automatic,rev:Number.MAX_SAFE_INTEGER},
    {...automatic,id:'e'.repeat(32)}, {...automatic,subject:'TEST'}, {id:a,rev:0,state:'unknown'}]) {
    assert.deepEqual(s.mark(input,ids,now), {status:400});
  }
  assert.deepEqual(s.mark({...automatic,id:'invalid'}, new Set(['invalid']),now), {status:400});
  assert.deepEqual(s.change(defaults,NaN), {status:400});
  assert.deepEqual(s.mark(automatic,ids,-1), {status:400});
  assert.equal(s.version(), 0);
  assert.deepEqual(s.read(), defaults);
  assert.deepEqual(s.marks(ids), []);
});

test('TEST history cannot be rewritten and failed inserts release the transaction', t => {
  const {store:s,file} = fixture(t,true);
  const db = new DatabaseSync(file);
  try {
    s.change({...defaults,seasonal:false},now);
    s.mark(automatic,ids,now);
    s.mark({id:a,state:'provider',rev:1},ids,now+1);
    assert.deepEqual(db.prepare('SELECT rev,automatic,state FROM mark_history ORDER BY entry').all()
      .map(r => [r.rev,r.automatic,r.state]), [[1,1,'read'],[2,0,'provider']]);
    for (const table of ['preference_history','mark_history']) {
      for (const sql of ['DELETE FROM '+table, 'UPDATE '+table+' SET at=0',
        'INSERT OR REPLACE INTO '+table+' SELECT * FROM '+table]) {
        assert.throws(() => db.exec(sql), /append-only/);
      }
    }
    db.exec("CREATE TRIGGER fail BEFORE INSERT ON mark_history BEGIN SELECT RAISE(ABORT,'TEST failure'); END");
    assert.throws(() => s.mark({...automatic,id:b},ids,now), /TEST failure/);
    assert.equal(s.version(), 3);
    db.exec('DROP TRIGGER fail');
    assert.equal(s.mark({...automatic,id:b},ids,now).status, 200);
    assert.equal(s.version(), 4);
  } finally { db.close(); }
});

test('TEST simultaneous attempts on the same original revision have only one winner', async t => {
  const {store:s,file} = fixture(t,true);
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const workers = [automatic,{id:a,rev:0,state:'unread'}].map(input => new Worker(`
    const {workerData, parentPort} = require('node:worker_threads');
    const {modulePath,file,gate,input,now} = workerData;
    const store = require(modulePath).preferences(file);
    parentPort.postMessage('ready');
    Atomics.wait(gate,0,0,5000);
    try { parentPort.postMessage(store.mark(input,new Set([input.id]),now)); }
    finally { store.close(); }
  `, {eval:true,workerData:{modulePath:require.resolve('./preferences.cjs'),file,gate,input,now}}));
  let ready=0;
  const results=await Promise.all(workers.map(w => new Promise((resolve,reject) => {
    let result;
    w.on('message',msg => {
      if (msg !== 'ready') result=msg;
      else if (++ready===2) { Atomics.store(gate,0,1); Atomics.notify(gate,0); }
    });
    w.once('error',reject);
    w.once('exit',code => code===0 && result ? resolve(result) : reject(Error('TEST failed worker')));
  })));
  assert.deepEqual(results.map(r=>r.status).sort(), [200,409]);
  assert.deepEqual(s.marks(ids), [results.find(r=>r.status===200).value]);
  assert.equal(s.version(), 1);
});

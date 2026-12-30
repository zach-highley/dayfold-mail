'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {DatabaseSync}=require('node:sqlite');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {Worker}=require('node:worker_threads');
const {store}=require('./choices.cjs');

const id='a'.repeat(32),other='b'.repeat(32),valid=new Set([id,other]);
const now=1800000000,patch={id,rev:0,star:true,later:0,done:false};
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'TEST-choices-'));
  const file=join(dir,'choices.sqlite');
  const db=new DatabaseSync(file);
  const opened=[];
  t.after(()=>{
    for(const s of opened)s.close();
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  return {db,file,open(){const s=store(file);opened.push(s);return s}};
}

test('TEST malformed changes cannot persist data or advance the version',t=>{
  const {db,open}=fixture(t),s=open();
  assert.equal(s.version(),0);
  for(const value of [null,undefined,42,[],{},Object.create(patch)]){
    assert.equal(s.set(value,valid,now),400);
  }
  for(const edit of [{id:'c'.repeat(32)},{id:[id]},{rev:'0'},{rev:-1},{rev:0.5},
    {rev:Number.MAX_SAFE_INTEGER},{star:1},{done:null},{later:'0'},{later:-1},
    {later:now+366*86400+1},{later:now+1,done:true},{subject:'TEST'}]){
    assert.equal(s.set({...patch,...edit},valid,now),400);
  }
  assert.equal(s.set(patch,valid,NaN),400);
  assert.equal(s.undo(patch,valid,now),400);
  assert.equal(s.undo({id,rev:0},valid,now),409);
  assert.equal(s.version(),0);
  assert.deepEqual(s.list(valid),[]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM choice_history').get().n,0);
});

test('TEST preexisting choices, filtering, aggregate versions, undo and redo',t=>{
  const {db,open}=fixture(t);
  db.exec(`CREATE TABLE choices(id TEXT PRIMARY KEY, star INTEGER DEFAULT 0,
    later INTEGER DEFAULT 0, done INTEGER DEFAULT 0, rev INTEGER DEFAULT 0)`);
  db.prepare('INSERT INTO choices VALUES(?,?,?,?,?)').run(id,0,now-1,0,7);
  const s=open();
  assert.equal(s.version(),7);
  assert.equal(s.undo({id,rev:7},valid,now),409);
  assert.equal(s.set({...patch,rev:7,done:true},valid,now),200);
  assert.equal(s.set({...patch,id:other,later:now+366*86400},valid,now),200);
  const second=open();
  assert.equal(second.version(),9);
  assert.equal(second.undo({id,rev:7},valid,now),409);
  assert.equal(second.undo({id,rev:8},new Set([other]),now),400);
  assert.equal(second.undo({id,rev:8},valid,now),200);
  const current=()=>({...s.list(new Set([id]))[0]});
  assert.deepEqual(current(),{id,star:0,later:now-1,done:0,rev:9});
  assert.equal(s.undo({id,rev:9},valid,now),200);
  assert.deepEqual(current(),{id,star:1,later:0,done:1,rev:10});
  assert.equal(s.list(new Set([id])).length,1);
  assert.equal(second.version(),11);
  assert.deepEqual(db.prepare('SELECT rev FROM choice_history WHERE id=? ORDER BY rev')
    .all(id).map(row=>row.rev),[8,9,10]);
  assert.throws(()=>db.exec('UPDATE choice_history SET prior_star=0'),/append-only/);
  assert.throws(()=>db.exec('DELETE FROM choice_history'),/append-only/);
});

test('TEST failed writes roll back choice and history together',t=>{
  const {db,open}=fixture(t),s=open();
  db.exec(`CREATE TRIGGER fail_save BEFORE INSERT ON choices
    BEGIN SELECT RAISE(ABORT,'TEST failed save'); END`);
  assert.throws(()=>s.set(patch,valid,now),/TEST failed save/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM choice_history').get().n,0);
  assert.equal(s.version(),0);
  db.exec('DROP TRIGGER fail_save');
  assert.equal(s.set(patch,valid,now),200);
  assert.equal(s.undo({id,rev:1},valid,now),200);
  assert.deepEqual({...s.list(valid)[0]},{id,star:0,later:0,done:0,rev:2});
});

test('TEST concurrent writers cannot both commit revision zero',async t=>{
  const {db,file,open}=fixture(t),s=open();
  const gate=new SharedArrayBuffer(4);
  const start=new Int32Array(gate);
  function attempt(star){
    return new Promise((resolve,reject)=>{
      const worker=new Worker(`
        const {parentPort,workerData}=require('node:worker_threads');
        const {file,modulePath,gate,change,now}=workerData;
        const s=require(modulePath).store(file);
        const start=new Int32Array(gate);
        parentPort.postMessage('ready');
        if(Atomics.wait(start,0,0,5000)==='timed-out')throw Error('TEST writer timeout');
        const status=s.set(change,new Set([change.id]),now);
        s.close();
        parentPort.postMessage(status);
      `,{eval:true,workerData:{file,modulePath:require.resolve('./choices.cjs'),gate,
        change:{...patch,star,done:!star},now}});
      worker.on('error',reject);
      worker.on('message',result=>{
        if(result!=='ready')return resolve(result);
        if(++ready===2){Atomics.store(start,0,1);Atomics.notify(start,0)}
      });
    });
  }
  let ready=0;
  const results=await Promise.all([attempt(true),attempt(false)]);
  assert.deepEqual([...results].sort(),[200,409]);
  assert.equal(s.version(),1);
  assert.equal(s.list(valid)[0].star,Number(results[0]===200));
  assert.equal(db.prepare('SELECT count(*) AS n FROM choice_history').get().n,1);
});

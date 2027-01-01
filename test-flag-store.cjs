'use strict';
// TEST. Exercise the real database, scheduling callback and projection offline.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {mkdtempSync,rmSync}=require('node:fs');
const {assistant}=require('./assistant.cjs');
const {store}=require('./choices.cjs');
const {project}=require('./sorting.cjs');
const policy=require('./public/inbox-policy.js');
const now=1800000000,day=86400;
const id=i=>i.toString(16).padStart(32,'0');
const accounts=[1,2].map(n=>({id:id(900+n),address:'user'+n+'@example.test',provider:'TEST'}));
const item=(i,edit={})=>({id:id(i),account:accounts[0].id,sender:'billing@example.test',time:now-i-1,
  header:'test'+i+'@example.test',name:'TEST billing',subject:'Payment failed',
  snippet:'Please update your payment method to restore service.',old:false,unread:true,
  priority:false,important:false,flagged:false,reason:'',routine:false,...edit});
const snapshot=items=>({accounts,at:now,indexTime:now,items:project(items,accounts,[])});
const patch=(i,rev,edit={})=>({id:id(i),rev,star:false,later:0,keep:true,done:false,...edit});
function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'TEST-flag-store-')),file=join(root,'choices.sqlite');
  const choices=store(file),other=store(file),db=new DatabaseSync(file);
  const agent=assistant(':memory:',choices,null);
  t.after(()=>{agent.close();db.close();choices.close();other.close();rmSync(root,{recursive:true,force:true})});
  return {choices,other,db,tick:(s,at=now)=>agent.tick(s,at),
    cleanup:async()=>assert.equal((await agent.dispatch('settings',{cleanup:true,ai:false})).status,200)};
}

test('TEST flags are durable, visible on the other device, independently reversible and never re-applied',t=>{
  const {choices,other,tick,db}=fixture(t);
  const ids=new Set([id(1)]),s=snapshot([item(1)]);
  assert.deepEqual(choices.flagging(),{enabled:true,revision:0});
  assert.equal(tick(s),0); // count only archives
  assert.equal(choices.version(),1);
  tick(s);
  assert.deepEqual(other.list(ids),[{id:id(1),rev:1,star:1,later:0,done:0,keep:true,autoFlag:'payment'}]);
  assert.deepEqual(other.cleanupHistory(ids),[]);
  const prefs={revision:4,filterOnly:['finance','updates']};
  const inInbox=()=>policy.keepInInbox({...s.items[0],...other.list(ids)[0]},prefs,now);
  assert.equal(inInbox(),true);
  assert.equal(other.set(patch(1,0),ids,now),409);
  assert.equal(other.set(patch(1,1,{done:true,star:true}),ids,now),200);
  assert.equal(inInbox(),false);
  assert.equal(choices.list(ids)[0].autoFlag,'payment');
  assert.equal(choices.list(ids)[0].star,1);
  assert.equal(choices.undo({id:id(1),rev:2},ids,now),200);
  assert.equal(inInbox(),true);
  assert.equal(other.set(patch(1,3),ids,now),200);
  tick(s);
  assert.equal(inInbox(),true);
  assert.equal(choices.list(ids)[0].star,0);
  assert.equal(other.set(patch(1,4,{star:true}),ids,now),200);
  assert.equal(choices.list(ids)[0].autoFlag,undefined);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM automatic_flags').get().n,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM choice_history').get().n,5);
  assert.throws(()=>db.exec('DELETE FROM automatic_flags'),/append-only/);
});

test('TEST preference revisions guard against two devices, malformed input, and a previously queued flag',t=>{
  const {choices,other,tick,db}=fixture(t);
  const ids=new Set([id(1),id(2)]),s=snapshot([item(1),item(2)]);
  const update={enabled:false,revision:0};
  for(const input of [null,[],{},1,{...update,revision:-1},{...update,revision:Number.MAX_SAFE_INTEGER},
    {...update,enabled:0},{...update,id:id(1)},Object.create(update)]){
    assert.equal(choices.changeFlagging(input,now).status,400);
  }
  assert.equal(choices.flag(id(1),ids,now,'fictional'),400);
  assert.equal(choices.changeFlagging(update,NaN).status,400);
  assert.equal(choices.version(),0);
  assert.equal(choices.flag(id(1),ids,now,'payment'),200);
  assert.deepEqual(other.changeFlagging(update,now),{status:200,value:{enabled:false,revision:1}});
  assert.equal(choices.version(),2);
  assert.equal(choices.changeFlagging(update,now).status,409);
  assert.equal(other.changeFlagging({...update,revision:1},now).value.revision,1);
  assert.equal(choices.flag(id(2),ids,now,'payment'),409);
  tick(s);
  assert.equal(choices.list(ids).length,1);
  assert.equal(choices.changeFlagging({enabled:true,revision:1},now).status,200);
  tick(s);
  assert.equal(other.list(ids).length,2);
  assert.equal(choices.version(),4);
  assert.throws(()=>db.exec('UPDATE flag_preferences SET enabled=0'),/append-only/);
});

test('TEST failed flag marker or choice write leaves no history, retention or partial flag',t=>{
  const {choices,db,tick}=fixture(t);
  for(const table of ['automatic_flags','choices']){
    db.exec(`CREATE TRIGGER TEST_fail BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT,'TEST failed');END;`);
    assert.throws(()=>tick(snapshot([item(1)])),/TEST failed/);
    db.exec('DROP TRIGGER TEST_fail');
    assert.equal(choices.version(),0);
    for(const name of ['choices','automatic_flags','choice_history','choice_retention']){
      assert.equal(db.prepare(`SELECT count(*) n FROM ${name}`).get().n,0);
    }
  }
});

test('TEST stale snapshots, ambiguous identities, existing choices, read marks and corrections have priority',t=>{
  const {choices,tick}=fixture(t);
  const s=snapshot([item(1)]),ids=new Set(Array.from({length:12},(_,i)=>id(i+1)));
  for(const edit of [{at:now-360},{indexTime:now-3601},{at:now+61},{delivery:{}},
    {accounts:[]},{accounts:[accounts[0],accounts[0]]},{items:[s.items[0],s.items[0]]}]){
    assert.equal(tick({...s,...edit}),0);
    assert.equal(choices.version(),0);
  }
  const input=snapshot([
    item(1),item(2,{header:'TEST1@EXAMPLE.TEST'}),item(3,{header:'test1@example.test',account:accounts[1].id}),
    item(4),item(5),item(6),item(7),item(8),item(9,{flagged:true}),item(10),item(11),item(12)
  ]);
  input.items[3].categoryRev=1;
  input.items[4].replyRev=1;
  input.marks=['read','unread','provider'].map((state,i)=>({id:id(i+6),state,rev:1}));
  for(const [n,edit] of [[10,{later:now+2000}],[11,{star:true}],[12,{done:true}]]){
    choices.set(patch(n,0,edit),ids,now);
  }
  tick(input);
  const changed=choices.list(ids);
  assert.equal(changed.length,4);
  assert.equal(changed.find(c=>c.autoFlag)?.id,id(3));
});

test('TEST a bounded newest-first batch does not displace safe 30-day cleanup or its undo',async t=>{
  const {choices,tick,cleanup}=fixture(t);
  await cleanup();
  const recent=Array.from({length:24},(_,i)=>item(i+1)).reverse();
  const old=item(50,{time:now-31*day,subject:'Weekend sale',snippet:'This weekend only',
    old:true,routine:true,unread:false,sender:'deals@example.test'});
  const s=snapshot([...recent,old]);
  const ids=new Set(s.items.map(r=>r.id));
  assert.equal(tick(s),1);
  const flagged=choices.list(ids).filter(c=>c.autoFlag);
  assert.equal(flagged.length,20);
  assert(flagged.every(c=>parseInt(c.id,16)<=20));
  assert.deepEqual(choices.cleanupHistory(ids).map(row=>({...row})),[{id:old.id,rev:1,at:now}]);
  assert.equal(choices.undo({id:old.id,rev:1},ids,now),200);
  assert.equal(tick(s),0);
  assert.equal(choices.list(ids).filter(c=>c.autoFlag).length,24);
  assert.equal(choices.list(ids).find(c=>c.id===old.id).done,0);
  assert.equal(policy.cleanup({...s.items.at(-1),rev:2},undefined,now),false);
});

test('TEST new protection overrides only the current automatic archive, retaining history and deliberate Archive', async t=>{
  const {choices,tick,cleanup}=fixture(t);
  await cleanup();
  const old=item(99,{time:now-31*day,subject:'Weekend sale',snippet:'One weekend only.',
    old:true,routine:true,unread:false,sender:'deals@example.test'});
  const ids=new Set([old.id]);
  assert.equal(tick(snapshot([old])),1);
  const saved=choices.list(ids)[0];
  assert.equal(policy.keepInInbox({...old,...saved},undefined,now),false);
  for(const key of ['flagged','important','protected','priority','needsReply','unread']) {
    const protectedRow={...old,...saved,[key]:true};
    assert.equal(policy.keepInInbox(protectedRow,undefined,now),true,key);
    assert.equal(policy.archived(protectedRow),false,key);
  }
  assert.equal(policy.keepInInbox({...old,...saved,markState:'unread'},undefined,now),true);
  assert.equal(choices.cleanupHistory(ids).length,1);
  assert.equal(choices.set({id:old.id,rev:1,done:true,star:false,later:0},ids,now),200);
  const manual=choices.list(ids)[0];
  assert.equal(policy.keepInInbox({...old,...manual,flagged:true},undefined,now),false);
  assert.equal(choices.cleanupHistory(ids).length,0);
  assert.equal(choices.undo({id:old.id,rev:1},ids,now),409);
  assert.equal(choices.undo({id:old.id,rev:2},ids,now+100),200);
  const restored=choices.list(ids)[0];
  assert.equal(restored.autoArchive,true);
  assert.equal(policy.keepInInbox({...old,...restored,flagged:true},undefined,now+101),true);
  assert.deepEqual(choices.cleanupHistory(ids).map(v=>({...v})),[{id:old.id,rev:3,at:now}]);
  assert.equal(choices.undo({id:old.id,rev:3},ids,now+110),200);
  assert.equal(choices.list(ids)[0].autoArchive,undefined);
  assert.equal(choices.list(ids)[0].done,0);
  assert.equal(choices.list(ids)[0].star,0);
});

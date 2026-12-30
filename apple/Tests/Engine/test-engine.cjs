'use strict';
// TEST. Execute the exact signed-module bootstrap with doubles for Apple
// SQLite and CryptoKit. All fixtures are fictional and disposable.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {DatabaseSync}=require('node:sqlite');
const {randomUUID,createHash}=require('node:crypto');
const root=path.join(__dirname,'../../..'),engine=path.join(root,'apple/Shared/Engine');
const text=file=>fs.readFileSync(file,'utf8');
const swift=text(path.join(engine,'DeviceEngine.swift'));
const dependencies=swift.split('let names = [')[1].split(']')[0].match(/[\w-]+/g).map(name=>name+'.cjs');
const modules=[...dependencies,'public/inbox-policy.js','public/sender.js','DevicePolicy.js'];
const source=modules.map(name=>{
  const code=text(path.join(name==='DevicePolicy.js'?engine:root,name));
  return "'./"+name+"':function(module,require,Buffer,structuredClone){\n"+code+"\n}";
}).join(',\n');
const bootstrap=text(path.join(engine,'DeviceRuntime.js'));
const program=new vm.Script('(function(sql,uuid,digest,size,perform,complete){return ('+bootstrap+
  '\n)({'+source+'},sql,uuid,digest,size,perform,complete);})');
const account='a'.repeat(32),address='owner@example.test',id='1'.repeat(32),other='2'.repeat(32);
const time=Math.floor(Date.now()/1000);
const row={id,account,name:'TEST',sender:'sender@example.test',header:'TEST@example.test',time,
  subject:'Payment failed',snippet:'Please update your payment method to restore service.',unread:true,
  important:false,priority:false,flagged:false,routine:false,old:false,reason:'',hidden:'not public'};
const snapshot={accounts:[{id:account,address,provider:'TEST',secret:'not public'}],
  items:[row,{...row,id:other,subject:'TEST other',snippet:'An ordinary message.',header:'other@example.test'}],
  at:time,indexTime:time,generation:1,senders:[account],richSenders:[account]};
const draft=()=>({id:randomUUID(),rev:0,from:address,to:['sender@example.test'],cc:[],bcc:[],
  subject:'Re: Payment failed',text:'TEST reply',replyId:id,attachments:[
    {name:'one.bin',type:'application/octet-stream',base64:'AAH/'},
    {name:'empty.txt',type:'text/plain',base64:''}]});
function storage(t,directory){
  const stores=new Map();
  const close=()=>{for(const db of stores.values())db.close();stores.clear()};
  t.after(close);
  const query=(name,op,sql,params)=>{
    const db=stores.get(name);
    const ok=value=>({ok:true,value});
    switch(op){
      case 'open': stores.set(name,new DatabaseSync(directory?path.join(directory,name+'.sqlite'):':memory:'));return ok(true);
      case 'transaction':return ok(db.isTransaction);
      case 'exec':db.exec(sql);return ok(true);
    }
    const args=params.map(v=>v?.base64===undefined?v:Buffer.from(v.base64,'base64'));
    const statement=db.prepare(sql);
    if(op==='run')return ok(statement.run(...args).changes);
    const rows=op==='all'?statement.all(...args):[statement.get(...args)].filter(Boolean);
    for(const r of rows)if(r.content instanceof Uint8Array)r.content={base64:Buffer.from(r.content).toString('base64')};
    return ok(rows);
  };
  return {query,close};
}

function fixture(t,transport=async()=>{throw Error('TEST unavailable')},directory){
  const pending=new Map();
  const complete=(key,value)=>{pending.get(key)(JSON.parse(value));pending.delete(key)};
  const perform=async(key,operation,target,input)=>{
    let value='';
    try{value=JSON.stringify(await transport(operation,target,operation==='read'?input:JSON.parse(input)))}
    catch{ /* Simulate native rejection. */ }
    api.answer(key,value);
  };
  const hash=(input,binary)=>createHash('sha256').update(binary?Buffer.from(input,'base64'):input).digest('hex');
  const size=x=>Buffer.from(x,'base64').toString('base64')===x?Buffer.from(x,'base64').length:-1;
  let clock=time;
  const {query,close}=storage(t,directory);
  const api=program.runInNewContext({Date:{now:()=>clock*1000}})(query,randomUUID,hash,size,perform,complete);
  const update=(input=snapshot)=>api.update(JSON.stringify(input));
  const call=async(action,payload={},status=200,peer='TEST')=>{
    const answer=await new Promise(resolve=>{
      const key=randomUUID();pending.set(key,resolve);
      api.request(key,action,JSON.stringify(payload),peer);
    });
    assert.equal(answer.status,status,action);
    return answer.value;
  };
  t.after(()=>assert.equal(pending.size,0));
  return {call,update,api,close,advance:seconds=>{clock+=seconds}};
}

test('TEST projection, status, filing, marks, revisions, assistant isolation and device preferences',async t=>{
  const {call,update}=fixture(t);
  await call('inbox',{},428);
  update();
  const inbox=await call('inbox'),status=await call('status');
  assert.equal(status.version,inbox.version);
  assert.equal(status.total,2);
  assert(!JSON.stringify(inbox).includes('not public'));
  assert.equal(inbox.choices[0].autoFlag,'payment');
  assert.equal(inbox.items[0].category,'finance');
  assert.equal(inbox.items[0].protected,true);
  assert.deepEqual(inbox.capabilities,{read:true,send:true,drafts:true});
  assert.deepEqual(await call('preferences'),{ai:false});
  assert.deepEqual(await call('settings'),{ai:false,cleanup:false,available:false});
  await call('settings',{ai:true,cleanup:true},403);
  await call('suggest',{id},403);
  await call('category',{id,rev:0,category:'personal'});
  await call('category',{id,rev:0,category:'travel'},409);
  await call('prediction',{id:other,rev:0,category:'warm'});
  await call('prediction',{id:other,rev:1,category:'travel'},409);
  await call('replyState',{id,rev:0,state:'open'});
  await call('mark',{id,rev:0,state:'read'});
  await call('delivery',{revision:0,category:'finance.receipts',filterOnly:true});
  await call('display',{revision:0,seasonal:false,markOpened:false});
  await call('flagging',{revision:0,enabled:false});
  await call('senderPreference',{revision:0,account});
  assert.match((await call('brief')).text,/1 unread in Inbox · 1 awaiting a reply/);
  const changed=await call('inbox');
  assert.notEqual(status.version,changed.version);
  assert.equal(changed.items[0].categorySource,'manual');
  assert.equal(changed.items[1].categorySource,'ai');
  assert.equal(changed.display.markOpened,false);
  assert.equal(changed.flagging.enabled,false);
  assert.equal(changed.senderPreference.account,account);
  assert.deepEqual(changed.delivery.filterOnly,['finance.receipts']);
  await call('choice',{id,rev:1,star:false,done:true,later:0,keep:false});
  await call('undo',{id,rev:1},409);
  await call('undo',{id,rev:2});
  assert.equal((await call('inbox')).choices[0].star,1);
});

test('TEST opt-in cleanup and undo are local and preserve important mail',async t=>{
  const {call,update}=fixture(t);
  const old={...row,time:time-40*86400,old:true,unread:false,routine:true,subject:'Flash sale',snippet:'Save 25% today.'};
  const input={...snapshot,items:[old]};
  update(input);
  assert.deepEqual(await call('history'),[]);
  await call('settings',{ai:false,cleanup:true});
  update(input);
  assert.equal((await call('history'))[0].id,id);
  await call('undo',{id,rev:1});
  update(input);
  assert.deepEqual(await call('history'),[]);
});

test('TEST cold, expired and malformed snapshots, restricted actions and body limits',async t=>{
  const {call,update}=fixture(t);
  for(const invalid of [{senders:null},{generation:-1},{richSenders:[other]},
    {senders:[account,account]},{items:[row,row]},{accounts:[]}]){
    assert.throws(()=>update({...snapshot,...invalid}));
  }
  await call('status',{},428);
  update({...snapshot,at:time-90000,indexTime:time-90000});
  await call('status',{},503);
  update({...snapshot,at:time-4000,indexTime:time-4000});
  await call('status');
  await call('choice',{},503);
  update({...snapshot,indexTime:time-4000});
  await call('review',{},503);
  update({...snapshot,senders:[],richSenders:[]});
  assert.equal((await call('inbox')).capabilities.send,false);
  await call('save',draft(),400);
  for(const key of ['send','connectGoogle','connectIMAP','disconnect','exec','update','beginChange','constructor']){
    await call(key,{},404);
  }
  await call('choice',[],400);
  await call('status',{},400,'');
  await call('message',{part:'0'.repeat(1025)},413);
  await call('message',{id},503);
});

test('TEST an offline account owns its drafts and files without send access',async t=>{
  let invoked=false;
  const {call,update,advance}=fixture(t,async()=>{invoked=true;return true});
  const original=draft();
  update();
  const saved=await call('save',original);
  const proof={id:saved.id,rev:saved.rev};
  advance(3600);
  const data=await call('inbox');
  assert.equal(data.capabilities.send,false);
  assert.deepEqual(data.draftAccounts,[account]);
  assert.deepEqual(data.senders,[]);
  await call('review',proof,503);
  advance(90000);
  assert.equal((await call('drafts'))[0].id,original.id);
  assert.equal((await call('draftFile',{...proof,file:saved.attachments[0].id})).base64,'AAH/');
  const later=time+93600;
  const empty={...snapshot,offline:true,at:later,indexTime:later,
    senders:[],richSenders:[],draftAccounts:[account],items:[]};
  update(empty);
  const next=await call('save',{...original,...proof,text:'TEST saved while offline'});
  await call('review',{id:next.id,rev:next.rev},503);
  assert.equal((await call('drafts'))[0].text,'TEST saved while offline');
  assert.throws(()=>update({...empty,senders:[account]}));
  assert.throws(()=>update({...empty,draftAccounts:[other]}));
  assert.throws(()=>update({...empty,items:[row]}));
  await call('message',{id},404);
  assert.equal(invoked,false);
});

test('TEST concurrent reads are bounded and a device change drops in-flight data and approvals',async t=>{
  let release;
  const barrier=new Promise(r=>release=r);
  const {call,update,api}=fixture(t,async(op,key,part)=>{
    if(part)return {name:'TEST.txt',base64:'YWJj'};
    await barrier;
    return {text:'TEST response',to:[address],cc:[],replyTo:'reply@example.test',hidden:'TEST private'};
  });
  update();
  const body=draft();
  await call('save',body);
  const {token}=await call('review',{id:body.id,rev:1});
  const part=await call('message',{id,part:'1'});
  assert.deepEqual(part,{name:'TEST.txt',base64:'YWJj'});
  const reads=Array.from({length:4},()=>call('message',{id},409));
  await call('message',{id},429);
  assert.equal(api.beginChange(),true);
  assert.equal(api.beginChange(),false);
  await call('status',{},409);
  assert.throws(()=>update());
  api.endChange();
  await call('inbox',{},428);
  update();
  release();
  assert.deepEqual(await Promise.all(reads),[{},{},{},{}]);
  await call('submit',{token,confirm:'send-once'},409);
  const read=await call('message',{id});
  assert.deepEqual(read.to,[address]);
  assert.equal(read.hidden,undefined);
});

test('TEST sender generation, binary files, exact approval, overlapping send lock and durable no-replay',async t=>{
  let release;
  const wire=[],barrier=new Promise(r=>release=r);
  const {call,update,api}=fixture(t,async(...args)=>{wire.push(args);await barrier;return true});
  update();
  const body=draft(),saved=await call('save',body);
  assert.equal(saved.attachments[0].size,3);
  assert.equal(saved.attachments[1].size,0);
  const proof={id:body.id,rev:1};
  await call('save',body,409);
  await call('save',{...draft(),attachments:[{...body.attachments[0],base64:'bad'}]},400);
  const file=await call('draftFile',{...proof,file:saved.attachments[0].id});
  assert.equal(file.base64,body.attachments[0].base64);
  const prior=await call('review',proof);
  update({...snapshot,generation:2});
  await call('submit',{token:prior.token,confirm:'send-once'},409);
  const receipt=await call('review',proof),confirm={token:receipt.token,confirm:'send-once'};
  assert.deepEqual(receipt.body.attachments,saved.attachments);
  await call('submit',confirm,409,'TEST-other');
  await call('submit',{token:receipt.token,confirm:'no'},400);
  const sending=call('submit',confirm);
  assert.equal(api.beginChange(),false);
  await call('submit',confirm,409);
  release();
  assert.deepEqual(await sending,{state:'accepted'});
  assert.equal(wire.length,1);
  assert.equal(wire[0][0],'send');
  assert.equal(wire[0][1],account);
  assert.equal(wire[0][2].replyId,id);
  assert.deepEqual(wire[0][2].attachments,body.attachments);
  assert.deepEqual(await call('drafts'),[]);
  await call('draftFile',{...proof,file:saved.attachments[0].id},409);
});

test('TEST unacceptable MIME fields keep the draft editable before any reservation',async t=>{
  let calls = 0;
  const {call,update}=fixture(t,async()=>{calls++;return true});
  update();
  for(const char of ['\u200B','\u2060','\uFEFF','\u00ad']){
    for(const field of ['name','subject']){
      const body=draft();
      delete body.replyId;
      if(field==='name')body.attachments[0].name='plan'+char+'.bin';
      else body.subject='TEST'+char+'subject';
      await call('save',body);
      await call('review',{id:body.id,rev:1},422);
      const fixed=await call('save',{...body,rev:1,subject:'TEST 👩‍💻',attachments:[]});
      assert.equal(fixed.rev,2);
      assert.ok((await call('review',{id:body.id,rev:2})).token);
    }
  }
  assert.equal(calls,0);
  assert.ok((await call('drafts')).every(d=>d.state==='draft'));
});

test('TEST unconfirmed submission does not replay or expose provider errors',async t=>{
  let sends=0;
  const {call,update}=fixture(t,async()=>{sends++;throw Error('TEST sensitive')});
  update();
  const body=draft();
  const proof=await call('save',body);
  const {token}=await call('review',proof);
  assert.deepEqual(await call('submit',{token,confirm:'send-once'}),{state:'unconfirmed'});
  await call('submit',{token,confirm:'send-once'},409);
  await call('review',proof,409);
  assert.equal(sends,1);
});

test('TEST expiry, edit after review, revoked scope and duplicate content cannot trigger a second send',async t=>{
  let sends=0;
  const {call,update,advance}=fixture(t,async()=>{sends++;return true});
  update();
  const body=draft();
  const proof=await call('save',body);
  const review=async p=>({token:(await call('review',p)).token,confirm:'send-once'});
  const expired=await review(proof);
  advance(180);
  await call('submit',expired,409);
  const outdated=await review(proof);
  const next=await call('save',{...body,rev:1,text:'TEST updated'});
  await call('submit',outdated,409);
  const revoked=await review(next);
  update({...snapshot,senders:[],richSenders:[]});
  await call('submit',revoked,409);
  update();
  assert.equal(sends,0);
  await call('submit',await review(next));
  const duplicate=await call('save',{...draft(),text:'TEST updated'});
  await call('submit',await review(duplicate),409);
  assert.equal(sends,1);
});

test('TEST reopening SQLite restores drafts, files, marks and manual flags without reusing an approval',async t=>{
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'TEST-device-engine-'));
  const first=fixture(t,undefined,dir);
  first.update();
  await first.call('mark',{id,rev:0,state:'read'});
  await first.call('choice',{id,rev:1,star:false,done:false,later:0});
  await first.call('choice',{id,rev:2,star:true,done:false,later:0});
  const draftBody=draft();
  const saved=await first.call('save',draftBody);
  const {token}=await first.call('review',saved);
  first.close();
  const second=fixture(t,undefined,dir);
  t.after(()=>{second.close();fs.rmSync(dir,{recursive:true,force:true})});
  await second.call('inbox',{},428);
  second.update();
  await second.call('submit',{token,confirm:'send-once'},409);
  const {choices,marks}=await second.call('inbox');
  assert.equal(choices[0].rev,3);
  assert.equal(choices[0].star,1);
  assert.equal(choices[0].autoFlag,undefined);
  assert.equal(marks[0].state,'read');
  assert.equal((await second.call('drafts'))[0].text,draftBody.text);
  const file=await second.call('draftFile',{id:saved.id,rev:saved.rev,file:saved.attachments[0].id});
  assert.equal(file.base64,draftBody.attachments[0].base64);
});

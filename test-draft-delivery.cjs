'use strict';
// TEST only. SQLite lives in memory and the sole transport records its arguments.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash,randomUUID}=require('node:crypto');
const {mail}=require('./mail.cjs');

const owner={id:'a'.repeat(32),address:'owner@example.test'};
const other={id:'b'.repeat(32),address:'other@example.test'};
const parent={id:'c'.repeat(32),account:owner.id,subject:'TEST proofs',header:'proofs@example.test'};
const body={from:owner.address,to:['design@example.test'],cc:['copy@example.test'],bcc:[],
  subject:'Re: '+parent.subject,text:'TEST revised proofs',replyId:parent.id};
const files=[
  {name:'TEST proof.bin',type:'application/octet-stream',base64:Buffer.from([0,255,128,4]).toString('base64')},
  {name:'TEST résumé.txt',type:'text/plain',base64:Buffer.from('TEST ✓').toString('base64')}
];
const draft=()=>({...body,id:randomUUID(),rev:0,attachments:structuredClone(files)});
const refs=saved=>saved.attachments.map(({id})=>({id}));
const claim=({token})=>({token,confirm:'send-once'});

function fixture(t){
  const sent=[];
  const app=mail(':memory:',{send:async(message,sender)=>{sent.push({message,sender});return true}});
  t.after(()=>app.close());
  const source={accounts:[owner,other],items:[parent],senders:[owner.id,other.id],richSenders:[owner.id],generation:1};
  return {sent,async call(action,input,status=200,changes={},elapsed=0){
    const result=await app.dispatch(action,input,{...source,...changes},'TEST device',1000+elapsed);
    assert.equal(result.status,status,action);
    return result.value;
  }};
}

test('TEST review shows metadata only and one confirmation sends the exact threaded envelope',async t=>{
  const {call,sent}=fixture(t);
  const first=await call('save',draft());
  const [reopened]=await call('drafts',{});
  assert.deepEqual(reopened,{...body,...first,state:'draft'});
  const saved=await call('save',{...reopened,attachments:refs(reopened)});
  assert.deepEqual(saved,{...first,rev:2,replyId:parent.id});
  const metadata=files.map(({name,type,base64},i)=>{
    const bytes=Buffer.from(base64,'base64');
    return {id:saved.attachments[i].id,name,type,size:bytes.length,digest:createHash('sha256').update(bytes).digest('hex')};
  });
  assert.deepEqual(saved.attachments,metadata);
  const review=await call('review',{id:saved.id,rev:saved.rev});
  assert.deepEqual(review.body,{...body,attachments:metadata});
  const approval=claim(review);
  review.body.attachments.reverse();
  review.body.replyId='';
  await call('submit',{token:approval.token},400);
  assert.deepEqual(sent,[]);
  assert.deepEqual(await call('submit',approval),{state:'accepted'});
  await call('submit',approval,409);
  await call('draftFile',{...saved,file:metadata[0].id},409);
  assert.deepEqual(await call('drafts',{}),[]);
  assert.deepEqual(sent,[{sender:owner.id,message:{...body,attachments:files}}]);
});

test('TEST file handles stay with their draft and old clients cannot implicitly remove files',async t=>{
  const {call,sent}=fixture(t);
  const a=await call('save',draft()),b=await call('save',draft());
  const file=a.attachments[0].id;
  assert.notEqual(file,b.attachments[0].id);
  await call('draftFile',{...b,file},404);
  await call('save',{...body,...b,attachments:refs(a)},400);
  await call('save',{...body,id:a.id,rev:a.rev},400);
  const retained=await call('draftFile',{...a,file});
  assert.deepEqual(retained,{name:files[0].name,base64:files[0].base64});
  const first=await call('review',a),second=await call('review',b);
  const revised=await call('save',{...body,...a,attachments:refs(a).slice(1)});
  await call('draftFile',{...a,file},409);
  await call('draftFile',{...revised,file},404);
  await call('submit',claim(first),409);
  assert.deepEqual(sent,[]);
  assert.deepEqual(await call('submit',claim(second)),{state:'accepted'});
  assert.deepEqual((await call('review',revised)).body.attachments,a.attachments.slice(1));
  assert.deepEqual(sent,[{sender:owner.id,message:{...body,attachments:files}}]);
});

test('TEST parent and sender must remain available and correct through confirmation',async t=>{
  const {call,sent}=fixture(t);
  const plain={richSenders:[]};
  await call('save',{...draft(),replyId:''},400,plain);
  await call('save',{...draft(),attachments:[]},400,plain);
  await call('save',{...draft(),replyId:'d'.repeat(32)},400);
  await call('save',{...draft(),subject:'TEST different thread'},400);
  await call('save',{...draft(),from:other.address},400,{richSenders:[other.id]});
  const saved=await call('save',draft());
  for(const changed of [plain,{items:[]},{items:[{...parent,account:other.id}]},
    {items:[{...parent,subject:'TEST renamed'}]},{items:[{...parent,header:''}]}]){
    await call('review',saved,409,changed);
    await call('submit',claim(await call('review',saved)),409,changed);
  }
  const stale=claim(await call('review',saved));
  await call('submit',stale,409,{items:[{...parent,header:'replacement@example.test'}]});
  await call('submit',stale,409);
  await call('submit',claim(await call('review',saved)),409,{generation:2});
  await call('submit',claim(await call('review',saved)),409,{},180);
  assert.deepEqual(sent,[]);
});

test('TEST identical reviewed copies cannot dispatch twice with different file handles',async t=>{
  const {call,sent}=fixture(t);
  const a=await call('review',await call('save',draft()));
  const b=await call('review',await call('save',draft()));
  assert.deepEqual(await call('submit',claim(a)),{state:'accepted'});
  await call('submit',claim(b),409);
  assert.equal(sent.length,1);
});

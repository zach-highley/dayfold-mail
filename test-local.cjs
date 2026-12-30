'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {start}=require('./server.cjs');
test('TEST integrated local server, restrictions and failed refresh',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dayfold-test-'));
 const now=Math.floor(Date.now()/1000),id='1'.repeat(32);
 const account={id,address:'example@example.test',provider:'TEST'};
 const source={at:now,indexTime:now,accounts:[account],senders:[],items:[]};
 const link={sync:async()=>source,read:async()=>{},close:()=>{},send:async()=>{throw Error('TEST')}};
 const app=await start(link,root,0);
 try{
  const headers={'X-Inbox':'1'};
  for(const method of ['GET','HEAD']){
   const response=await fetch(app.origin,{method});
   assert.equal(response.status,200);
   assert.equal(response.headers.get('x-dayfold-protocol'),'1');
   assert.match(response.headers.get('content-type'),/^text\/html/);
   assert.equal((await response.text()).length===0,method==='HEAD');
  }
  const other=await fetch(app.origin,{method:'HEAD',headers:{origin:'https://not-allowed.example.test'}});
  assert.equal(other.status,403);
  assert.equal(other.headers.get('x-dayfold-protocol'),null);
  const url=app.origin+'/api/inbox';
  assert.equal((await fetch(url)).status,403);
  assert.equal((await fetch(url,{headers:{...headers,origin:'https://example.test'}})).status,403);
  const view=await (await fetch(url,{headers})).json();
  assert.deepEqual(view.accounts,[account]);assert.deepEqual(view.senders,[]);
  link.sync=async()=>({...source,accounts:[]});
  await assert.rejects(app.refresh);
  assert.deepEqual((await (await fetch(url,{headers})).json()).accounts,[account]);
  assert.equal(fs.statSync(path.join(root,'inbox.json')).mode&0o777,0o600);
 }finally{app.close();fs.rmSync(root,{recursive:true,force:true})}
});

test('TEST shared delivery, marks, replies and themes survive restart without provider writes',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'TEST-dayfold-flow-'));
 const at=Math.floor(Date.now()/1000),id='a'.repeat(32),account='1'.repeat(32);
 const row={id,account,sender:'sender@example.test',subject:'Receipt for your order',snippet:'TEST Purchase',
  time:at-15,unread:true,old:false,flagged:false,important:false,priority:false,routine:false,
  header:'test@example.test',name:'TEST sender',reason:''};
 const source={at,indexTime:at,accounts:[{id:account,address:'owner@example.test',provider:'TEST'}],
  senders:[account],items:[row]};
 const link={sync:async()=>source,read:async()=>{throw Error('TEST body called')},close:()=>{},
  send:async()=>{throw Error('TEST send called')}};
 let app=await start(link,root,0);
 const request=async(path,payload,status=200)=>{
  const headers={'X-Inbox':'1',Origin:app.origin,'Content-Type':'application/json'};
  const result=await fetch(app.origin+'/api/'+path,{headers,method:payload?'POST':'GET',
    body:payload?JSON.stringify(payload):undefined});
  assert.equal(result.status,status,path);
  return result.json();
 };
 try{
  const initial=await request('inbox');
  assert.deepEqual(initial.richSenders,[account]);
  assert.equal(initial.items[0].subfilter,'receipts');
  assert.deepEqual(initial.marks,[]);
  assert.deepEqual(initial.display,{revision:0,markOpened:true,seasonal:true});
  assert.deepEqual(await request('display',{}),initial.display);
  const hidden=await request('delivery',{revision:0,category:'finance.receipts',filterOnly:true});
  assert.deepEqual(hidden,{revision:1,filterOnly:['finance.receipts']});
  assert.notEqual((await request('status')).version,initial.version);
  const mark=await request('mark',{id,rev:0,state:'read',automatic:true});
  await request('mark',{id,rev:0,state:'unread'},409);
  const prefs=await request('display',{...initial.display,seasonal:false});
  await request('display',initial.display,409);
  await request('replyState',{id,rev:0,state:'open'});
  await request('replyState',{id,rev:0,state:'cleared'},409);
  app.close();app=await start(link,root,0);
  const saved=await request('inbox');
  assert.deepEqual(saved.display,prefs);assert.deepEqual(saved.delivery,hidden);
  assert.deepEqual(saved.marks,[mark]);
  assert.equal(saved.items[0].needsReply,true);
  assert.equal(saved.items[0].replyRev,1);
  const brief=require('./brief.cjs').readBrief(root);
  assert.equal(brief.needsReply,1);assert.equal(brief.inbox,1);
  assert.equal(brief.focus,1);assert.equal(brief.unread,0);
  assert.equal(brief.filteredOnly,0);
  await request('replyState',{id,rev:1,state:'auto'});
  assert.equal(require('./brief.cjs').readBrief(root).filteredOnly,1);
  for(const file of ['reader.js','filters.css','reading.js','seasons.css','seasons.js','inbox-policy.js','compose-files.js']){
   const r=await fetch(app.origin+'/'+file);
   assert.equal(r.status,200);
   assert.match(r.headers.get('content-security-policy'),/img-src 'self' blob: https:/);
   assert((await r.text()).length>60);
  }
  assert.equal(row.unread,true);
  assert.equal(Object.hasOwn(row,'category'),false);
 }finally{app.close();fs.rmSync(root,{recursive:true,force:true})}
});

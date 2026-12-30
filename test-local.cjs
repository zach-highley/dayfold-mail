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
  assert.equal((await fetch(app.origin)).status,200);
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

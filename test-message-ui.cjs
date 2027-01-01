'use strict';
// TEST only. No real account, network, picture or message. Requests complete
// in a chosen order, including after navigation, reconnect and mobile Back.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const engine=process.env.ENGINE||'chromium',origin='https://reader.example.test';
const at=Math.floor(Date.now()/1000);
const id=i=>String(i+1).padStart(32,'0');
const owner={id:'a'.repeat(32),provider:'TEST',address:'demo@example.test'};
const rows=Array.from({length:13},(_,i)=>({
 id:id(i),account:owner.id,time:at-60*i,header:'id'+i+'@example.test',sender:'test@example.test',
 subject:'TEST · Print proof '+i,name:'TEST Studio',snippet:'Preview '+i+' https://example.test/partial',
 unread:true,categorySource:'rules',category:'updates',reason:'',needsReply:false
}));
const files=new Set(fs.readdirSync(path.join(__dirname,'public')));

async function fixture(browser,phone){
 const p=await browser.newPage({viewport:phone?{width:390,height:844}:{width:1370,height:850},
  reducedMotion:'reduce',serviceWorkers:'block',colorScheme:phone?'dark':'light'});
 p.setDefaultTimeout(6500);
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',route=>{
  const url=new URL(route.request().url()),file=url.pathname==='/'?'index.html':url.pathname.slice(1);
  if(url.origin!==origin||!files.has(file)){errors.push('Unexpected external request');return route.abort()}
  return route.fulfill({path:path.join(__dirname,'public',file)});
 });
 await p.addInitScript(({account,items,stamp})=>{
  const inbox={accounts:[account],items,at:stamp,indexTime:stamp,version:'TEST',choices:[],
   delivery:{revision:0,filterOnly:[]},display:{markOpened:true,seasonal:false},
   capabilities:{read:true,drafts:true,pictures:true},reconnectAccounts:[]};
  const calls=[],pictures=[],marks=[],gates=new Map();
  const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json'}});
  const original=i=>({text:'Plain text '+i,attachments:[],cids:{},to:[account.address],cc:[],
   replyTo:'proof'+i+'@example.test',html:'<p>Full proof '+i+'</p><b>Ready for pickup</b>'});
  const test=window.fiction={inbox,calls,pictures,marks,original,hold:new Set(),respond(i,body=original(i),status=200){
   const done=gates.get(i);if(!done)throw Error('No pending TEST body '+i);
   gates.delete(i);test.hold.delete(i);done(json(body,status));
  }};
  window.fetch=async (url,opts={})=>{
   if(url==='/api/status'||url==='/api/inbox')return json(inbox);
   if(url==='/api/message'){
    const input=JSON.parse(opts.body),i=items.findIndex(r=>r.id===input.id);
    if(input.picture){pictures.push(i);return json({},404)}
    if(input.part||i<0)throw Error('Unexpected TEST read');
    calls.push(i);
    if(test.hold.has(i)){
     if(gates.has(i))throw Error('Duplicate in-flight read');
     return new Promise(resolve=>gates.set(i,resolve));
    }
    return json(original(i));
   }
   if(url==='/api/mark'){marks.push(JSON.parse(opts.body).id);return json({},403)}
   return json({available:false,ai:false,cleanup:false});
  };
 },{account:owner,items:rows,stamp:at});
 await p.goto(origin);
 await p.waitForSelector('.row');
 return {p,errors,choose:i=>p.locator('.row').nth(i).click(),calls:()=>p.evaluate(()=>fiction.calls),
  settle:i=>p.waitForFunction(i=>document.querySelector('.mail-original')?.shadowRoot?.textContent.includes('Full proof '+i),i)};
}

async function readingTest(browser){
 const {p,choose,calls,settle,errors}=await fixture(browser,false);
 try{
  await settle(0);
  await p.evaluate(()=>fiction.hold.add(1));
  const before=await p.evaluate(()=>{
   const row=document.querySelectorAll('.row')[1];row.click();
   return [fiction.calls.slice(),document.querySelector('.preview').textContent,
    document.querySelector('.preview button,a.message-url')===null,document.querySelector('#reply').disabled,
    document.querySelector('#messageState').textContent,document.querySelector('.preview').getBoundingClientRect().top];
  });
  assert.deepEqual(before.slice(0,5),[[0,1],'Preview 1 example.test',true,true,'']);
  await p.waitForSelector('.retrieving>span');
  assert.equal(await p.locator('.preview').evaluate(el=>el.getBoundingClientRect().top),before[5]);
  assert.equal(await p.getAttribute('.preview','aria-busy'),'true');
  if(process.env.TEST_DIR)await p.screenshot({path:path.join(process.env.TEST_DIR,engine+'-preview.png')});
  await choose(2);await settle(2);
  await choose(1);assert.deepEqual(await calls(),[0,1,2]);
  await p.evaluate(()=>fiction.respond(1));await settle(1);
  const cached=await p.evaluate(()=>{
   document.querySelectorAll('.row')[2].click();
   return [document.querySelector('.mail-original')?.shadowRoot?.textContent.includes('Full proof 2'),
    document.querySelector('#messageState').textContent,document.querySelector('#reply').disabled];
  });
  assert.deepEqual(cached,[true,'',false]);
  assert.deepEqual(await calls(),[0,1,2]);
  await p.click('.mail-view-switch');assert.equal(await p.textContent('.preview'),'Plain text 2');
  await choose(1);await settle(1);await choose(2);await settle(2);
  assert.deepEqual(await calls(),[0,1,2]);
  await p.click('#reply');await p.waitForSelector('#to');
  assert.equal(await p.inputValue('#to'),'proof2@example.test');
  assert.deepEqual(errors,[]);
 }finally{await p.close()}
}

async function races(browser){
 const {p,choose,calls,settle,errors}=await fixture(browser,false);
 try{
  await settle(0);
  await p.evaluate(()=>{
   fiction.hold=new Set([1,2]);for(const i of [1,2,3,4,5,6])document.querySelectorAll('.row')[i].click();
  });
  assert.deepEqual(await calls(),[0,1,2]);
  await p.evaluate(()=>fiction.respond(2));await settle(6);
  await p.evaluate(()=>fiction.respond(1,{...fiction.original(1),html:'<img src="https://cdn.example.test/logo.png">'}));
  await settle(6);assert.deepEqual(await calls(),[0,1,2,6]);
  assert.deepEqual(await p.evaluate(()=>fiction.pictures),[]);
  await choose(0);await settle(0);
  await p.evaluate(async()=>{fiction.inbox.items[6].header='changed@example.test';await load(true)});
  await choose(6);await settle(6);assert.equal((await calls()).filter(n=>n===6).length,2);
  await p.evaluate(async()=>{fiction.inbox.reconnectAccounts=[fiction.inbox.accounts[0].id];await load(true)});
  assert.equal(await p.locator('.mail-original').count(),0);
  await choose(0);assert.equal(await p.locator('.mail-original').count(),0);
  assert.deepEqual(await calls(),[0,1,2,6,6]);
  await p.evaluate(async()=>{fiction.inbox.reconnectAccounts=[];await load(true)});
  await settle(0);
  assert.equal((await calls()).filter(n=>n===0).length,2);
  await p.evaluate(()=>{fiction.hold.add(7);document.querySelectorAll('.row')[7].click();fiction.respond(7,{},503)});
  await p.click('#retryMessage');await settle(7);
  assert.equal((await calls()).filter(n=>n===7).length,2);
  assert.deepEqual(errors,[]);
 }finally{await p.close()}
}

async function smallScreen(browser){
 const {p,choose,calls,settle,errors}=await fixture(browser,true);
 try{
  assert.deepEqual(await calls(),[]);
  await p.evaluate(()=>fiction.hold.add(1));await choose(1);await p.click('#back');
  await p.evaluate(()=>fiction.respond(1,{...fiction.original(1),
    html:'<p>Full proof 1</p><img width="250" height="200" src="https://cdn.example.test/test.jpg">'}));
  await p.waitForTimeout(300);
  assert.deepEqual(await p.evaluate(()=>[fiction.pictures,fiction.marks]),[[],[]]);
  await choose(1);await settle(1);
  await p.click('#back');await choose(1);await settle(1);
  assert.deepEqual(await calls(),[1,1]);
  await p.click('#back');
  await p.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  await choose(1);await settle(1);assert.deepEqual(await calls(),[1,1,1]);
  await p.click('#back');await p.evaluate(async()=>{fiction.inbox.at++;await load(true)});
  await choose(1);await settle(1);assert.deepEqual(await calls(),[1,1,1,1]);
  assert.deepEqual(errors,[]);
 }finally{await p.close()}
}

async function limits(browser){
 const {p,choose,calls,settle,errors}=await fixture(browser,false);
 try{
  await settle(0);
  for(let i=1;i<=9;i++){await choose(i);await settle(i)}
  await choose(1);await settle(1);
  assert.equal((await calls()).length,10);
  await choose(0);await settle(0);
  assert.equal((await calls()).length,11);
  await p.evaluate(()=>{const start=Date.now();Date.now=()=>start+120001});
  await choose(1);await settle(1);
  assert.equal((await calls()).length,12);
  await p.evaluate(()=>{
   fiction.hold.add(2);document.querySelectorAll('.row')[2].click();
   fiction.respond(2,{...fiction.original(2),text:'T'.repeat(2*1024*1024)});
  });
  await settle(2);await choose(1);await settle(1);await choose(2);await settle(2);
  assert.deepEqual((await calls()).slice(10),[0,1,2,2]);
  assert.deepEqual(errors,[]);
 }finally{await p.close()}
}

async function background(browser){
 const {p,choose,calls,settle,errors}=await fixture(browser,false);
 try{
  await settle(0);
  await p.evaluate(()=>{
   fiction.hold.add(1);document.querySelectorAll('.row')[1].click();
   Object.defineProperty(document,'hidden',{configurable:true,value:true});
   document.dispatchEvent(new Event('visibilitychange'));
   fiction.respond(1);
  });
  await p.waitForTimeout(60);
  assert.equal(await p.locator('.mail-original').count(),0);
  await p.evaluate(()=>{
   delete document.hidden;
   document.dispatchEvent(new Event('visibilitychange'));
   // A deliberate click on the row selected during resume should start it now.
   document.querySelectorAll('.row')[1].click();
   if(fiction.calls.length!==3)throw Error('Explicit selection was delayed');
  });
  await settle(1);await choose(0);await settle(0);
  assert.deepEqual(await calls(),[0,1,1,0]);
  assert.deepEqual(errors,[]);
 }finally{await p.close()}
}

(async()=>{
 const browser=await require('playwright')[engine].launch();
 try{
  for(const test of [readingTest,races,smallScreen,limits,background]){
   await test(browser);
   console.log('TEST',engine,test.name,'passed');
  }
 }
 finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});

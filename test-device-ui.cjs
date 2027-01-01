'use strict';
// TEST. Bundled assets only, synthetic local mail, no provider or HTTP API.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {mail}=require('./mail.cjs');
const {project}=require('./sorting.cjs');
const {store}=require('./choices.cjs');
const {preferences}=require('./preferences.cjs');
const {delivery}=require('./delivery.cjs');
const engine=process.env.ENGINE||'chromium';
const script=fs.readFileSync(path.join(__dirname,'apple/Shared/Device/DeviceUI.js'),'utf8');
const assets=path.join(__dirname,'public'),files=new Set(fs.readdirSync(assets));
const origin='https://device.example.test';
const at=Math.floor(Date.now()/1000);
const owner={id:'1'.repeat(32),address:'test-owner@example.test',provider:'Google'};
const other={id:'2'.repeat(32),address:'test-work@example.test',provider:'iCloud'};
const id='a'.repeat(32),accounts=[owner,other];
const row={id,account:owner.id,time:at,name:'TEST studio',sender:'test-sender@example.test',
  subject:'TEST project',snippet:'TEST preview',reason:'',header:'fixture@example.test',unread:true,old:false,
  priority:false,flagged:false,routine:false,important:false};
const raw=Buffer.from('TEST payload'),base64=raw.toString('base64');
function host(){
  window.testExportCount=0;
  Object.defineProperty(crypto,'randomUUID',{value:undefined});
  Object.defineProperty(crypto,'subtle',{value:undefined});
  window.webkit={messageHandlers:{
    dayfoldDevice:{postMessage:async request=>{
      const reply=await window.testDevice(request);
      if(request.action==='export')window.testExportCount++;
      return reply;
    }},
    dayfoldAI:{postMessage:async()=>({value:'auto',available:false,enabled:false})}
  }};
}
async function fixture(browser,width,initial=200){
  const events=[],errors=[],exports=[];
  const state={status:initial,scope:true,failures:[],refresh:async()=>200,replyTo:row.sender};
  const choices=store(':memory:'),display=preferences(':memory:'),rules=delivery(':memory:');
  const ids=new Set([id]);
  const transport=mail(':memory:',{
    async read(a,r,part){
      if(part)return {name:'TEST.bin',base64};
      if(state.waitForRead)await state.waitForRead;
      if(state.unavailable)throw Error('TEST unavailable');
      return {text:'TEST message body',replyTo:state.replyTo,to:[a.address],cc:[],
        attachments:[{name:'TEST.bin',part:'1',size:raw.length}]};
    },
    async send(){errors.push('Unexpected send');return false}
  });
  const inbox=()=>({accounts,...state.health,items:project([row],accounts,[]),choices:choices.list(ids),at,indexTime:at,
    version:[choices.version(),display.version()].join('-'),generation:1,canPair:true,
    ...(state.scope?{senders:[owner.id],richSenders:[owner.id]}:{}),
    capabilities:transport.capabilities,display:display.read(),marks:display.marks(ids),
    flagging:choices.flagging(),senderPreference:display.senderPreference(),delivery:rules.read()});
  const p=await browser.newPage({viewport:{width,height:844},isMobile:width<=740,hasTouch:width<=740,serviceWorkers:'block'});
  p.setDefaultTimeout(4500);
  p.on('pageerror',error=>errors.push(error.message));
  await p.route('**/*',route=>{
    const url=new URL(route.request().url());
    const file=url.pathname==='/'?'index.html':url.pathname.slice(1);
    if(url.origin===origin&&files.has(file))return route.fulfill({path:path.join(assets,file)});
    errors.push('Unexpected request '+url.pathname);
    return route.abort();
  });
  await p.exposeFunction('testDevice',async({action,payload})=>{
    events.push({action,payload});
    const json=(value={},status=200)=>JSON.stringify({status,value});
    const standard=result=>json(result.value,result.status);
    switch(action){
      case 'refresh':return json({failedAccounts:state.failures},await state.refresh());
      case 'manage':return json();
      case 'inbox':return json(state.status===200?inbox():{},state.status);
      case 'status':return json({version:inbox().version},state.status);
      case 'delivery':return json(rules.read());
      case 'display':return json(display.read());
      case 'mark':return standard(display.mark(payload,ids,at));
      case 'choice':return json({},choices.set(payload,ids,at));
      case 'settings':return json({cleanup:false,ai:false,available:false});
      case 'message':case 'draftFile':case 'drafts':case 'save':case 'review':
        if(action==='review'&&state.formatProblem)return json({},422);
        return standard(await transport.dispatch(action,payload,inbox(),'TEST peer',at));
      case 'digest':return json({hex:createHash('sha256').update(Buffer.from(payload.base64,'base64')).digest('hex')});
      case 'export':exports.push(payload);return json();
      default:errors.push('Unexpected action '+action);return json({},404);
    }
  });
  await p.addInitScript({content:'('+host.toString()+')();\n'+script});
  await p.goto(origin);
  await p.waitForSelector(initial===200?'.row':'#connectAccount');
  const count=key=>events.filter(e=>e.action===key).length;
  const changed=()=>p.evaluate(()=>dayfoldDevice.changed());
  const idle=()=>p.waitForFunction(()=>!loading&&!busy&&!deviceRefreshing);
  async function settings(section){
    if(await p.isVisible('#back'))await p.click('#back');
    if(await p.isVisible('#menu'))await p.click('#menu');
    await p.click('#settings');
    if(await p.isVisible('#'+section))await p.click('#'+section);
  }
  async function finish(){
    assert.deepEqual(errors,[]);
    for(const e of events.filter(e=>['status','inbox','refresh','manage'].includes(e.action)))assert.deepEqual(e.payload,{});
    assert(!events.some(e=>e.action==='submit'));
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    await p.close();
    transport.close();choices.close();display.close();rules.close();
  }
  return {p,state,events,exports,changed,count,idle,settings,finish};
}
async function handoff(browser,status){
  const {p,state,count,changed,finish}=await fixture(browser,375,status);
  assert.match(await p.textContent('.welcome h2'),status===428?/Connect/:/Couldn’t load/);
  await p.click('#connectAccount');
  await p.waitForFunction(()=>!document.getElementById('connectAccount').disabled);
  assert.equal(count('manage'),1);
  assert.equal(count('refresh'),0);
  state.status=200;
  if(status===428)await changed();else await p.click('#retryMail');
  await p.waitForSelector('.row');
  assert.equal(count('refresh'),status===428?0:1);
  await p.evaluate(()=>{delete window.webkit.messageHandlers.dayfoldDevice});
  await p.click('#sync');await p.waitForSelector('#warning:visible');
  assert.equal(await p.locator('.row').count(),1);
  await finish();
}
async function refresh(browser,width){
  const {p,state,changed,count,idle,settings,finish}=await fixture(browser,width);
  await p.evaluate(()=>load());await p.evaluate(()=>load(true));
  assert(count('status')>0);
  assert.equal(count('refresh'),0);
  let release;
  const wait=new Promise(resolve=>release=resolve);
  state.refresh=()=>wait;
  await p.click('#sync');
  assert.equal(await p.isDisabled('#sync'),true);
  await p.evaluate(()=>getMail());
  assert.equal(await p.locator('.row').count(),1);
  release(503);await idle();
  await p.waitForSelector('#warning:visible');
  await p.evaluate(()=>load());
  assert.equal(await p.isVisible('#warning'),true);
  assert.equal(count('refresh'),1);
  if(await p.isVisible('#menu'))await p.click('#menu');
  await p.click('#drafts');await p.waitForSelector('#dialog[open]');
  assert.match(await p.textContent('#dialog'),/Drafts on this device/);
  await p.click('#dismiss');
  if(await p.isVisible('#closeMenu'))await p.click('#closeMenu');
  state.failures=[other.id];state.refresh=async()=>200;
  await p.click('#sync');await idle();
  assert.match(await p.textContent('#warning'),/Some accounts/);
  await settings('connections');
  await p.waitForSelector('#dialog [data-manage]');
  const panel=await p.textContent('#dialog');
  assert.match(panel,/50 for Gmail and 200/);
  assert.match(panel,/iCloud · Couldn’t refresh/);
  assert.doesNotMatch(panel,/Google · Couldn’t refresh|server|credentials|Google Cloud/i);
  assert.equal(await p.locator('#dialog input[type=password],#serverSettings').count(),0);
  assert.equal(await p.locator('a[href="/connect"]').count(),0);
  await p.click('#dialog [data-manage]');await p.waitForSelector('#dialog',{state:'hidden'});
  // A Settings retry completes without another browser Get Mail event.
  state.health={failedAccounts:[],partialAccounts:[],reconnectAccounts:[],version:'native-retry'};
  await p.evaluate(()=>load(true));await idle();
  assert.equal(await p.isVisible('#warning'),false);
  state.health={failedAccounts:[owner.id],partialAccounts:[owner.id],reconnectAccounts:[other.id]};
  await changed();await idle();
  assert.match(await p.textContent('#warning'),/Some messages couldn’t load/);
  await settings('connections');
  await p.waitForSelector('#dialog [data-manage]');
  assert.match(await p.textContent('#dialog'),/Google · Some mail couldn’t load/);
  await p.click('#dismiss');
  state.health={failedAccounts:[other.id],reconnectAccounts:[other.id]};
  await changed();await idle();
  assert.match(await p.textContent('#warning'),/One account needs a new sign-in/);
  await settings('connections');
  await p.waitForSelector('#dialog [data-manage]');
  assert.match(await p.textContent('#dialog'),/iCloud · Sign in again/);
  await p.click('#dismiss');
  state.health={};
  await changed();await idle();
  assert.equal(await p.isVisible('#warning'),false);
  await settings('inboxSettings');await p.waitForSelector('#autoFlags');
  assert.match(await p.textContent('#dialog'),/Flags and filters apply on this device only/);
  const cleanup=await p.textContent('#dialog');
  assert.match(cleanup,/read Gmail promotions older than 30 days/);
  assert.match(cleanup,/Only recent Inbox messages/);
  assert.match(cleanup,/iCloud and other IMAP mail stay out/);
  assert.match(cleanup,/archive any message yourself/);
  assert.doesNotMatch(await p.textContent('#dialog'),/across.*devices/);
  await p.click('#dismiss');
  await settings('aiSettings');await p.waitForSelector('#ai');
  assert.match(await p.textContent('#dialog'),/Keychain/);
  assert.doesNotMatch(await p.textContent('#dialog'),/server/i);
  await p.click('#dismiss');
  await p.click('.row');await p.click('#star');await p.waitForSelector('.pinned',{state:'attached'});
  assert.equal(count('choice'),1);
  if(await p.isVisible('#back'))await p.click('#back');
  state.scope=false;await changed();await idle();
  await p.click('#compose');await p.waitForSelector('#review');
  assert.equal(await p.isDisabled('#review'),true);
  assert.equal(await p.isDisabled('#filePicker'),true);
  await finish();
}

async function replyChecks(browser){
  const {p,state,finish}=await fixture(browser,1360);
  await p.waitForSelector('#files .file');
  const reload=()=>p.evaluate(()=>{nativeAI={enabled:true,available:true};message=null;read()});
  async function blocked(){
    for(const key of ['reply','replyAll','suggest']){
      assert(await p.isDisabled('#'+key),key);
      assert.match(await p.getAttribute('#'+key,'title'),/one valid reply address/);
    }
    await p.keyboard.press('r');await p.keyboard.press('Shift+r');
    assert.equal(await p.isVisible('#dialog[open]'),false);
  }
  let release;
  state.waitForRead=new Promise(resolve=>release=resolve);
  state.unavailable=true;
  await reload();await blocked();
  release();await p.waitForSelector('#retryMessage');
  await blocked();
  state.unavailable=false;
  for(const target of [undefined,'','invalid','test-a@example.test, test-b@example.test',['test-a@example.test']]){
    state.replyTo=target;
    await reload();await p.waitForSelector('#files .file');await blocked();
  }
  state.replyTo='verified@example.test';
  await reload();await p.waitForSelector('#files .file');
  for(const key of ['reply','replyAll','suggest'])assert(await p.isEnabled('#'+key),key);
  await p.keyboard.press('r');await p.waitForSelector('#to');
  assert.equal(await p.inputValue('#to'),state.replyTo);
  await finish();
}

async function pairing(browser){
  for(const [scheme,canPair,isolated] of [['https',true,false],['https',false,false],
    ['https',true,true],['http',true,false]]){
    const site=scheme+'://server.example.test',errors=[];
    const p=await browser.newPage({viewport:{width:1320,height:860}});
    p.setDefaultTimeout(4000);
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',route=>{
      const url=new URL(route.request().url());
      const file=url.pathname==='/'?'index.html':url.pathname.slice(1);
      if(url.origin===site){
        if(files.has(file))return route.fulfill({path:path.join(assets,file)});
        if(file==='api/inbox')return route.fulfill({json:{at,indexTime:at,accounts,items:[row],
          choices:[],version:'TEST',canPair,isolated,capabilities:{read:true,drafts:true,send:false}}});
        if(file==='api/connections')return route.fulfill({json:{managed:false,isolated}});
        if(file==='api/save'){
          const draft=route.request().postDataJSON();
          return route.fulfill({json:{id:draft.id,rev:draft.rev+1}});
        }
        if(file==='api/message')return route.fulfill({json:{text:'TEST body',attachments:[]}});
        if(file==='api/preferences')return route.fulfill({json:{ai:false}});
      }
      errors.push(url.pathname);return route.abort();
    });
    await p.goto(site);
    await p.waitForSelector('#reply:enabled');
    if(scheme==='https'&&!isolated){
      await p.keyboard.press('r');await p.waitForSelector('#to');
      assert.equal(await p.inputValue('#to'),row.sender,'existing server fallback');
      await p.click('#dismiss');
    }
    await p.click('#settings');await p.waitForSelector('.connectionPanel .pref-group');
    const link=p.getByRole('link',{name:'Connect another device'});
    const enabled=scheme==='https'&&canPair&&!isolated;
    assert.equal(await link.count(),Number(enabled));
    if(enabled){
      assert.equal(await link.getAttribute('href'),'/connect');
      assert.equal(await link.getAttribute('rel'),'noopener noreferrer');
      await link.evaluate(a=>a.addEventListener('click',e=>{e.preventDefault();a.dataset.activated='1'}));
      await link.focus();await p.keyboard.press('Enter');
      assert.equal(await link.getAttribute('data-activated'),'1');
    }
    await p.close();assert.deepEqual(errors,[]);
  }
}
async function composeFiles(browser){
  const {p,state,events,exports,finish}=await fixture(browser,1360);
  await p.click('#files .file');
  await p.click('#compose');
  await p.fill('#to','test-target@example.test');
  await p.fill('#subject','TEST attachment');
  await p.fill('#text','TEST only');
  await p.setInputFiles('#filePicker',{name:'TEST.bin',mimeType:'application/octet-stream',buffer:raw});
  await p.waitForSelector('[data-download]');
  state.formatProblem=true;
  await p.fill('#subject','TEST\u200b attachment');
  await p.click('#review');await p.waitForSelector('#saveProblem:visible');
  assert.match(await p.textContent('#saveProblem'),/hidden characters.*visible message text/);
  assert.equal(await p.textContent('#composeStatus'),'Draft saved');
  assert(await p.isEditable('#subject'));
  state.formatProblem=false;
  await p.fill('#subject','TEST attachment');
  await p.click('#review');
  await p.waitForSelector('#confirm');
  const save=events.findLast(e=>e.action==='save');
  assert.match(save.payload.id,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(events.find(e=>e.action==='digest').payload.base64,base64);
  await p.click('#attachedFiles [data-download]');
  await p.waitForFunction(()=>window.testExportCount===2);
  assert.deepEqual(exports,[{name:'TEST.bin',base64},{name:'TEST.bin',base64}]);
  await finish();
}
(async()=>{
 const browser=await require('playwright')[engine].launch();
 try{
  for(const status of [428,503])await handoff(browser,status);
  for(const width of [1360,320])await refresh(browser,width);
  await replyChecks(browser);
  await pairing(browser);
  await composeFiles(browser);
  console.log('TEST '+engine+' local accounts, retry, permissions, native files, draft review and no HTTP fallback passed');
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});

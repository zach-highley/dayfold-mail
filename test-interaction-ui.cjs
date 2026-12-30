'use strict';

// TEST only. Playwright intercepts the real HTTP handler in memory. No server
// listens, no provider is contacted and the transport can only read TEST rows.
const test = require('node:test');
const assert = require('node:assert/strict');
const {Readable} = require('node:stream');
const {handler} = require('./http.cjs');
const {store} = require('./choices.cjs');
const {preferences} = require('./preferences.cjs');
const {mail} = require('./mail.cjs');
const engine = process.env.ENGINE || 'chromium';
const origin = 'https://mail.example.test';
const id = n => n.toString(16).padStart(32,'0');
const row = n => '.row[data-id="'+id(n)+'"]';
const body = n => 'TEST body '+n;

function fixture() {
  const at = Math.floor(Date.now()/1000);
  const accounts = ['a','b'].map(k=>({id:k.repeat(32),address:k+'@example.test',provider:'TEST'}));
  const examples = Array.from({length:100},(_,i)=>({
    id:id(i+1), header:'item'+i+'@example.test', account:accounts[i%2].id,
    sender:'writer@example.test', name:'TEST writer '+i, subject:'TEST subject '+i, snippet:'TEST preview',
    category:'personal', categorySource:'rules', priority:false, important:false, reason:'',
    old:false, routine:false, flagged:false, unread:false, needsReply:false, time:at-60*(i+1)
  }));
  const incoming = {...examples[0], id:id(101), header:'new@example.test', name:'TEST incoming',time:at};
  const choices = store(':memory:'), display = preferences(':memory:');
  display.change({revision:0,seasonal:false,markOpened:false},at);
  const requests = [], errors = [];
  const transport = mail(':memory:',{read:async(account,message)=>{
    const n = parseInt(message.id,16);
    requests.push(n);
    return {text:body(n), replyTo:message.sender, to:[account.address], cc:[], attachments:[]};
  }});
  let sequence=0, snapshot;
  function change(mode, target=3) {
    const items = examples.slice();
    if(mode==='insert') items.unshift(incoming);
    if(mode==='state') items[target-1]={...items[target-1],unread:true,flagged:true};
    if(mode==='remove') items.splice(target-1,1);
    if(mode==='identity') items[target-1]={...items[target-1],header:'replacement@example.test'};
    snapshot={sequence:++sequence,at,indexTime:at,accounts,items,senders:[],richSenders:[]};
  }
  change('initial');
  const serve = handler({origin, read:()=>snapshot, choices, display, mail:transport, permitted:ip=>ip==='192.0.2.2'});
  async function route(r) {
    const request=r.request(),url=new URL(request.url());
    if(url.origin!==origin || (request.method()!=='GET' && url.pathname!=='/api/message')){
      errors.push('Unexpected TEST request');
      return r.abort();
    }
    const raw=request.postData();
    const req=Object.assign(Readable.from(raw?[Buffer.from(raw)]:[],{objectMode:false}),{
      method:request.method(), url:url.pathname, socket:{remoteAddress:'192.0.2.2'},
      headers:{...await request.allHeaders(),host:url.host}
    });
    const headers={};
    const res={setHeader(k,v){headers[k]=v},writeHead(status,h){this.status=status;Object.assign(headers,h)},
      end(value){this.body=value}};
    await serve(req,res);
    if(res.status!==200) errors.push([req.url,res.status]);
    return r.fulfill({status:res.status,headers,body:res.body});
  }
  return {route, change, requests, errors, incoming,
    close(){for(const service of [transport,display,choices])service.close()}};
}

async function openPage(browser,f,phone) {
  const p=await browser.newPage({viewport:phone?{width:390,height:844}:{width:1440,height:900},
    isMobile:phone,hasTouch:phone,serviceWorkers:'block'});
  p.setDefaultTimeout(4500);
  p.on('pageerror',e=>f.errors.push(e.message));
  await p.context().route('**/*',f.route);
  await p.addInitScript(()=>{
    window.webkit={messageHandlers:{dayfoldAI:{async postMessage({action}){
      if(action==='appearance')return {value:'auto'};
      if(action==='status')return {available:false,enabled:false};
      throw Error('Unexpected TEST model request');
    }}}};
    window.testPress=[];
    document.addEventListener('pointerdown',e=>{
      const button=e.target.closest('.row');
      if(e.isTrusted&&button)testPress.push([button.dataset.id,e.pointerType]);
    },true);
  });
  await p.goto(origin+'/');
  await p.waitForSelector(row(3));
  if(!phone)await opened(p,1);
  f.requests.length=0;
  return p;
}

async function opened(p,n) {
  await p.waitForSelector('article .preview:visible');
  await p.waitForFunction(value=>document.querySelector('article .preview')?.textContent===value,body(n));
  assert.equal(await p.getAttribute('.row.selected','data-id'),id(n));
}

async function poll(p,f,change,target) {
  // Call the app's foreground poll with a new status version. Both endpoints
  // must complete before we release the pointer or key.
  await p.waitForFunction(()=>!loading&&!busy);
  f.change(change,target);
  await Promise.all([p.waitForResponse(origin+'/api/status'),p.waitForResponse(origin+'/api/inbox'),
    p.evaluate(()=>load())]);
}

async function normal(p,phone,n) {
  await (phone?p.tap(row(n)):p.click(row(n)));
  await opened(p,n);
  assert.deepEqual(await p.evaluate(()=>testPress.at(-1)),[id(n),phone?'touch':'mouse']);
  if(phone)await p.tap('#back');
}

async function splitPress(p,f,phone,mode) {
  const box=await p.locator(row(3)).boundingBox();
  await p.mouse.move(box.x+box.width*.6,box.y+box.height*.45);
  await p.mouse.down();
  try {
    assert.deepEqual(await p.evaluate(()=>testPress.at(-1)),[id(3),'mouse']);
    await poll(p,f,mode,3);
  } finally {await p.mouse.up()}
  if(mode==='remove'||mode==='identity'){
    if(mode==='remove')await p.locator(row(3)).waitFor({state:'detached'});
    assert.equal(await p.getAttribute('.row.selected','data-id'),id(1));
    if(phone)assert(await p.isHidden('article'));
    else await opened(p,1);
    // The reader coalesces requests for 170 ms. A replacement must not be fetched.
    await p.waitForTimeout(250);
    assert.deepEqual(f.requests,[]);
  }else{
    await opened(p,3);
    assert.deepEqual(f.requests,[3]);
    if(phone)await p.tap('#back');
    if(mode==='state'){
      await p.waitForSelector(row(3)+'.unread .pinned');
      assert.equal(await p.getAttribute('#star','aria-pressed'),'true');
    }
    if(mode==='insert')await p.waitForSelector(row(101));
  }
  await normal(p,phone,2);
}

async function toolbar(p,f,mode) {
  const box=await p.locator('#more').boundingBox();
  await p.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await p.mouse.down();
  try {await poll(p,f,mode,1)} finally {await p.mouse.up()}
  if(mode==='remove'){
    await opened(p,2);
    assert.equal(await p.locator('dialog[open]').count(),0,'A replacement may not inherit the press');
    // The next deliberate press should still work.
    await p.click('#more');
  }
  await p.waitForSelector('dialog[open] #later');
  assert.equal(await p.getAttribute('.row.selected','data-id'),id(mode==='remove'?2:1));
  await p.click('#dismiss');
}

async function keyboard(p,f) {
  await p.focus(row(1));
  await p.keyboard.press('ArrowDown');
  await opened(p,2);
  await poll(p,f,'state',2);
  await p.waitForSelector(row(2)+'.unread .pinned');
  assert(await p.locator(row(2)).evaluate(b=>b===document.activeElement));
  await poll(p,f,'insert');
  assert(await p.locator(row(2)).evaluate(b=>b===document.activeElement));
  await p.keyboard.press('ArrowDown');
  await opened(p,3);
  assert(await p.locator(row(3)).evaluate(b=>b===document.activeElement));
  await p.focus(row(4));
  await p.keyboard.down('Space');
  try {await poll(p,f,'state',4)} finally {await p.keyboard.up('Space')}
  await opened(p,4);
  assert(await p.locator(row(4)).evaluate(b=>b===document.activeElement));
}

async function scrolling(p,f,phone) {
  // Page the list, settle on a deep row and refresh it. No jump to the
  // previously selected first message or reset to the first page is allowed.
  await p.locator('#rows').evaluate(el=>{el.scrollTop=el.scrollHeight});
  await p.locator(row(81)).waitFor({state:'attached'});
  await p.locator(row(81)).evaluate(el=>el.scrollIntoView({block:'center'}));
  const top=()=>p.locator('#rows').evaluate(el=>el.scrollTop);
  const before=await top();
  assert(before>0);
  await poll(p,f,'same');
  assert(Math.abs(await top()-before)<=1);
  const y=async()=> (await p.locator(row(81)).boundingBox()).y;
  const baseline=await y();
  await poll(p,f,'insert');
  assert(Math.abs(await y()-baseline)<=1,'Insertion above must keep the visible row in place');
  await normal(p,phone,81);
  assert(Math.abs(await y()-baseline)<=1,'Reader return must preserve row position');
}

async function touchDiagnostic(p,f) {
  // Playwright sends WebKit's tap atomically. Separately force a redraw
  // between its trusted touchend and fallback click. Only this diagnostic
  // simulates render timing. The split mouse cases use real status responses.
  f.change('insert');
  await p.evaluate(incoming=>{
    window.testTouch=false;
    document.addEventListener('touchend',event=>{
      if(!event.isTrusted)return;
      window.testTouch=true;
      all.unshift({...all[0], ...incoming});
      render();
    },{once:true,passive:true,capture:true});
  },f.incoming);
  await normal(p,true,3);
  assert(await p.evaluate(()=>window.testTouch));
  assert.deepEqual(f.requests,[3]);
  await p.waitForSelector(row(101));
  await normal(p,true,2);
}

test('TEST '+engine+' inbox interactions across changes',async t=>{
  const browser=await require('playwright')[engine].launch();
  try {
    async function scenario(phone,name,check) {
      await t.test((phone?'phone':'desktop')+' '+name,async()=>{
        const f=fixture();
        let p;
        try{
          p=await openPage(browser,f,phone);
          await check(p,f,phone);
          assert.deepEqual(f.errors,[]);
        } finally {await p?.context().close();f.close()}
      });
    }
    for(const phone of [false,true]) {
      for(const mode of ['same','state','insert','remove','identity'])
        await scenario(phone,'held press · '+mode,(p,f)=>splitPress(p,f,phone,mode));
      await scenario(phone,'scroll and refresh',scrolling);
      if(phone)await scenario(true,'touchend redraw diagnostic',touchDiagnostic);
      else {
        await scenario(false,'keyboard selection and focus',keyboard);
        for(const mode of ['same','remove'])
          await scenario(false,'held More · '+mode,(p,f)=>toolbar(p,f,mode));
      }
    }
  }finally{await browser.close()}
});

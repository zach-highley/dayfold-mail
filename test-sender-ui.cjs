'use strict';
// TEST only. Two browser sessions share the real in-memory preferences and
// HTTP handler. Every request is intercepted. No server, provider or login.
const assert = require('node:assert/strict');
const {Readable} = require('node:stream');
const {handler} = require('./http.cjs');
const {preferences} = require('./preferences.cjs');
const {store} = require('./choices.cjs');
const {mail} = require('./mail.cjs');
const engine = process.env.ENGINE || 'chromium';
const origin = 'https://mail.example.test';
const account = (key, name) => ({id:key.repeat(32), address:name+'@example.test', provider:'TEST'});
const readOnly = account('a', 'archive'), work = account('b', 'studio'), home = account('c', 'home');
const all = [readOnly, work, home];
const row = a => '.row[data-id="'+messageID(a)+'"]';
const messageID = a => (all.indexOf(a)+1).toString().repeat(32);

function fixture() {
  const display = preferences(':memory:'), choices = store(':memory:');
  const errors = [], changes = [];
  const transport = mail(':memory:', {
    read: async (owner, item) => ({text:'TEST body', attachments:[], replyTo:item.sender,
      to:[owner.address], cc:['copy@example.test']}),
    send: async () => { errors.push('Unexpected TEST submission'); return false; }
  });
  const at = Math.floor(Date.now()/1000);
  let snapshot, sequence = 0;
  function update(accounts, senders) {
    snapshot = {accounts, at, indexTime:at, sequence:++sequence,
      senders:senders.map(a=>a.id), richSenders:senders.map(a=>a.id),
      items:accounts.map((a,i) => ({
        id:messageID(a), account:a.id, header:'test'+i+'@example.test', sender:'writer@example.test',
        name:'TEST Writer', subject:'TEST note '+i, snippet:'TEST synthetic preview', time:at-i,
        priority:false, important:false, reason:'', old:false, routine:false, flagged:false, unread:false,
        category:'personal', categorySource:'rules', needsReply:false
      }))};
  }
  const serve = handler({origin, read:()=>snapshot, display, choices, mail:transport,
    permitted:ip=>ip==='192.0.2.1'||ip==='192.0.2.2',
    management:{dispatch:async action => {
      assert.equal(action, 'connections');
      return {status:200, value:{managed:false}};
    }}});
  const held = Promise.withResolvers();
  function intercept(peer) {
    return async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin || url.pathname === '/api/submit') {
        errors.push('Unapproved TEST request'); return route.abort();
      }
      if (url.pathname === '/api/inbox' && !snapshot) {
        await held.promise;
      }
      const raw = request.postData();
      const req = Object.assign(Readable.from(raw?[Buffer.from(raw)]:[], {objectMode:false}),
        {url:url.pathname, method:request.method(), socket:{remoteAddress:peer},
          headers:{...await request.allHeaders(), host:url.host}});
      const headers = {};
      const res = {setHeader(k,v){headers[k]=v}, writeHead(status,h){this.status=status;Object.assign(headers,h)},
        end(body){this.body=body}};
      await serve(req,res);
      if (res.status !== 200 && !(res.status === 428 && req.url === '/api/inbox' && !snapshot))
        errors.push([req.url,res.status]);
      if (req.url === '/api/senderPreference') changes.push(request.postDataJSON());
      await route.fulfill({status:res.status,headers,body:res.body});
    };
  }
  return {display,changes,errors,intercept,update,release:held.resolve,
    close(){held.resolve();for(const service of [transport,display,choices])service.close()}};
}

async function device(browser, f, mobile) {
  const page = await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1440,height:900},
    isMobile:mobile, hasTouch:mobile, serviceWorkers:'block', locale:'en-US'});
  page.setDefaultTimeout(6500);
  page.on('pageerror',error=>f.errors.push(error.message));
  await page.context().route('**/*',f.intercept(mobile?'192.0.2.2':'192.0.2.1'));
  await page.addInitScript(()=>{
    window.testReady=false;
    window.webkit={messageHandlers:{dayfoldAI:{async postMessage({action}){
      if(action==='appearance')return {value:'auto'};
      if(action==='status')return {available:window.testReady, enabled:true, reason:'TEST readiness'};
      throw Error('Unexpected TEST model operation');
    }}}};
  });
  return page;
}

async function unavailable(p) {
  for (const selector of ['#commands','#sync']) assert(await p.isDisabled(selector),selector+' disabled');
  await p.keyboard.press('Meta+k');
  assert.equal(await p.locator('dialog[open]').count(),0);
}
async function ready(p) {
  await p.goto(origin+'/');
  await p.locator(row(work)).waitFor();
  for(const selector of ['#commands','#sync']) assert(await p.isEnabled(selector),selector+' enabled');
}
async function command(p,label) {
  await p.keyboard.press('Meta+k');
  await p.fill('#find',label);
  assert.equal(await p.locator('#results button:visible').count(),1,label);
  await p.press('#find','Enter');
  await p.locator('#find').waitFor({state:'hidden'});
}
async function sync(p) {
  await Promise.all([p.waitForResponse(origin+'/api/inbox'),p.click('#sync')]);
  await p.waitForFunction(()=>!loading);
}
async function senderSetting(p) {
  await command(p,'Mail accounts');
  await p.locator('#defaultSender').waitFor();
  return p.locator('#defaultSender');
}
async function compose(p,address) {
  await p.click('#compose');
  await p.locator('#from').waitFor();
  assert.equal(await p.inputValue('#from'),address);
}
async function close(p) {
  await p.click('#dismiss');
  await p.locator('dialog[open]').waitFor({state:'hidden'});
}

async function activeChanges(p,f) {
  // Run the same status/version path as the 15-second foreground poll, while
  // the editor is open and the user cannot press the manual refresh button.
  async function poll(accounts,senders) {
    f.update(accounts,senders);
    await p.waitForFunction(()=>!loading&&!busy);
    await Promise.all([p.waitForResponse(origin+'/api/inbox'),p.evaluate(()=>load())]);
  }
  f.update(all,[work,home]);
  await sync(p);
  await compose(p,work.address);
  assert(await p.isEnabled('#review'));
  await poll(all,[home]);
  assert.equal(await p.inputValue('#from'),work.address,'Keep the revoked identity in the open draft');
  assert(await p.isDisabled('#review'));
  assert.match(await p.textContent('#saveProblem'),/Sending is off/);
  await p.selectOption('#from',home.address);
  assert(await p.isEnabled('#review'));
  await p.fill('#subject','TEST in progress');

  await poll([readOnly,work],[work]);
  assert.equal(await p.inputValue('#from'),'','A removed account requires a deliberate new choice');
  assert.equal(await p.inputValue('#subject'),'TEST in progress');
  assert(await p.isDisabled('#save'));
  assert(await p.isDisabled('#review'));
  assert.match(await p.textContent('#saveProblem'),/Choose a From/);
  await p.selectOption('#from',work.address);
  assert.equal(await p.inputValue('#subject'),'TEST in progress');
  assert(await p.isEnabled('#save'));
  assert(await p.isEnabled('#review'));
  await p.fill('#to','writer@example.test');
  await p.fill('#text','TEST unsent draft');
  async function review() {
    await p.click('#review');
    await p.waitForSelector('#confirm:enabled');
    assert.equal(await p.textContent('.review-body'),'TEST unsent draft');
  }
  await review();
  // An old confirmation must stay invalid, even if permissions return.
  await poll([readOnly,work],[]);
  assert(await p.isDisabled('#confirm'),'Revoke approval after losing send access');
  assert.match(await p.textContent('#reviewStatus'),/Edit the draft/);
  await poll([readOnly,work],[work]);
  assert(await p.isDisabled('#confirm'));
  await p.click('#edit');
  assert.equal(await p.inputValue('#from'),work.address);
  await review();
  await poll([readOnly,home],[home]);
  assert(await p.isDisabled('#confirm'),'Revoke approval when the sender disappears');
  await p.click('#edit');
  assert.equal(await p.inputValue('#from'),'');
  assert(await p.isDisabled('#review'));
  await p.selectOption('#from',home.address);
  await review();
  assert.equal(await p.locator('.review-row bdi').first().textContent(),home.address);
  await close(p);
}

async function run(browser,f) {
  const desktop = await device(browser,f,false);
  await Promise.all([desktop.waitForRequest(origin+'/api/inbox'),desktop.goto(origin+'/')]);
  try {await unavailable(desktop)} finally {f.release()}
  await desktop.locator('#connectAccount').waitFor();
  await unavailable(desktop);

  f.update(all,[work,home]);
  await ready(desktop);
  for (const a of all) {
    const label = desktop.locator(row(a)+' .row-account');
    assert(await label.isVisible());
    assert.equal(await label.textContent(),a.address);
  }
  // The selected message is already mounted when the model finishes preparing.
  // A forced refresh must update its actions, even when the row did not change.
  await desktop.waitForSelector('#reply:enabled');
  assert(await desktop.isHidden('#suggest'));
  await desktop.evaluate(()=>{window.testReady=true});
  await sync(desktop);
  await desktop.waitForSelector('#suggest:enabled');
  await compose(desktop,work.address);
  await close(desktop);
  const first = await senderSetting(desktop);
  assert.equal(await first.inputValue(),'');
  assert.deepEqual(await first.locator('option').evaluateAll(list=>list.map(o=>o.value)),['',work.id,home.id]);
  await first.selectOption(home.id);
  await desktop.locator('.pref-feedback').getByText('Saved',{exact:true}).waitFor();
  assert.deepEqual(f.display.senderPreference(),{revision:1,account:home.id});
  await close(desktop);
  await compose(desktop,home.address);
  await close(desktop);
  await desktop.context().close();

  const phone = await device(browser,f,true);
  await ready(phone);
  assert.equal(await (await senderSetting(phone)).inputValue(),home.id);
  await close(phone);
  await compose(phone,home.address);
  await close(phone);
  for (const a of [readOnly,work]) {
    await command(phone,a.address);
    assert.equal(await phone.textContent('#list h1'),a.address);
    assert.equal(await phone.locator('.row').count(),1);
    assert.equal(await phone.locator('.row-account').count(),0);
    await compose(phone,a.address);
    assert.equal(await phone.isDisabled('#review'),a===readOnly);
    await close(phone);
  }
  await command(phone,'All Inboxes');
  await phone.click(row(work));
  await phone.waitForSelector('#reply:enabled');
  assert(await phone.isHidden('#suggest'));
  await phone.click('#back');
  await phone.evaluate(()=>{window.testReady=true});
  await sync(phone);
  await phone.click(row(work));
  await phone.waitForSelector('#suggest:enabled');
  await phone.click('#reply');
  assert.equal(await phone.inputValue('#from'),work.address);
  assert.equal(await phone.inputValue('#to'),'writer@example.test');
  await close(phone);
  await phone.click('#back');

  f.update(all,[work]);
  await sync(phone);
  await compose(phone,home.address);
  assert(await phone.isDisabled('#review'));
  assert.match(await phone.textContent('#saveProblem'),/Sending is off/);
  await phone.selectOption('#from',work.address);
  assert(await phone.isEnabled('#review'));
  await close(phone);
  const revoked=await senderSetting(phone);
  assert.match(await revoked.locator('option:checked').textContent(),/Read only/);
  await close(phone);

  f.update([readOnly,work],[work]);
  await sync(phone);
  const absent=await senderSetting(phone);
  assert.match(await absent.locator('option:checked').textContent(),/Account unavailable/);
  await close(phone);
  await compose(phone,'');
  assert(await phone.isDisabled('#save'));
  assert(await phone.isDisabled('#review'));
  assert.match(await phone.textContent('#saveProblem'),/Choose a From/);
  await phone.selectOption('#from',work.address);
  assert(await phone.isEnabled('#save'));
  assert(await phone.isEnabled('#review'));
  assert.deepEqual(f.display.senderPreference(),{revision:1,account:home.id});
  await close(phone);
  const automatic=await senderSetting(phone);
  await automatic.selectOption('');
  await phone.locator('.pref-feedback').getByText('Saved',{exact:true}).waitFor();
  await close(phone);
  await compose(phone,work.address);
  await close(phone);
  await activeChanges(phone,f);
  assert.deepEqual(f.changes,[{revision:0,account:home.id},{revision:1,account:''}]);
  assert.deepEqual(f.display.senderPreference(),{revision:2,account:''});
  assert.deepEqual(f.errors,[]);
}

(async()=>{
  const browser=await require('playwright')[engine].launch();
  const f=fixture();
  try {
    await run(browser,f);
    console.log('TEST '+engine+' passed setup, mailbox commands, sender preferences, reply, revocation, removal and AI readiness');
  } finally {f.release();await browser.close();f.close()}
})().catch(e=>{console.error(e);process.exitCode=1});

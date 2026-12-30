// TEST. All documents and requests resolve locally. Synthetic account and native bridges only.
const {strict:assert}=require('node:assert');
const path=require('node:path');
const engine=process.env.ENGINE||'chromium';
const origin='https://test.invalid';
const now=Math.floor(Date.now()/1000);
const snapshot={accounts:[{id:'a',address:'test@example.test',provider:'Google'}],items:[
 {id:'m',sender:'example@example.test',account:'a',name:'TEST Sender',subject:'TEST invoice',snippet:'TEST only',
  time:now,category:'finance',unread:false}
],version:'v1',choices:[],at:now,indexTime:now};
const history=[{id:'m',at:now,rev:3}];
const settings={ai:false,cleanup:false,available:true};
const errors=[],requests=[];
let failRead=false,failWrite=false,inboxStatus=200;
async function setup(browser,width,height,native=false,hash=''){
 const page=await browser.newPage({viewport:{width,height},hasTouch:width<700,isMobile:width<700,colorScheme:width<700?'dark':'light'});
 page.setDefaultTimeout(5500);
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>{
  const req=r.request(),url=new URL(req.url());
  if(url.origin!==origin){errors.push('external URL');return r.abort()}
  const key=url.pathname;
  if(key==='/accounts.css')return r.fulfill({body:'',contentType:'text/css'});
  if(key==='/accounts.js')return r.fulfill({contentType:'text/javascript',body:`
    function openConnections(el){
      el.innerHTML='<section class="connectionPanel"><h3 class="pref-heading">TEST</h3><div class="pref-group"><div class="pref-row">TEST account</div></div></section>';
      window.connections=(window.connections||0)+1;
    }`});
  if(key==='/api/inbox')return r.fulfill({status:inboxStatus,json:inboxStatus===200?snapshot:{}});
  if(key==='/api/status')return r.fulfill({status:inboxStatus,json:{version:snapshot.version}});
  if(key==='/api/preferences')return r.fulfill({json:{ai:settings.ai}});
  if(key==='/api/history')return r.fulfill({json:history});
  if(key==='/api/undo'){
    requests.push(req.postDataJSON());history.length=0;return r.fulfill({json:{}});
  }
  if(key==='/api/settings'){
   if(inboxStatus===428&&!native)return r.fulfill({status:428,json:{}});
   const payload=req.postDataJSON(),write=Object.hasOwn(payload,'cleanup');
   if((write&&failWrite)||(!write&&failRead))return r.fulfill({status:503,json:{}});
   if(write){requests.push(payload);Object.assign(settings,payload)}
   return r.fulfill({json:settings});
  }
  if(key.startsWith('/api/')){errors.push(key);return r.abort()}
  return r.fulfill({path:path.join(__dirname,'public',key==='/'?'index.html':key)});
 });
 if(native)await page.addInitScript(()=>{
  window.webkit={messageHandlers:{dayfoldAI:{async postMessage({action,value}){
    if(action==='appearance'){
     if(value&&window.failNative)throw Error();
     if(value)sessionStorage.setItem('appearance',value);
     return {value:sessionStorage.getItem('appearance')||'auto'};
    }
    if(action==='serverSettings'){window.serverOpened=true;return}
    if(action==='enable'||action==='disable')sessionStorage.setItem('enabled',String(action==='enable'));
    if(['status','enable','disable'].includes(action)){
     return {enabled:sessionStorage.getItem('enabled')==='true',available:!window.unsupported,reason:'TEST device unavailable'};
    }
    throw Error('Unexpected native action');
  }}}};
 });
 await page.goto(origin+hash);
 return page;
}
async function preview(page,key){
 const selectors='main,dialog,.pref-pane,.pref-scroll,.pref-side,.pref-top,.looks,.pref-group,.pref-row,[data-look]';
 const overflow=await page.evaluate(query=>[...document.querySelectorAll(query)].filter(
  el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1).map(el=>el.className||el.tagName),selectors);
 assert.deepEqual(overflow,[],key+' overflow');
 if(!process.env.TEST_DIR)return;
 await page.evaluate(()=>{
   const label=document.createElement('small');label.id='test-mark';label.textContent='TEST';
   label.style='position:absolute;right:10px;bottom:6px;font-size:11px;color:var(--sub);z-index:10;pointer-events:none';
   document.querySelector('dialog[open], main:not(:has(~ dialog[open]))').append(label);
 });
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 await page.screenshot({path:path.join(process.env.TEST_DIR,'settings-'+key+'.png')});
 await page.evaluate(()=>document.querySelector('#test-mark').remove());
}
const saved=p=>p.locator('.pref-feedback').getByText('Saved',{exact:true}).waitFor();
(async()=>{
 const browser=await require('playwright')[engine].launch();
 try{
  const p=await setup(browser,1290,850);
  await p.locator('.row').first().waitFor();
  await p.keyboard.press('Control+,');
  await p.locator('.connectionPanel').waitFor();
  assert(await p.isHidden('#serverSettings'));
  await p.keyboard.press('ArrowDown');await p.keyboard.press('Enter');
  await p.locator('.looks').waitFor();
  await preview(p,'appearance');
  await p.click('[data-look=nightshift]');await saved(p);
  await p.reload();await p.waitForFunction(()=>document.documentElement.dataset.layout==='nightshift');
  await p.click('#settings');await p.click('#aiSettings');
  await p.locator('#serverAI').waitFor();
  assert(await p.isDisabled('#ai'));
  await preview(p,'privacy');
  await p.check('#serverAI');await saved(p);
  assert.deepEqual(requests.pop(),{ai:true,cleanup:false});
  failRead=true;
  await p.click('#inboxSettings');await p.locator('.pref-feedback button').waitFor();
  failRead=false;await p.click('.pref-feedback button');await p.locator('#clean').waitFor();
  await preview(p,'inbox');
  failWrite=true;await p.check('#clean');await p.locator('.pref-feedback button').waitFor();
  assert(!await p.isChecked('#clean'));assert.equal(settings.cleanup,false);
  failWrite=false;await p.click('.pref-feedback button');
  await p.locator('#clean').waitFor();
  settings.ai=false; // Another device changed a different setting meanwhile.
  await p.check('#clean');await saved(p);
  assert.deepEqual(requests.pop(),{ai:false,cleanup:true});
  await p.click('#history');await p.locator('[data-undo]').waitFor();
  await p.click('[data-undo]');await saved(p);
  assert.deepEqual(requests.pop(),{id:'m',rev:3});assert(await p.isDisabled('[data-undo]'));
  await p.keyboard.press('Escape');await p.locator('#clean').waitFor();
  assert(await p.isChecked('#clean'));await p.keyboard.press('Escape');
  await p.locator('#dialog').waitFor({state:'hidden'});
  inboxStatus=428;
  await p.evaluate(()=>load());await p.locator('#connectAccount').waitFor();
  await preview(p,'setup');
  assert.equal(await p.locator('.row,.preview').count(),0);
  assert(await p.isDisabled('#compose'));
  await p.click('#connectAccount');await p.locator('.connectionPanel').waitFor();
  await p.click('#inboxSettings');await p.locator('.pref-scroll button').click();
  await p.locator('.connectionPanel').waitFor();
  await p.click('#dismiss');await p.evaluate(()=>load(true));
  assert(await p.isHidden('#dialog'));
  inboxStatus=200;await p.evaluate(()=>load(true));await p.locator('.row').first().waitFor();
  assert(await p.isEnabled('#compose'));
  await p.close();
  inboxStatus=428;
  const phone=await setup(browser,390,844,true,'#connections-failed');
  await phone.locator('.connectionPanel').waitFor();
  await phone.getByRole('button',{name:'Server settings',exact:true}).click();
  await phone.waitForFunction(()=>window.serverOpened&&!document.querySelector('dialog').open);
  await preview(phone,'phone-setup');
  await phone.click('#settings');await preview(phone,'phone');
  await phone.click('#layout');await phone.locator('.looks').waitFor();await preview(phone,'phone-appearance');
  await phone.evaluate(()=>window.failNative=true);
  await phone.click('[data-look=paper]');await phone.locator('.pref-feedback button').waitFor();
  assert(await phone.isChecked('[value=auto]'));
  await phone.evaluate(()=>window.failNative=false);await phone.click('[data-look=harbor]');await saved(phone);
  await phone.reload();await phone.waitForFunction(()=>document.documentElement.dataset.layout==='harbor');
  await phone.locator('.connectionPanel').waitFor();
  await phone.getByRole('button',{name:'Back to Settings'}).click();await phone.click('#aiSettings');
  await phone.locator('#ai').waitFor();await preview(phone,'phone-privacy');
  await phone.check('#ai');await saved(phone);await phone.click('#prefBack');
  await phone.click('#aiSettings');await phone.locator('#ai').waitFor();assert(await phone.isChecked('#ai'));
  await phone.uncheck('#ai');await saved(phone);
  await phone.evaluate(()=>window.unsupported=true);
  await phone.click('#prefBack');await phone.click('#aiSettings');
  await phone.getByText('TEST device unavailable').waitFor();assert(await phone.isDisabled('#ai'));
  await phone.click('#prefBack');await phone.click('#inboxSettings');
  await phone.locator('#clean').waitFor();await preview(phone,'phone-inbox');
  await phone.click('#history');await phone.getByText('No automatic changes to undo.').waitFor();
  await phone.click('#prefBack');await phone.click('#prefBack');await phone.click('#dismiss');
  await phone.close();
  inboxStatus=503;
  const small=await setup(browser,320,640,false,'#connections');
  await small.locator('.connectionPanel').waitFor();
  await small.click('#prefBack');
  for(const id of ['layout','aiSettings','inboxSettings','help']){
   await small.click('#'+id);await small.locator('.pref-group,.looks').first().waitFor();
   await preview(small,'small-'+id);
   await small.evaluate(()=>document.documentElement.style.fontSize='30px');
   await preview(small,'large-'+id);
   await small.evaluate(()=>document.documentElement.style.fontSize='');
   await small.click('#prefBack');
  }
  await small.close();
  assert.deepEqual(errors,[]);
  console.log('TEST '+engine+' settings, persistent themes, filters, cleanup, undo, AI, server setup, offline, retry, keyboard and touch passed');
 }finally{await browser.close()}
})();

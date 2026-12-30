// TEST. Actual account UI, synthetic enrollment fixtures and an offline request router.
// No service, real address, configuration, sign-in, keychain or mail is involved.
const {strict:assert}=require('node:assert');
const path=require('node:path');
const engine=process.env.ENGINE||'chromium';
const browserType=require('playwright')[engine];
const origin='https://test.invalid';
const redirectUri=origin+'/oauth/google/callback';
const client={web:{client_id:'TEST.apps.googleusercontent.com',client_secret:'TEST-MARKER',redirect_uris:[redirectUri]}};
const upload=value=>({name:'TEST.json',mimeType:'application/json',buffer:Buffer.from(value)});
const errors=[];
const key=action=>'[data-action="'+action+'"]';
const connection=(address,provider,index,status='connected')=>({
 address,provider,id:String(index).padStart(32,'0'),status,connected:status==='connected',allowSend:index===1
});
async function pageFor(browser,{width=1310,pinned=false,native=false,failed=false,isolated}={}){
 const mobile=width<700;
 const page=await browser.newPage({viewport:{width,height:mobile?844:884},hasTouch:mobile,isMobile:mobile,
  colorScheme:mobile?'dark':'light'});
 page.setDefaultTimeout(5500);
 const state={managed:true,restricted:pinned,canInstall:!pinned,vaultReady:true,googleReady:pinned,
  googleStatus:pinned?'ready':'missing',clientType:'web',redirectUri,imapReady:!pinned,busy:false,
  syncStatus:'idle',accounts:pinned?[
   connection('studio@example.test','Google',1),
   connection('travel@example.test','Google',2,'pending'),
   connection('home@example.test','iCloud',3,'pending')
  ]:[]};
 const calls=[],checks={count:0,fail:false,signedOut:false,denyLogout:false};
 const listed=isolated===undefined?state.accounts:[
  connection('alpha@example.test','Dayfold TEST',1),
  connection('beta-long-name-23456789012345678901234567890123456789@example.test','Dayfold TEST',2),
  connection('unrelated@example.test','Google',3)
 ];
 let refused=false;
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.text().includes('TEST-MARKER'))errors.push('Unexpected form data in console')});
 if(native)await page.addInitScript(()=>{
  window.webkit={messageHandlers:{dayfoldAI:{async postMessage({action}){
   if(action==='serverSettings')window.didOpen=true;
   return {available:false,enabled:false,value:'auto'};
  }}}};
 });
 await page.route('**/*',route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.origin!==origin){errors.push('Unexpected external request');return route.abort()}
  if(!url.pathname.startsWith('/api/')){
   if(checks.signedOut&&url.pathname==='/')return route.fulfill({contentType:'text/html',body:'TEST signed out'});
   return route.fulfill({path:path.join(__dirname,'public',url.pathname==='/'?'index.html':url.pathname)});
  }
  const action=url.pathname.slice(5);
  if(['inbox','status'].includes(action)){
   if(!pinned)return route.fulfill({status:428,json:{}});
   const at=Math.floor(Date.now()/1000);
   return route.fulfill({json:{at,indexTime:at,accounts:listed,items:[],choices:[],version:'TEST'}});
  }
  if(action==='preferences')return route.fulfill({json:{ai:false}});
  if(request.method()!=='POST'){errors.push('Unexpected request method');return route.abort()}
  const payload=request.postDataJSON();
  if(action==='connections'){
   checks.count++;
   if(JSON.stringify(payload)!=='{}')errors.push('Unexpected status payload');
   if(checks.fail)return route.fulfill({status:503,json:{}});
   return route.fulfill({json:isolated===undefined?state:{managed:false,isolated}});
  }
  if(action==='logout'&&isolated){
   calls.push(action);
   if(JSON.stringify(payload)!=='{}')errors.push('Unexpected sign-out payload');
   if(checks.denyLogout)return route.fulfill({status:503,json:{}});
   checks.signedOut=true;return route.fulfill({json:{}});
  }
  if(action==='googleClient'){
   calls.push(action);
   if(JSON.stringify(payload)!==JSON.stringify({client}))errors.push('Unexpected import payload');
   state.googleReady=true;state.googleStatus='ready';
   return route.fulfill({json:{}});
  }
  if(action==='connectICloud'){
   calls.push(action);
   if(payload.address!=='test@example.test'||payload.password!=='TEST-MARKER'||payload.allowSend!==false)
    errors.push('Unexpected iCloud form data');
   if(!refused){refused=true;return route.fulfill({status:400,json:{}})}
   state.accounts=[connection('test@example.test','iCloud',2)];
   return route.fulfill({json:{id:state.accounts[0].id}});
  }
  errors.push('Unexpected API call '+action);return route.abort();
 });
 await page.goto(origin+(failed?'#connections-failed':pinned?'#connections':''));
 return {page,calls,state,checks};
}
async function check(page,name){
 const overflow=await page.evaluate(()=>[...document.querySelectorAll('dialog,.pref-scroll,.connectionPanel,.pref-group,.pref-row,#accountForm,fieldset')]
  .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1).map(el=>el.className||el.tagName));
 assert.deepEqual(overflow,[],name+' overflow');
 if(!process.env.TEST_DIR)return;
 await page.evaluate(()=>{
  const label=document.createElement('small');label.id='test-mark';label.textContent='TEST';
  label.style='position:absolute;right:10px;bottom:6px;font-size:11px;color:var(--sub);pointer-events:none';
  document.querySelector('dialog').append(label);
  return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
 });
 await page.screenshot({path:path.join(process.env.TEST_DIR,'accounts-'+name+'.png')});
 await page.evaluate(()=>document.getElementById('test-mark').remove());
}
async function back(page){
 if(page.viewportSize().width>700)await page.click(key('back'));
 else{
  assert(await page.isHidden(key('back')));
  await page.getByRole('button',{name:'Back to Mail accounts'}).click();
 }
}
async function emptyInbox(browser,width){
 const {page,calls}=await pageFor(browser,{width});
 const mode=width>700?'desktop':'phone';
 await page.getByRole('button',{name:'Connect an account'}).click();
 await page.locator(key('client')).waitFor();
 assert(await page.isHidden('#serverSettings'));
 await check(page,mode+'-setup');
 await page.click(key('client'));
 assert.equal(await page.textContent('#redirect'),redirectUri);
 await check(page,mode+'-google');
 const picker=page.getByLabel('Downloaded JSON');
 await picker.setInputFiles(upload('{'));
 await page.click(key('import'));
 await page.getByText(/Choose a valid Google client/).waitFor();
 assert.deepEqual(calls,[]);assert.equal(await picker.inputValue(),'');
 await picker.setInputFiles(upload(JSON.stringify(client)));await page.click(key('import'));
 await page.locator(key('add-Google')).waitFor();
 assert.deepEqual(calls,['googleClient']);
 assert(await page.isHidden('#googleJSON'));
 await page.click(key('add-Google'));
 await page.getByRole('button',{name:'Continue with Google'}).waitFor();
 assert(!await page.getByRole('switch',{name:'Allow sending'}).isChecked());
 await back(page);await page.click(key('add-IMAP'));
 await page.getByLabel('IMAP server').waitFor();
 assert(await page.isHidden('#smtpSettings'));
 await page.getByRole('switch',{name:'Allow sending'}).check();
 await page.getByLabel('SMTP server').waitFor();
 assert.equal(await page.getByLabel('Security').inputValue(),'587');
 await check(page,mode+'-imap');
 await back(page);await page.click(key('add-iCloud'));
 const address=page.getByLabel('Email address'),password=page.getByLabel('App-specific password');
 await address.fill('test@example.test');
 assert.equal(await password.getAttribute('type'),'password');
 assert.equal(await password.getAttribute('autocomplete'),'off');
 assert(!await page.getByRole('switch',{name:'Allow sending'}).isChecked());
 await check(page,mode+'-icloud');
 await password.fill('TEST-MARKER');
 await page.getByRole('button',{name:'Connect iCloud'}).click();
 await page.getByText(/Couldn’t connect/).waitFor();
 assert.deepEqual(calls,['googleClient','connectICloud']);
 assert.equal(await password.inputValue(),'');
 assert.equal(await address.inputValue(),'test@example.test');
 await password.fill('TEST-MARKER');await page.click('#accountSubmit');
 await page.locator(key('account-0')).waitFor();
 assert.deepEqual(calls,['googleClient','connectICloud','connectICloud']);
 await page.click(key('account-0'));await password.fill('TEST-MARKER');
 assert(await address.evaluate(el=>el.readOnly));
 await page.click('#dismiss');
 await page.waitForFunction(()=>!document.querySelector('input[type=password], input[type=file]'));
 assert(!await page.evaluate(()=>[location.href,document.body.innerText,JSON.stringify(localStorage),JSON.stringify(sessionStorage)]
  .some(value=>value.includes('TEST-MARKER'))));
 await page.close();
}
async function restricted(browser,width){
 const {page,calls}=await pageFor(browser,{width,pinned:true,native:true,failed:true});
 await page.locator(key('account-2')).waitFor();
 const mode=width>700?'desktop':'phone';
 await page.getByText(/sign-in wasn’t completed/).waitFor();
 assert.equal(new URL(page.url()).hash,'#connections');
 assert.equal(await page.locator('[data-action^="add-"],#googleJSON').count(),0);
 assert.equal(await page.locator(key('logout')).count(),0);
 assert.match(await page.innerText(key('account-0')),/Direct · Read and send/);
 assert.match(await page.innerText(key('account-1')),/Apple Mail/);
 await page.click(key('account-1'));
 const open=page.getByRole('link',{name:'Open account setup in your browser'});
 assert.equal(await open.getAttribute('href'),'/#connections');
 assert.equal(await page.locator('input[type=password]').count(),0);
 await back(page);await page.locator(key('account-2')).waitFor();
 await page.waitForFunction(()=>document.activeElement.dataset.action==='account-1');
 await check(page,mode+'-pinned');
 await page.click(key('account-2'));
 const address=page.getByLabel('Email address');
 assert.equal(await address.inputValue(),'home@example.test');assert(await address.evaluate(el=>el.readOnly));
 await page.getByLabel('App-specific password').waitFor();
 await back(page);
 await page.getByRole('button',{name:'Server settings'}).click();
 await page.waitForFunction(()=>window.didOpen&&!document.querySelector('dialog').open);
 assert.deepEqual(calls,[]);await page.close();
}
async function handoff(browser,width){
 const {page,calls,state,checks}=await pageFor(browser,{width,pinned:true,native:true});
 const google=key('account-1'),status=page.getByRole('button',{name:'Check sign-in status'});
 await page.click(google);
 const link=page.getByRole('link',{name:'Open account setup in your browser'});
 await status.waitFor();
 assert(await link.evaluate(a=>document.activeElement===a));
 await page.keyboard.press('Tab');
 assert(await status.evaluate(b=>document.activeElement===b));
 await check(page,'handoff-'+width);
 // The system browser is simulated. Block navigation before activating the handoff.
 const leave=async()=>{
  await link.evaluate(a=>a.addEventListener('click',e=>e.preventDefault(),{once:true}));
  await link.click();
 };
 const focus=()=>page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 const visible=()=>page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
 await leave();
 state.googlePending=true;state.canCancel=true;
 await focus();
 await page.locator(key('cancel')).waitFor();
 assert.equal(checks.count,2);
 assert(await page.isDisabled(google));
 await visible();
 await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
 state.googlePending=false;
 state.accounts[1]=connection('travel@example.test','Google',2);
 await visible();await focus();
 await page.waitForFunction(()=>document.querySelector('[data-action="account-1"]')?.innerText.includes('Direct'));
 assert.equal(await page.evaluate(()=>document.activeElement.dataset.action),'account-1');
 assert.equal(checks.count,3);
 await page.click(google);
 await leave();checks.fail=true;await visible();
 const retry=page.getByRole('button',{name:'Try again'});
 await retry.waitFor();
 assert(await retry.evaluate(b=>document.activeElement===b));
 await page.getByRole('status').filter({hasText:'unavailable'}).waitFor();
 checks.fail=false;await retry.click();await page.click(google);
 state.busy=true;state.progress={scanned:12};
 await status.click();
 await page.getByText(/12 checked/).waitFor();
 state.busy=false;
 await page.getByRole('button',{name:'Check progress'}).click();
 await page.click(google);await leave();await back(page);
 await page.click(key('account-2'));
 const field=page.getByLabel('App-specific password');
 await field.fill('TEST-MARKER');
 const count=checks.count;
 await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
 await focus();await visible();
 assert.equal(await field.inputValue(),'TEST-MARKER');
 assert.equal(checks.count,count);
 await back(page);await page.click(google);await leave();await page.click('#dismiss');
 await page.locator('dialog[open]').waitFor({state:'hidden'});
 await focus();await visible();
 assert.equal(checks.count,count+1);
 assert.deepEqual(calls,[]);await page.close();
}
async function localMailbox(browser,width){
 const {page,calls,checks}=await pageFor(browser,{width,pinned:true,isolated:true});
 const panel=page.locator('.connectionPanel');
 const signOut=page.getByRole('button',{name:'Sign out'});
 await signOut.waitFor();
 if(await panel.locator(key('status')).count())await panel.locator(key('status')).click();
 const list=panel.getByRole('list',{name:'Allowed TEST addresses'});
 await list.waitFor();
 assert.equal(await list.getByRole('listitem').count(),2);
 assert.match(await panel.innerText(),/only between the addresses listed here/);
 assert.match(await panel.innerText(),/alpha@example\.test/);
 assert.doesNotMatch(await panel.innerText(),/Google|IMAP|iCloud|unrelated|foreground/);
 assert.equal(await panel.locator('input, a, button:not([data-action="logout"])').count(),0);
 await check(page,'local-'+width);
 checks.denyLogout=true;await signOut.click();
 await panel.getByRole('status').filter({hasText:'Couldn’t sign out'}).waitFor();
 checks.denyLogout=false;await signOut.click();
 await page.getByText('TEST signed out').waitFor();
 assert.equal(page.url(),origin+'/');
 assert.deepEqual(calls,['logout','logout']);await page.close();
 const normal=await pageFor(browser,{width,pinned:true,isolated:false});
 await normal.page.getByText(/foreground session/).waitFor();
 assert.equal(await normal.page.locator(key('logout')).count(),0);
 await normal.page.close();
}
(async()=>{
 const browser=await browserType.launch();
 try{
  for(const width of [1310,390])await restricted(browser,width);
  for(const width of [1310,390])await emptyInbox(browser,width);
  for(const width of [1310,390])await handoff(browser,width);
  for(const width of [1310,390])await localMailbox(browser,width);
  assert.deepEqual(errors,[]);
  console.log('TEST '+engine+' account setup, Google handoff, retry, IMAP, pinned accounts and isolated sign-out passed');
 }finally{await browser.close()}
})();

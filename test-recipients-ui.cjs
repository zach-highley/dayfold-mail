'use strict';
// TEST only. Full client, in-memory drafts and synthetic addresses. No provider or send.
const assert=require('node:assert/strict');
const path=require('node:path');
const {mail}=require('./mail.cjs');
const engine=process.env.ENGINE||'chromium',origin='https://mail.example.test';
const now=Math.floor(Date.now()/1000);
const examples=[
 ['Maya Park','maya@example.test'],['Maya Cruz','maya.cruz@example.test'],
 ['Earlier display','MAYA@example.test'],['李文','wen@example.test'],['Zoë Lane','zoe@example.test'],
 ['Maya North','north@example.test'],['Maya Joy','joy@example.test'],['Maya Chen','studio@example.test'],
 ['Nora <TEST> \u202ePark','nora@example.test'],['Private test','private@example.test'],
 ['An inactive sender','inactive@example.test','inactive'],
 ['Invalid address','tést@example.test'],['Invalid address','two@@example.test'],
 ['Invalid address','name <a@example.test>'],['Invalid address','dot..gap@example.test'],
 ['Invalid address','a@example.test, b@example.test'],['Invalid address','name@localhost'],
 ['Invalid address','a'.repeat(65)+'@example.test'],['Long','studio.'+'r'.repeat(50)+'@example.test']
];
const snapshot={
 at:now,indexTime:now,version:'TEST',choices:[],capabilities:{drafts:true,send:true,read:false},
 accounts:[
  {id:'one',address:'editor@example.test',provider:'TEST'},
  {id:'two',address:'team@example.test',provider:'TEST'},
  {id:'inactive',address:'inactive-account@example.test',enabled:false,provider:'TEST'}
 ],richSenders:['one','two'],
 items:examples.map(([name,sender,account='one'],i)=>({
  id:(i+1).toString(16).padStart(32,'0'),name,sender,account,header:'test'+i+'@example.test',
  subject:'TEST studio notice',snippet:'TEST only',time:now-i*10,category:'other',categorySource:'rules',
  unread:true,flagged:false,important:false,priority:false,reason:''
 }))
};
async function check(browser,width){
 const phone=width<700;
 const page=await browser.newPage({viewport:{width,height:phone?640:860},hasTouch:phone,isMobile:phone,
  colorScheme:phone?'dark':'light',serviceWorkers:'block'});
 const errors=[],writes=[],reviews=[],app=mail(':memory:',{send(){assert.fail('Unexpected submission')}});
 page.setDefaultTimeout(4500);
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  const reject=()=>{errors.push(req.method()+' '+url.pathname);return route.abort()};
  if(url.origin!==origin||url.search)return reject();
  if(req.method()==='GET'&&/^\/(?:[\w.\-]+)?$/.test(url.pathname))
   return route.fulfill({path:path.join(__dirname,'public',url.pathname==='/'?'index.html':url.pathname)});
  const action=url.pathname.slice(5);
  if(['inbox','status'].includes(action))return route.fulfill({json:snapshot});
  if(action==='preferences')return route.fulfill({json:{ai:false,cleanup:false}});
  if(!['save','review'].includes(action))return reject();
  const input=req.postDataJSON();
  if(action==='save')writes.push(input);else reviews.push(input);
  const result=await app.dispatch(action,input,snapshot,'TEST',now);
  return route.fulfill({status:result.status,json:result.value??{}});
 });
 try{
  await page.goto(origin);
  await page.locator('.row').first().waitFor();
  await page.click('#compose');
  const to=page.locator('#to'),cc=page.locator('#cc'),bcc=page.locator('#bcc');
  const menu=page.getByRole('listbox'),options=menu.getByRole('option');
  const addresses=()=>menu.locator('.recipient-address').allTextContents();
  const hidden=async()=>assert.equal(await menu.count(),0);
  const press=key=>page.keyboard.press(key);
  const pick=async text=>{
   const item=options.filter({hasText:text});
   if(phone)await item.tap();else await item.click();
   await hidden();
  };
  await hidden();assert.equal(await page.getByRole('combobox',{name:'To',exact:true}).count(),1);
  await to.fill('maya');
  assert.deepEqual(await addresses(),['maya@example.test','maya.cruz@example.test','north@example.test','joy@example.test','studio@example.test']);
  assert.equal(await to.getAttribute('aria-expanded'),'true');
  assert.equal(await to.getAttribute('aria-activedescendant'),null);
  assert.equal(await to.getAttribute('aria-controls'),await menu.getAttribute('id'));
  await press('Enter');assert.equal(await to.inputValue(),'maya');
  await press('ArrowDown');assert.equal(await to.getAttribute('aria-activedescendant'),await options.first().getAttribute('id'));
  if(process.env.TEST_DIR)await page.screenshot({path:path.join(process.env.TEST_DIR,'TEST-recipients-'+engine+'-'+width+'.png')});
  await press('Escape');await hidden();assert(await page.isVisible('#dialog'));
  assert.equal(await to.inputValue(),'maya');
  await press('ArrowUp');assert.equal(await options.last().getAttribute('aria-selected'),'true');
  await press('Tab');await hidden();assert.equal(await to.inputValue(),'maya');
  await to.fill('may');await page.focus('#subject');await hidden();assert.equal(await to.inputValue(),'may');
  for(const value of ['invalid address','inactive','maya@example.test','manual@example.test','   ']){
   await to.fill(value);await hidden();
  }
  await to.fill('nora');
  assert.equal(await menu.locator('.recipient-name').textContent(),'Nora <TEST> Park');
  assert.equal(await menu.locator('test').count(),0);
  await to.dispatchEvent('compositionstart');
  await to.fill('李');await hidden();
  await to.dispatchEvent('compositionend');
  await pick('wen@example.test');assert.equal(await to.inputValue(),'wen@example.test');
  await to.fill('team');assert.match(await menu.innerText(),/Your account/);
  await pick('team@example.test');assert.equal(await to.inputValue(),'team@example.test');
  // A stale option cannot select a sender removed at sync.
  await to.fill('nora');
  await page.evaluate(()=>{data={...data,items:data.items.filter(item=>item.sender!=='nora@example.test')}});
  await pick('nora@example.test');assert.equal(await to.inputValue(),'nora');
  await to.fill('manual@example.test;  may  , last@example.test');
  await to.evaluate(el=>el.setSelectionRange(el.value.indexOf('may')+3,el.value.indexOf('may')+3));
  await press('ArrowDown');await press('ArrowDown');await press('Enter');
  assert.equal(await to.inputValue(),'manual@example.test;  maya.cruz@example.test  , last@example.test');
  await page.click('#showCopies');
  await bcc.fill('priv');await pick('private@example.test');
  await cc.fill('priv');await hidden();
  await cc.fill('maya');assert(!(await addresses()).includes('maya.cruz@example.test'));
  assert.doesNotMatch(await menu.innerText(),/private@example.test/);
  await cc.fill('long');
  assert(await page.evaluate(()=>['.recipient-menu','#recipientOptions','.recipient-address','.compose-scroll'].every(s=>{
   const el=document.querySelector(s),box=el.getBoundingClientRect();
   return box.left>=0&&box.right<=innerWidth+1&&el.scrollWidth<=el.clientWidth+1;
  })));
  await cc.fill('zoe');assert.match(await menu.innerText(),/Zoë Lane/);await pick('zoe@example.test');
  await page.fill('#subject','TEST invitation');await page.fill('#text','TEST note');
  await page.getByText('Draft saved',{exact:true}).waitFor();
  assert.deepEqual(writes.at(-1).bcc,['private@example.test']);assert.deepEqual(writes.at(-1).cc,['zoe@example.test']);
  // Review with a highlighted suggestion keeps the partial text, so validation rejects it.
  await to.fill('may');await press('ArrowDown');await press('Control+Enter');
  await page.getByText(/Check addresses/).waitFor();
  assert.equal(await to.inputValue(),'may');assert.deepEqual(writes.at(-1).to,['may']);
  assert.equal(await page.locator('#confirm').count(),0);
  await to.fill('maya');await press('ArrowDown');await press('Enter');
  await page.click('#review');await page.locator('#confirm').waitFor();
  assert.deepEqual(writes.at(-1).to,['maya@example.test']);assert.equal(reviews.length,2);
  assert.deepEqual(await page.locator('.review-row bdi').allTextContents(),
   ['editor@example.test','maya@example.test','zoe@example.test','private@example.test']);
  await page.click('#edit');await hidden();
  assert.equal(await bcc.inputValue(),'private@example.test');
  await page.click('#dismiss');await page.locator('#dialog').waitFor({state:'hidden'});
  await page.evaluate(()=>{data={...data,isolated:true,accounts:data.accounts.slice(0,2)}});
  await page.click('#compose');assert.equal(await page.locator('[data-recipient]').count(),2);
  await to.fill('maya');await hidden();assert.equal(await page.locator('#recipientOptions').count(),0);
  assert(await page.isDisabled('#review'));await to.fill('');
  await page.locator('[data-recipient]').first().click();
  assert.equal(await to.inputValue(),'editor@example.test');
  await page.click('#dismiss');await page.locator('#dialog').waitFor({state:'hidden'});
  // Older test shells may not ship the optional picker at all.
  await page.route('**/recipients.js',route=>route.fulfill({contentType:'text/javascript',body:'/* TEST */'}));
  await page.reload();await page.locator('.row').first().waitFor();
  await page.click('#compose');await to.fill('maya');
  await hidden();assert.equal(await to.getAttribute('role'),null);
  await to.fill('manual@example.test');await page.click('#save');
  await page.locator('#dialog').waitFor({state:'hidden'});
  assert.deepEqual(writes.at(-1).to,['manual@example.test']);
  assert.deepEqual(errors,[]);
 }finally{await page.close();app.close()}
}
(async()=>{
 const browser=await require('playwright')[engine].launch();
 try{for(const width of [1380,320])await check(browser,width)}
 finally{await browser.close()}
 console.log('TEST '+engine+' recipient picker desktop and touch, explicit selection, isolation and draft review passed');
})().catch(e=>{console.error(e);process.exitCode=1});

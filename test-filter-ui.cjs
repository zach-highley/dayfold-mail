'use strict';
// TEST. The actual client talks only to memory-backed choices and delivery
// stores. All mail, accounts and routes are synthetic. No provider is present.
const assert=require('node:assert/strict');
const path=require('node:path');
const {store}=require('./choices.cjs');
const {delivery}=require('./delivery.cjs');
const {facets}=require('./facets.cjs');
const engine=process.env.ENGINE||'chromium',browserType=require('playwright')[engine];
const origin='https://test.invalid';
const now=Math.floor(Date.now()/1000);
const account={id:'a'.repeat(32),address:'reader@example.test',provider:'TEST'};
const items=[],ids={},finance={};
function add(key,category,subject,extra={}){
 const n=items.length+1,id=n.toString(16).padStart(32,'0');
 const row={id,account:account.id,name:'TEST sender '+n,sender:'sender'+n+'@example.test',
  subject,snippet:'TEST message '+n,header:'test'+n+'@example.test',time:now-n*120,
  reason:'',flagged:false,important:false,priority:false,unread:true,routine:false,old:false,
  category,categorySource:'rules',categoryRev:0};
 ids[key]=id;items.push({...row,...facets(row,category),...extra});
}
add('provider','updates','Flagged newsletter',{flagged:true});
add('local','updates','Studio dispatch');
add('ordinary','updates','Weekly newsletter');
add('developer','updates','Release notes');
add('service','updates','Account security alert');
add('important','updates','Member bulletin',{important:true});
add('priority','updates','Action needed',{priority:true,reason:'A'});
add('ai','updates','Studio digest',{categorySource:'ai',categoryRev:1});
add('restored','updates','Newsletter restored earlier');
add('returned','updates','Calendar reminder');
add('request','updates','Could you review the update?');
add('support','support','Please help with my order');
add('warm','warm','Thank you for the workshop');
add('personal','personal','Dinner this weekend');
for(const [key,subject] of Object.entries({receipts:'Invoice paid in full',bills:'Payment overdue',
 purchases:'Order confirmation',refunds:'Refund processed',statements:'Monthly statement',other:'Financial records'})){
 add(key,'finance',subject);
 assert.equal(items.at(-1).subfilter,key);
 finance[key]=ids[key];
}
add('london','travel','Flight to London in 2027',{trip:{place:'London',year:2027}});
add('london2','travel','Hotel in London in 2027',{trip:{place:'London',year:2027}});
add('londonOld','travel','Flight to London in 2026',{trip:{place:'London',year:2026}});
add('lisbon','travel','Train to Lisbon in 2027',{trip:{place:'Lisbon',year:2027}});
add('unknown','travel','Ticket confirmation');
const valid=new Set(Object.values(ids));
const updates=items.filter(r=>r.category==='updates').map(r=>r.id);
const travel=items.filter(r=>r.category==='travel').map(r=>r.id);
const all=[...valid],filtered=all.filter(id=>![ids.ordinary,ids.developer].includes(id));
const view=key=>'[data-view="'+key+'"]';
const row=id=>'.row[data-id="'+id+'"]';
const tab=key=>'#tabs [data-tab="'+key+'"]';
const policy='select[data-delivery="updates"]';

async function fixture(browser,width,read=[]){
 const phone=width<=740,errors=[],writes=[],changes=[];
 const choices=store(':memory:'),prefs=delivery(':memory:');
 const seed=(id,values)=>assert.equal(choices.set({id,rev:0,star:false,done:false,later:0,...values},valid,now),200);
 seed(ids.local,{star:true});
 seed(ids.returned,{later:now-25});
 seed(ids.restored,{done:true});
 seed(ids.restored,{rev:1});
 const page=await browser.newPage({viewport:{width,height:phone?844:900},isMobile:phone,hasTouch:phone,
  colorScheme:phone?'dark':'light'});
 page.setDefaultTimeout(5500);
 page.on('pageerror',e=>errors.push(e.message));
 const messages=items.map(r=>read.includes(r.id)?{...r,unread:false}:r);
 const inbox=()=>({at:now,indexTime:now,version:[prefs.version(),choices.version()].join('-'),
  accounts:[account],items:messages,delivery:prefs.read(),choices:choices.list(valid),capabilities:{read:false,send:false,drafts:false}});
 await page.route('**/*',r=>{
  const req=r.request(),url=new URL(req.url());
  if(url.origin!==origin){errors.push('unexpected origin');return r.abort()}
  if(!url.pathname.startsWith('/api/'))return r.fulfill({path:path.join(__dirname,'public',url.pathname==='/'?'index.html':url.pathname)});
  const action=url.pathname.slice(5);
  if(action==='inbox'||action==='status')return r.fulfill({json:inbox()});
  if(action==='settings'||action==='preferences')return r.fulfill({json:{cleanup:false,ai:false,available:false}});
  if(action==='connections')return r.fulfill({json:{managed:false}});
  if(action==='history')return r.fulfill({json:[]});
  const body=req.postDataJSON();
  if(action==='delivery'){
   if(Object.keys(body).length===0)return r.fulfill({json:prefs.read()});
   const result=prefs.change(body,now);
   writes.push({body,status:result.status});
   return r.fulfill({status:result.status,json:result.value||{}});
  }
  if(action==='choice'||action==='undo'){
   const status=choices[action==='choice'?'set':'undo'](body,valid,now);
   changes.push({action,body,status});
   return r.fulfill({status,json:{}});
  }
  errors.push('Unexpected API action '+action);
  return r.abort();
 });
 const open=async()=>{
  await page.goto(origin);
  await page.locator(row(ids.provider)).waitFor();
 };
 const idle=()=>page.waitForFunction(()=>!busy&&!loading);
 async function capture(label){
  if(process.env.TEST_DIR)await page.screenshot({
   path:path.join(process.env.TEST_DIR,'TEST-'+engine+'-'+width+'-'+label+'.png')});
 }
 async function fits(){
  const issues=await page.evaluate(()=>[...document.querySelectorAll('main,#list,#reader,#tools,dialog,.pref-scroll')]
   .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1).map(el=>el.id||el.className||el.tagName));
  assert.deepEqual(issues,[],'Unexpected horizontal overflow at '+width+'px');
 }
 async function sidebar(){
  if(phone&&await page.isVisible('#back'))await page.click('#back');
  if(await page.isVisible('#menu')&&!await page.isVisible('#closeMenu'))await page.click('#menu');
 }
 async function go(key){
  await sidebar();
  if(!await page.isVisible(view(key))&&await page.isVisible('#moreViews summary'))await page.click('#moreViews summary');
  await page.click(view(key));await idle();
 }
 async function compare(expected,label){
  await idle();
  const actual=await page.locator('.row').evaluateAll(rows=>rows.map(r=>r.dataset.id));
  assert.deepEqual(actual.sort(),expected.slice().sort(),label+' at '+width+'px');
  await fits();
 }
 async function settings(){
  await sidebar();await page.click('#settings');await page.click('#inboxSettings');
  await page.locator(policy).waitFor();await fits();
 }
 async function finish(){
  try{
   assert.deepEqual(errors,[]);
   assert(changes.every(c=>c.status===200));
  }finally{await page.close();choices.close();prefs.close()}
 }
 return {page,open,phone,go,sidebar,compare,settings,finish,writes,changes,prefs,choices,fits,capture};
}
async function subfilters(f){
 const {page:p,sidebar,go,compare}=f;
 await sidebar();
 assert.match(await p.textContent('#today'),/Daily Brief/i);
 await p.click('#today');
 await p.locator('#dialog[open]').waitFor();
 assert.match(await p.textContent('#dialog h2'),/Daily Brief/i);
 await f.capture('brief');
 await p.click('#dismiss');
 await go('asks');
 await compare([ids.request,ids.support],'asks span categories without including generic gratitude');
 await go('cat-finance');
 await compare(Object.values(finance),'Finance begins on All');
 assert.equal(await p.textContent(tab('All')+' span'),'6');
 await f.capture('finance');
 await p.focus(tab('bills'));await p.keyboard.press('Enter');
 assert.equal(await p.evaluate(()=>document.activeElement.dataset.tab),'bills');
 await p.keyboard.press('Enter');
 for(const [facet,id] of Object.entries(finance)){
  await p.click(tab(facet));await compare([id],facet);
 }
 await p.click(tab('All'));await compare(Object.values(finance),'Finance returns to All');
 await go('cat-travel');await compare(travel,'Travel includes ambiguous itineraries');
 await f.capture('travel');
 const group=label=>p.locator('#tabs [data-tab]').filter({hasText:label});
 assert.equal(await group('London · 2027').locator('span').textContent(),'2');
 await group('London · 2027').click();await compare([ids.london,ids.london2],'London grouped by destination and year');
 await group('London · 2026').click();await compare([ids.londonOld],'London previous year');
 await group('Lisbon · 2027').click();await compare([ids.lisbon],'same year, different place');
 await p.click(tab('All'));await compare(travel,'Travel returns to All');
 await go('cat-updates');await compare(updates,'Updates before filtering');
 await p.click(tab('service'));await compare([ids.service],'account alerts stay separate');
 await p.click(tab('developer'));await compare([ids.developer],'developer announcements');
 await go('inbox');await compare(all,'Inbox before filtering');
}
async function retainTabs({page:p,go,compare}){
 for(const [category,key,id] of [['finance','receipts',ids.receipts],['updates','developer',ids.developer],
  ['travel','London · 2026',ids.londonOld]]){
  await go('cat-'+category);
  await p.click(tab(key));
  await compare([id],'selected group');
  await p.click('#unread');
  await compare([],'Unread keeps the empty '+key+' selection');
  assert.equal(await p.textContent('#rows .empty'),'No unread messages here.');
  assert.equal(await p.getAttribute(tab(key),'aria-pressed'),'true');
  assert.match(await p.getAttribute(tab(key),'aria-label'),/, 0 unread$/);
  assert.equal(await p.textContent(tab(key)+' span'),'0');
  await p.click('#unread');
  await compare([id],'clearing Unread restores the same group');
 }
 await go('cat-finance');
 await p.focus(tab('statements'));
 await p.evaluate(()=>load(true));
 assert(await p.locator(tab('statements')).evaluate(button=>{
  const bounds=button.getBoundingClientRect(),rail=button.parentElement.getBoundingClientRect();
  return document.activeElement===button&&bounds.left>=rail.left-1&&bounds.right<=rail.right+1;
 }),'refresh must leave the keyboard-focused group visible');
 await p.keyboard.press('Enter');
 await compare([ids.statements],'Enter activates the restored tab');
}
async function keysAndFlags(f){
 const {page:p,go,phone,compare,changes}=f;
 await go('cat-updates');
 if(!phone){
  await p.focus(tab('newsletters'));await p.keyboard.press('Enter');
  const prior=changes.length;
  await p.keyboard.press('Delete');
  assert.equal(changes.length,prior,'tab focus protects against archive');
  await p.keyboard.press('j');
  assert.equal(await p.evaluate(()=>document.activeElement?.dataset.id===current()?.id),true);
  const selected=await p.locator('.row.selected').getAttribute('data-id');
  await p.keyboard.press('Delete');
  await p.waitForFunction(()=>!busy&&!loading);
  assert.equal(changes.at(-1).body.id,selected);
  assert.notEqual(await p.locator('.row.selected').getAttribute('data-id'),selected);
  await p.click('#toast button');await p.waitForFunction(()=>!busy&&!loading);
 }
 await go('inbox');await p.click(row(ids.ordinary));
 await p.click('#more');await p.click('#done');
 await p.waitForFunction(id=>!busy&&all.some(row=>row.id===id&&row.done),ids.ordinary);
 await go('check');await p.click(row(ids.ordinary));await p.click('#star');
 await p.waitForFunction(()=>!busy&&!loading);
 await p.click('#more');
 assert.match(await p.textContent('.action-description'),/^Archived in Dayfold/);
 await p.click('#dismiss');
 await go('star');await compare([ids.local,ids.provider,ids.ordinary],'flagging from Archive preserves the flag');
 await go('inbox');await compare(all.filter(s=>s!==ids.ordinary),'flag does not undo explicit archive');
 await go('check');await compare([ids.ordinary],'flagged archive stays in archive');
}
async function archive(f){
 const {page:p,go,phone,compare,changes,choices}=f;
 await p.fill('#search','weekly newsletter');
 await p.keyboard.press('Backspace');await p.keyboard.press('Delete');
 assert.equal(changes.length,0,'editing search must not archive a message');
 await p.keyboard.press('Escape');await go('inbox');
 await p.click(row(ids.provider));await f.fits();
 if(!phone){await p.locator('#tools #archive').waitFor();await p.click('#archive')}
 else{await p.click('#more');await p.click('#done')}
 await p.locator('#toast button').waitFor();
 await compare(all.filter(id=>id!==ids.provider),'explicitly archived provider flag leaves Inbox');
 await p.click('#toast button');
 await p.locator(row(ids.provider)).waitFor();await compare(all,'Undo returns provider flag');
 for(const key of ['Delete','Backspace']){
  await go('inbox');await p.click(row(ids.local));
  await p.keyboard.press(key);await p.locator('#toast button').waitFor();
  await compare(all.filter(id=>id!==ids.local),key+' archives selected local flag');
  const active=choices.list(valid).find(c=>c.id===ids.local);
  assert(active.done&&active.star,'Archive preserves local flag');
  await go('star');await compare([ids.local,ids.provider],'Flagged includes archived mail');
  await go('cat-updates');await compare(updates,'Archive preserves category membership');
  await go('check');await compare([ids.local],'Archive includes archived flag');
  await p.click(row(ids.local));await p.click('#more');await p.click('#done');
  await p.locator(row(ids.local)).waitFor({state:'detached'});
  await go('inbox');await compare(all,'Restore returns flagged row');
  assert(await p.locator(row(ids.local)+' .pinned').count());
 }
}
async function deliveryPolicy(f){
 const {page:p,go,compare,settings,prefs,writes,changes}=f;
 const before=changes.length;
 const switchTo=async(value,revision,undo=false)=>{
  if(undo)await p.click('#undoDelivery');
  else await p.selectOption(policy,value);
  await p.waitForFunction(({selector,value})=>{
   const el=document.querySelector(selector);
   return el&&!el.disabled&&el.value===value&&!document.querySelector('#dismiss').disabled;
  },{selector:policy,value});
  const body=undo?{revision,undo:true}:{revision,category:'updates',filterOnly:value==='filter'};
  assert.deepEqual(writes.at(-1),{body,status:200});
  assert.deepEqual(prefs.read(),{revision:revision+1,filterOnly:value==='filter'?['updates']:[]});
 };
 await settings();
 assert.equal(await p.inputValue(policy),'keep');
 assert.equal(await p.locator('select[data-delivery=other]').count(),0);
 await switchTo('filter',0);
 await f.capture('settings');
 await p.click('#dismiss');
 await go('inbox');await compare(filtered,'Keep flags, priorities, alerts, asks, restored and AI rows');
 await go('cat-updates');await compare(updates,'Updates still contains filter-only messages');
 await go('inbox');
 await p.fill('#search','weekly newsletter');await compare([ids.ordinary],'global search still finds filter-only mail');
 await p.keyboard.press('Escape');
 await p.reload();await p.locator(row(ids.provider)).waitFor();
 await compare(filtered,'saved delivery on reload');
 assert.equal(changes.length,before,'Filter only must not touch individual choices');
 const restored=filtered.concat(ids.ordinary);
 async function keepMessage(){
  await go('cat-updates');await p.click(row(ids.ordinary));await p.click('#more');
  await p.click('#restoreFiltered');await go('inbox');
  await compare(restored,'Keep this message restores only its target');
 }
 await keepMessage();
 await p.click('#toast button');await compare(filtered,'Undo Keep returns the message to filter only');
 await keepMessage();
 await p.reload();await p.locator(row(ids.provider)).waitFor();
 await compare(restored,'per-message override persists on reload');
 await settings();assert.equal(await p.inputValue(policy),'filter');
 await switchTo('keep',1,true);await switchTo('filter',2);await switchTo('keep',3);
 await p.click('#dismiss');await go('inbox');await compare(all,'Keep returns all eligible messages');
 assert.deepEqual(changes.slice(before).map(c=>[c.body.id,c.body.keep]),
  [true,false,true].map(keep=>[ids.ordinary,keep]),'Only the personal override writes a choice');

 // Simulate another device changing delivery while our Settings panel is open.
 await settings();
 assert.equal(prefs.change({revision:4,category:'updates',filterOnly:true},now).status,200);
 await p.selectOption(policy,'filter');
 await p.locator('.pref-feedback button').waitFor();
 assert.equal(writes.at(-1).status,409);
 await p.click('.pref-feedback button');await p.locator(policy).waitFor();
 assert.equal(await p.inputValue(policy),'filter','Reload reads current preference after conflict');
 await switchTo('keep',5);
 await p.click('#dismiss');await go('inbox');await compare(all,'post-conflict update uses the new revision');
 await settings();
 const sub='select[data-delivery="finance.receipts"]';
 await p.locator('.delivery-children summary').first().click();
 assert.equal(await p.inputValue(sub),'default');
 assert.equal(await p.locator('select[data-delivery="finance.bills"]').count(),0);
 await p.selectOption(sub,'filter');await p.getByText('Saved',{exact:true}).waitFor();
 assert.deepEqual(prefs.read(),{revision:7,filterOnly:['finance.receipts']});
 await f.capture('exceptions');
 await p.click('#dismiss');await go('inbox');
 await compare(all.filter(id=>id!==ids.receipts),'Receipts skip Inbox while bills remain');
 await go('cat-finance');await compare(Object.values(finance),'Receipts available from their filter');
 await settings();await p.locator('.delivery-children summary').first().click();
 assert.equal(await p.inputValue(sub),'filter');
 await p.selectOption(sub,'default');await p.getByText('Saved',{exact:true}).waitFor();
 assert.deepEqual(prefs.read(),{revision:8,filterOnly:[]});
 await p.click('#dismiss');await go('inbox');await compare(all,'Reset restores inheritance');
}
(async()=>{
 const browser=await browserType.launch();
 try{
  for(const width of [1376,390,320]){
   const keys=await fixture(browser,width,[ids.receipts,ids.developer,ids.londonOld]);
   try{await keys.open();await retainTabs(keys);await keysAndFlags(keys)}finally{await keys.finish()}
   const f=await fixture(browser,width);
   try{await f.open();await subfilters(f);await archive(f);await deliveryPolicy(f)}
   finally{await f.finish()}
  }
  console.log('TEST '+engine+' Daily Brief, Needs a Reply, Finance, Travel, Unread retention, keyboard focus, archive/undo, flags, delivery and restore passed');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});

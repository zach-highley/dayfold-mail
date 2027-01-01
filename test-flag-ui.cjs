'use strict';
// TEST. Same HTTP and SQLite code as a running server. No listening socket or
// provider. A desktop and a narrow phone share a fresh set of in-memory stores.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {join}=require('node:path');
const {handler}=require('./http.cjs');
const {project}=require('./sorting.cjs');
const {store}=require('./choices.cjs');
const {assistant}=require('./assistant.cjs');
const {delivery}=require('./delivery.cjs');
const {preferences}=require('./preferences.cjs');
const engine=process.env.ENGINE||'chromium';
const origin='https://flags.example.test';
const at=Math.floor(Date.now()/1000);
const account={id:'a'.repeat(32),provider:'TEST',address:'studio@example.test'};
const id=i=>String(i).padStart(32,'0');
function item(i,subject,snippet,other={}){
  return {id:id(i),account:account.id,time:at-20*i,sender:'dispatch@example.test',name:'TEST studio',
    header:'item'+i+'@example.test',flagged:false,routine:false,old:false,unread:true,priority:false,
    important:false,reason:'',subject,snippet,...other};
}
const old={old:true,time:at-32*86400,unread:false,routine:true,sender:'offers@example.test'};
const examples=[
  item(1,'Flight cancelled','Your flight AB123 to Lisbon has been cancelled.'),
  item(2,'TEST invitation','We would love to see you.',{important:true}),
  item(3,'Weekend sale','One weekend only.',old),
  item(4,'Weekend sale','This weekend only.',old),
  item(5,'Weekend sale','The promotion ends Sunday.',old),
  item(6,'TEST receipt for your order','Payment received. Thank you for your purchase.')
];
const row=n=>'.row[data-id="'+id(n)+'"]';
const selector=k=>'[data-view="'+k+'"]';

function server(t){
  const choices=store(':memory:'),display=preferences(':memory:'),rules=delivery(':memory:');
  const agent=assistant(':memory:',choices,null);
  t.after(()=>{agent.close();choices.close();display.close();rules.close()});
  const ids=new Set(examples.map(r=>r.id));
  const read=()=>({at,indexTime:at,accounts:[account],items:project(examples,[account],[])});
  const tick=()=>agent.tick({...read(),delivery:rules.read(),marks:display.marks(ids)},at);
  choices.set({id:id(4),rev:0,star:true,done:false,later:0},ids,at);
  display.mark({id:id(5),rev:0,state:'unread'},ids,at);
  assert.equal(tick(),0);
  const mail={capabilities:{read:true,send:false,drafts:false},async dispatch(action,input){
    if(action!=='message')return {status:403};
    return {status:200,value:{text:examples.find(r=>r.id===input.id).snippet,to:[account.address],cc:[],attachments:[]}};
  }};
  const serve=handler({origin,permitted:()=>true,read,mail,choices,display,delivery:rules,assistant:agent});
  const errors=[];
  async function route(r){
    const request=r.request(),url=new URL(request.url()),payload=request.postData();
    if(url.origin!==origin){errors.push('unexpected network');return r.abort()}
    const req=Readable.from(payload?[Buffer.from(payload)]:[],{objectMode:false});
    Object.assign(req,{socket:{remoteAddress:'TEST'},url:url.pathname,method:request.method(),
      headers:{...await request.allHeaders(),host:url.host}});
    const headers={},res={setHeader(k,v){headers[k]=v},writeHead(status,h){this.status=status;Object.assign(headers,h)},
      end(body){this.body=body}};
    await serve(req,res);
    if(res.status!==200&&!(req.url==='/api/flagging'&&res.status===409))errors.push([req.url,res.status]);
    return r.fulfill({status:res.status,headers,body:res.body||''});
  }
  return {tick,route,errors,choices,display,rules};
}

test('TEST automatic flags, user intent, filter counts and cleanup agree across devices',async t=>{
  const s=server(t);
  const browser=await require('playwright')[engine].launch();
  t.after(()=>browser.close());
  async function page(width){
    const p=await browser.newPage({viewport:{width,height:824},isMobile:width<600,hasTouch:width<600});
    p.setDefaultTimeout(6500);
    p.on('pageerror',e=>s.errors.push(e.message));
    await p.route('**/*',s.route);
    await p.goto(origin);
    await p.waitForSelector(row(1));
    return p;
  }
  const desktop=await page(1340),mobile=await page(375);
  const sync=p=>p.evaluate(()=>load(true));
  const prefs=async p=>{
    if(await p.locator('#menu').isVisible())await p.click('#menu');
    await p.click('#settings');await p.click('#inboxSettings');await p.waitForSelector('#autoFlags');
  };
  const wait=p=>p.waitForFunction(()=>!document.getElementById('dismiss')?.disabled);
  const toggle=async(p,key)=>{
    await p.click('label[for="'+key+'"]');
    await wait(p);
  };
  const capture=async(p,name)=>{
    if(!process.env.TEST_DIR)return;
    await p.screenshot({animations:'disabled',path:join(process.env.TEST_DIR,'TEST-flag-'+engine+'-'+name+'.png')});
  };
  assert.match(await desktop.textContent('#readerStatus'),/Auto-flagged.*travel change/);
  assert.match(await desktop.textContent(row(1)),/Auto-flagged/);
  assert.equal(await desktop.locator(row(2)+' .pinned').count(),0);
  await capture(desktop,'desktop');
  await prefs(mobile);await prefs(desktop);
  assert.equal(await desktop.isChecked('#autoFlags'),true);
  assert.equal(await desktop.isChecked('#clean'),false);
  await toggle(desktop,'autoFlags');
  assert.equal(s.choices.flagging().enabled,false);
  await toggle(mobile,'autoFlags'); // same version from the other device
  assert.match(await mobile.textContent('.pref-feedback'),/Reload/);
  await mobile.click('.pref-feedback button');
  await mobile.waitForSelector('#autoFlags');
  assert.equal(await mobile.isChecked('#autoFlags'),false);
  await toggle(mobile,'autoFlags');
  assert.equal(s.choices.flagging().revision,2);
  assert.equal(s.choices.flagging().enabled,true);
  await capture(mobile,'settings');
  await mobile.click('#reviewFlags');
  assert.equal(await mobile.inputValue('#search'),'is:auto-flagged');
  assert.equal(await mobile.locator('.row').count(),1);
  await mobile.click('#menu');await mobile.click(selector('inbox'));
  await desktop.selectOption('[data-delivery="finance"]','filter');await wait(desktop);
  assert.match(await desktop.textContent('#filterImpact'),/1 message skips/);
  await desktop.click('#dismiss');
  assert.equal(await desktop.locator(row(6)).count(),0);
  await desktop.click(selector('star'));
  assert.equal(await desktop.locator('.row').count(),2);
  await desktop.click(row(1));
  await desktop.click('#archive');
  await desktop.waitForFunction(()=>document.querySelector('.row')?.textContent.includes('Archived'));
  assert.equal(await desktop.locator(row(1)+' .pinned').count(),1);
  await sync(mobile);
  assert.equal(await mobile.locator(row(1)).count(),0);
  await mobile.click('#menu');await mobile.click(selector('star'));await mobile.click(row(1));
  assert.match(await mobile.textContent('#readerStatus'),/Archived/);
  await mobile.click('#archive');
  await mobile.waitForFunction(()=>document.querySelector('#readerStatus')?.textContent.includes('Auto-flagged'));
  await mobile.click('#star');
  await mobile.waitForFunction(()=>!document.querySelector('.row[data-id$="1"]'));
  s.tick();
  await sync(desktop);
  assert.equal(await desktop.locator(row(1)).count(),0);
  await desktop.click(selector('inbox'));
  assert.equal(await desktop.locator(row(1)).count(),1);
  await desktop.click(selector('old'));
  await desktop.click('[data-tab="Routine only"]');
  assert.deepEqual(await desktop.locator('.row').evaluateAll(nodes=>nodes.map(n=>n.dataset.id)),[id(3)]);
  await prefs(desktop);await toggle(desktop,'clean');await desktop.click('#dismiss');
  assert.equal(s.tick(),1);
  await sync(desktop);
  assert.equal(await desktop.locator('.row').count(),0);
  await desktop.click(selector('inbox'));
  assert.equal(await desktop.locator(row(3)).count(),0);
  examples[2].flagged=true;
  await sync(desktop);
  assert.equal(await desktop.locator(row(3)).count(),1);
  if(!await desktop.isVisible(selector('check')))await desktop.click('#moreViews summary');
  await desktop.click(selector('check'));
  assert.equal(await desktop.locator(row(3)).count(),0);
  examples[2].flagged=false;
  await sync(desktop);
  assert.equal(await desktop.locator(row(3)).count(),1);
  await prefs(desktop);await desktop.click('#history');
  await desktop.click('[data-undo="0"]');
  await desktop.waitForSelector('button:text("Restored")');
  assert.equal(s.tick(),0);
  await desktop.click('#dismiss');
  // A deliberate flag in Archive also restores an automatic move. A later
  // explicit Archive remains visible only under Flagged, filters and search.
  examples.push(item(7,'Weekend sale','Shop the sale.',old));
  assert.equal(s.tick(),1);
  await sync(desktop);
  await desktop.click(row(7));await desktop.click('#star');
  await desktop.waitForFunction(()=>!document.querySelector('.row[data-id$="7"]'));
  await desktop.click('#toast button');
  await desktop.waitForSelector(row(7));
  assert.equal(s.choices.cleanupHistory(new Set([id(7)]))[0].rev,3);
  examples.at(-1).important=true;
  await sync(desktop);
  await desktop.click(selector('inbox'));
  await desktop.click(row(7));await desktop.click('#star');
  await desktop.waitForSelector(row(7)+' .pinned');
  await desktop.click('#archive');
  await desktop.waitForFunction(()=>!document.querySelector('.row[data-id$="7"]'));
  await sync(mobile);
  await mobile.click('#menu');await mobile.click(selector('inbox'));
  assert.equal(await mobile.locator(row(7)).count(),0);
  await mobile.click('#menu');await mobile.click(selector('star'));
  assert.equal(await mobile.locator(row(7)).count(),1);
  assert.deepEqual(s.errors,[]);
});

'use strict';
// TEST only. Two isolated browsers share the real HTTP handler and in-memory
// Dayfold stores. All messages are fictional and no socket is opened.
const assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {join}=require('node:path');
const {handler}=require('./http.cjs');
const {mail}=require('./mail.cjs');
const {preferences}=require('./preferences.cjs');
const {store}=require('./choices.cjs');
const {delivery}=require('./delivery.cjs');
const engine=process.env.ENGINE||'chromium';
const origin='https://mail.example.test';
const account={id:'a'.repeat(32),address:'alex@example.test',provider:'TEST'};
const examples=[
 ['Iris Chen','A window seat in the studio','The first print came off the press this morning. That deep blue is just right.','personal'],
 ['Harbor Books','Notes from the reading room','*|MC_PREVIEW_TEXT|* The new shelves are in. https://preview.example.test/par','updates'],
 ['North Air','Lisbon flight confirmation','Your flight is confirmed. You can choose a seat any time before check-in.','travel'],
 ['Milo Silva','Cover approval','Could you review the final jacket design before lunch tomorrow?','support'],
 ['Anna Reed','Thank you for the workshop','I’ve been carrying my sketchbook everywhere since your class.','warm'],
 ['Pier Eight Paper','Your print order receipt','Your payment went through. We’ll send the paper on Monday.','finance'],
 ['Cedar Press','Sponsoring the next issue','Could we set up a call to discuss supporting the next print run?','sponsor'],
 ['Nora Kim','Dinner by the water','I booked the corner table for seven. See you there.','personal'],
 ['Studio West','Open studios this weekend','Meet the artists in the old warehouse on Saturday.','updates']
];
const content='Hi Alex,\n\n'+examples[0][2]+'\n\nI’ve left a second copy by the window so you can see how it looks in natural light. The paper has a little more texture than we expected, and it catches the ink beautifully.\n\nCome by after lunch if you have time. I’ll make coffee.\n\nIris';
const rows=examples.map(([name,subject,snippet,category],i)=>Object.freeze({
 id:(i+1).toString(16).padStart(32,'0'),account:account.id,name,subject,snippet,category,categorySource:'rules',
 header:'item'+i+'@example.test',sender:name.toLowerCase().replaceAll(' ','.')+'@example.test',
 priority:false,important:false,reason:'',old:false,routine:false,flagged:i===2,needsReply:i===3||i===6,
 unread:[0,1,2,4,6].includes(i),subfilter:i===5?'receipts':category==='updates'?'newsletters':'',
 ...(i===2?{trip:{place:'Lisbon',year:2027}}:{})
}));
const ids=new Set(rows.map(r=>r.id));
const row=i=>'.row[data-id="'+rows[i].id+'"]';
const dates=[
 ['10-31','ghost','Spooky season','Happy Halloween'],
 ['12-25','pine','Merry Christmas','Merry Christmas'],
 ['03-20','bloom','First blossoms','Hello, spring'],
 ['03-17','','',''],
 ['12-30','midnight','Almost 2027','Here’s to 2027']
];
const currentDay=dates.at(-1);
const stamp=day=>Date.parse('2026-'+day+'T14:30:00Z');

function server(){
 const display=preferences(':memory:'),choices=store(':memory:'),rules=delivery(':memory:');
 const errors=[],writes=[];
 let firstUnread=true,sequence=0,attempts=0;
 const transport=mail(':memory:',{read:async(_,message)=>{
  if(message.id===rows[1].id){
   if(++attempts===1)throw Error('TEST unavailable');
   if(attempts===2)return {text:' \u200d\u034f\ufeff',attachments:[],
    blocks:[{kind:'p',runs:[{text:'\u200b'}]}]};
   return {text:'TEST full body recovered.',attachments:[]};
  }
  if(message.id===rows[4].id)return {text:'',attachments:[{name:'TEST proof.pdf',size:1200,part:'1'}]};
  return {text:message.id===rows[0].id?content:message.snippet+' See you soon.',
   replyTo:message.sender,to:[account.address],cc:[],attachments:[]};
 }});
 const assistant={dispatch:async action=>{
  if(!['settings','preferences'].includes(action))errors.push('Unexpected action '+action);
  return {status:200,value:{available:false,ai:false,cleanup:false}};
 }};
 function route(peer,date){
  const at=Math.floor(Date.now()/1000);
  const read=()=>({at,indexTime:at,sequence,accounts:[account],items:rows.map((r,i)=>({
   ...r,unread:i?r.unread:firstUnread,time:date()-60*(i*16+3)}))});
  const serve=handler({origin,read,choices,delivery:rules,display,assistant,mail:transport,permitted:ip=>ip===peer});
  return async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.origin!==origin){errors.push('External request');return route.abort()}
   const data=request.postData();
   const req=Readable.from(data?[Buffer.from(data)]:[],{objectMode:false});
   Object.assign(req,{method:request.method(),url:url.pathname,socket:{remoteAddress:peer},
    headers:{...await request.allHeaders(),host:url.host}});
   const headers={};
   const response={setHeader(k,v){headers[k]=v},writeHead(status,h){this.status=status;Object.assign(headers,h)},
    end(value){this.body=value}};
   await serve(req,response);
   const {status}=response;
   let {body}=response;
   if(req.url==='/api/mark')writes.push({peer,...request.postDataJSON()});
   const unavailable=req.url==='/api/message'&&request.postDataJSON().id===rows[1].id;
   if(status!==200&&!(unavailable&&status===503))errors.push([req.url,status]);
   if(status===200&&req.url==='/api/inbox'){
    // Match the synthetic client calendar while the real server checks its own clock.
    body=JSON.stringify({...JSON.parse(body),at:date(),indexTime:date()});
   }
   return route.fulfill({status,body,headers});
  };
 }
 return {route,errors,writes,display,marks:()=>display.marks(ids),
  simulateMailboxUpdate(unread){firstUnread=unread;sequence++},
  close(){for(const service of [display,choices,rules,transport])service.close()}};
}

async function device(browser,s,phone){
 const p=await browser.newPage({viewport:phone?{width:390,height:844}:{width:1440,height:940},
  isMobile:phone,hasTouch:phone,colorScheme:phone?'dark':'light',locale:'en-US',timezoneId:'UTC',serviceWorkers:'block'});
 const peer=phone?'192.0.2.2':'192.0.2.1';
 let day=currentDay[0];
 p.setDefaultTimeout(6000);
 p.on('pageerror',e=>s.errors.push(e.message));
 await p.context().route('**/*',s.route(peer,()=>stamp(day)/1000));
 await p.clock.setFixedTime(new Date(stamp(day)));
 await p.goto(origin);await p.locator(row(0)).waitFor();
 if(!phone)await p.locator('.preview').getByText('Hi Alex,',{exact:false}).waitFor();
 const unread=async(i,flag)=>p.locator(row(i)+(flag?'.unread':':not(.unread)')).waitFor({state:'attached'});
 async function list(){
  await p.bringToFront();
  if(phone&&await p.isVisible('#back'))await p.click('#back');
  if(await p.isVisible('#closeMenu'))await p.click('#closeMenu');
 }
 async function sync(){
  await list();
  await Promise.all([p.waitForResponse(origin+'/api/inbox'),p.click('#sync')]);
  await p.waitForFunction(()=>!busy&&!loading);
 }
 async function sidebar(){
  await list();if(phone)await p.click('#menu');
 }
 async function open(i){
  await list();await p.click(row(i));
  if(i===1)await p.locator('#messageState').getByText(/Preview only/).waitFor();
  else await p.waitForFunction(text=>document.querySelector('.preview')?.textContent===text,
    i?rows[i].snippet+' See you soon.':content);
  assert(await p.evaluate(()=>document.hasFocus()&&!document.hidden));
 }
 async function setting(id,value){
  await sidebar();await p.click('#settings');await p.click(id==='seasonal'?'#layout':'#inboxSettings');
  const toggle=p.locator('#'+id);
  assert.equal(await toggle.isChecked(),!value);
  await toggle.click();await p.locator('.pref-feedback').getByText('Saved',{exact:true}).waitFor();
  assert.equal(await toggle.isChecked(),value);assert.equal(s.display.read()[id],value);
  await p.click('#dismiss');
 }
 async function capture(name){
  if(!process.env.TEST_DIR)return;
  await p.screenshot({path:join(process.env.TEST_DIR,'reading-'+engine+'-'+name+(phone?'-phone':'-desktop')+'.png')});
 }
 async function checkSeason([date,key,label,greeting],save=false){
  day=date;await p.clock.setFixedTime(new Date(stamp(day)));await sync();await sidebar();
  assert.equal(await p.getAttribute('html','data-season'),key);
  assert.equal(await p.textContent('#seasonLabel'),label);
  async function artwork(selector){
   const svg=p.locator(selector+' svg.season-art');
   if(!key){assert.equal(await svg.count(),0);return ''}
   const box=await svg.boundingBox();
   assert(box&&box.width>20&&box.height>15,'Visible illustration for '+date);
   assert(await svg.evaluate(node=>node.getBBox().width>10));
   return svg.innerHTML();
  }
  const svg=await artwork('#seasonArt');
  if(!phone){
   // The synthetic date change also replaces the timestamp on the
   // source row. Wait for the newly validated full body in that case.
   await p.waitForFunction(value=>document.querySelector('.preview')?.textContent===value,content);
   assert.equal(await p.textContent('.preview'),content);
   if(save&&key){
    await p.evaluate(()=>document.querySelector('#count').insertAdjacentHTML('afterend','<small class="test-watermark">&ensp;TEST</small>'));
    await capture(key);
    await p.evaluate(()=>document.querySelector('.test-watermark').remove());
   }
  }
  await p.click('#today');await p.locator('#dialog[open]').waitFor();
  assert.equal(await artwork('.brief-greeting'),svg);
  if(key)assert.equal(await p.textContent('.brief-greeting strong'),greeting);
  else assert.equal(await p.locator('.brief-greeting').count(),0);
  if(save&&key){
   await p.evaluate(()=>document.querySelector('#dialog h2').insertAdjacentHTML('beforeend',' <small class="test-watermark">TEST</small>'));
   await capture(key+'-brief');
  }
  await p.click('#dismiss');await list();return svg;
 }
 return {p,peer,unread,open,sync,setting,checkSeason,capture};
}

async function exercise(browser,s){
 const desktop=await device(browser,s,false),phone=await device(browser,s,true);
 const p=desktop.p,m=phone.p;
 await p.bringToFront();
 const quiet=async(page,total)=>{
  await page.waitForTimeout(1550);
  assert.equal(s.writes.length,total,'Unexpected automatic mark');
 };
 await quiet(p,0); // Initial desktop preview.
 assert.equal(await p.textContent('.preview'),content);
 for(const d of [desktop,phone]){
  const art=new Set();
  for(const day of dates)art.add(await d.checkSeason(day,true));
  assert.equal(art.size,dates.length);
 }
 await desktop.setting('seasonal',false);
 const hidden=[currentDay[0],'','',''];
 await desktop.checkSeason(hidden);await phone.checkSeason(hidden);
 await phone.setting('seasonal',true);await desktop.checkSeason(currentDay);
 assert.deepEqual(s.marks(),[]);
 await desktop.open(1);await quiet(p,0); // Retrieval failed. Only a preview is visible.
 assert.equal(await p.textContent('.preview'),'The new shelves are in. preview.example.test');
 assert.equal(await p.locator('.preview :is(button,a)').count(),0);
 assert(await p.isDisabled('#forward'));
 await p.click('#retryMessage');await p.locator('#retryMessage').waitFor();
 await quiet(p,0); // A successful envelope with only invisible characters is still a preview.
 assert(await p.isDisabled('#forward'));
 await p.click('#retryMessage');
 await p.getByText('TEST full body recovered.',{exact:true}).waitFor();
 assert(await p.isEnabled('#forward'));
 await p.click(row(4));
 await p.locator('[data-file]').waitFor();await quiet(p,0);
 assert.match(await p.textContent('#messageState'),/attachments/i);
 assert.equal(await p.textContent('.preview'),'');
 assert(await p.isDisabled('#forward'));
 await phone.open(0);await m.click('#back');await quiet(m,0); // Left before the dwell timer.
 await desktop.open(0);await p.click('#more');await p.click('#dismiss');await quiet(p,0);
 await desktop.open(0);await p.evaluate(()=>window.dispatchEvent(new Event('blur')));await quiet(p,0);
 const started=performance.now();
 await desktop.open(0);await desktop.unread(0,false);
 const elapsed=performance.now()-started;
 assert(elapsed>=1400,'Dwell before auto-read was '+elapsed+' ms');
 assert.deepEqual(s.writes,[{peer:desktop.peer,id:rows[0].id,rev:0,state:'read',automatic:true}]);
 assert.equal(await p.textContent('#count'),'4 unread');
 await phone.sync();await phone.unread(0,false);
 await phone.open(0);
 if(process.env.TEST_DIR){
  await m.evaluate(()=>document.querySelector('.eyebrow').insertAdjacentHTML('beforeend','<small class="test-watermark">TEST</small>'));
  await phone.capture('message');
 }
 await m.click('#more');
 assert.match(await m.textContent('#markMessage'),/Mark as Unread/);
 await m.click('#markMessage');await phone.unread(0,true);
 await desktop.sync();await desktop.unread(0,true);
 await m.bringToFront();await m.click('#toast button');await phone.unread(0,false);
 await desktop.sync();await desktop.unread(0,false);
 await m.bringToFront();await m.click('#more');await m.click('#followProvider');
 await phone.unread(0,true);await desktop.sync();await desktop.unread(0,true);
 await desktop.open(0);await quiet(p,4);
 assert.deepEqual(s.marks(),[{id:rows[0].id,rev:4,state:'provider'}]);
 assert.equal(await p.textContent('.preview'),content);
 // A later mailbox snapshot now controls the badge on both clients.
 for(const unread of [false,true]){
  s.simulateMailboxUpdate(unread);
  for(const d of [desktop,phone]){await d.sync();await d.unread(0,unread)}
 }
 await p.bringToFront();await p.click('#unread');await desktop.open(2);
 await quiet(p,4);await desktop.unread(2,true);await p.click('#unread');
 await p.fill('#search','-is:read');
 await desktop.open(2);await quiet(p,4);await desktop.unread(2,true);
 await p.fill('#search','');
 await phone.setting('markOpened',false);
 await desktop.sync();await desktop.open(2);await quiet(p,4);await desktop.unread(2,true);
 await desktop.setting('markOpened',true);
 await phone.sync();await phone.open(2);await phone.unread(2,false);
 await desktop.sync();await desktop.unread(2,false);
 assert.deepEqual(s.writes.slice(1,4).map(w=>[w.rev,w.state]),[[1,'unread'],[2,'read'],[3,'provider']]);
 assert.deepEqual(s.writes[4],{peer:phone.peer,id:rows[2].id,rev:0,state:'read',automatic:true});
 assert.equal(s.writes.length,5);
 assert.deepEqual(s.display.read(),{revision:4,seasonal:true,markOpened:true});
 assert.deepEqual(s.errors,[]);
}
(async()=>{
 const s=server(),browser=await require('playwright')[engine].launch();
 try{await exercise(browser,s)}
 finally{await browser.close();s.close()}
 console.log('TEST '+engine+' Dayfold read status, Undo, provider follow, cross-device settings and seasonal art passed');
})().catch(e=>{console.error(e);process.exitCode=1});

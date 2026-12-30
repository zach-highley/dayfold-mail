'use strict';
// TEST. No server, account, network transport, external browser or provider.
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs');
const engine=process.env.ENGINE||'chromium';
const origin='https://mail.example.test',remote='https://assets.example.test/studio.png';
const reserve='https://events.example.test/workshop?event=first-light&seats=2';
const plain='Join us for a morning of printmaking. Reserve your place at '+reserve+
 '\n\n'+('TEST workshop details, arrival times and access instructions.\n'.repeat(25));
const python='import json,sys; from providers.reader import reader_blocks; print(json.dumps(reader_blocks(sys.stdin.read(), {"harbor@example.test":"1.2"})))';
const project=input=>JSON.parse(execFileSync('python3',['-B','-c',python],{cwd:__dirname,input}));
const blocks=project(`
  <html><body><div id="mcPreviewText">TEST hidden preview</div>
  <table role="presentation"><tr><td>
    <img width="680" src="cid:harbor@example.test" alt="Sunrise across the harbor">
    <h1>First light on the water</h1>
    <p>Learn to cut and print a coastal landscape in two colors. We’ll bring the tools, ink and fresh coffee.</p>
    <p><strong>Saturday, January 16</strong> · 9–11 am<br>Pier 8 Print Studio · East Wharf</p>
    <table class="mcnButtonContentContainer" style="border-radius:8px;background-color:#0356ce">
     <tr><td class="mcnButtonContent"><a class="mcnButton" style="font-weight:bold;color:white"
       href="${reserve.replace('&','&amp;')}"><span>Reserve</span> your place</a></td></tr>
    </table>
    <p>Bringing a friend? <a href="https://events.example.test/details">See workshop details</a></p>
    <img width="36" height="36" src="${remote}" alt="Studio mark">
    <img width="1" height="1" src="https://assets.example.test/pixel">
  </td></tr></table></body></html>`);
const directions='https://events.example.test/map';
const mark='https://assets.example.test/mark.png',map='https://assets.example.test/map.png';
const retryBody=project(`
 <h2>TEST visit</h2>
 <a href="${directions}"><img src="cid:unavailable" alt="View arrival details" width="180"></a>
 <img src="cid:harbor@example.test" alt="TEST ticket" width="100">
 <img src="${map}" alt="TEST map" width="48">
 <img src="${mark}" alt="TEST mark" width="48">
 <img src="https://assets.example.test/pixel" width="1">`);
const responsive=project(`
 <style>.invite a{font-size:18px}</style>
 <div class="preheader"><a class="mcnButton" href="${directions}">TEST hidden</a></div>
 <table width="1" height="1"><tr><td><img src="https://assets.example.test/pixel"></td></tr></table>
 <p>TEST print pickup</p>
 <table><tr><td class="invite" style="font-size:0px">
   <p><span><a style="display:inline-block;padding:16px" href="${directions}">
    <div>View the map</div><strong>and directions to the print studio</strong>
   </a></span></p>
 </td></tr></table>`);
const now=Math.floor(Date.now()/1000);
const account={id:'a'.repeat(32),address:'alex@example.test',provider:'TEST'};
const items=[
 ['Dayfold Studio','An invitation to the print studio','A morning by the harbor, with fresh coffee and a print to take home.','updates'],
 ['Julia Vale','Our walk on Sunday','The new footpath is open. Shall we meet at the north gate?','personal'],
 ['Arthur Reed','Your book arrived','Thank you for the handwritten note. I’ve pinned it above my desk.','warm'],
 ['North Air','Your flight to Lisbon','Choose seats for your morning flight and check your bag allowance.','travel'],
 ['Studio Paper','Receipt for your order','Your order of cotton rag paper is ready to collect.','finance'],
 ['Maya Chen','Cover proofs','I think the blue ink works best. Could you check the final page?','support'],
 ['Orchard Press','Sponsoring the spring edition','We’d love to support your next print run. Are you taking sponsors?','sponsor'],
 ['Clara Wong','A note of thanks','Your drawings inspired me to start a sketchbook of my own.','warm'],
 ['Port Books','February reading list','Our booksellers share their picks for the shortest month.','updates'],
 ['Owen Fisher','Visiting next month','I found an earlier train. See you at the station at noon.','personal']
].map(([name,subject,snippet,category],i)=>({
 id:(i+1).toString(16).padStart(32,'0'),name,subject,snippet,category,account:account.id,
 sender:(i?name.toLowerCase().replace(/ /g,'.'):'hello')+'@example.test',header:'test'+i+'@example.test',
 time:now-[1,12,26,48,75,110,125,142,186,218][i]*60,categorySource:'rules',reason:'',
 needsReply:[1,5,6].includes(i),flagged:i===3,unread:[0,2,5,8].includes(i),priority:false,important:false,
 subfilter:i===4?'receipts':category==='updates'?'newsletters':'',trip:i===3?{place:'Lisbon',year:2027}:undefined
}));
const snapshot={accounts:[account],items,at:now,indexTime:now,version:'TEST',choices:[],
 capabilities:{read:true,send:false,drafts:true},delivery:{revision:0,filterOnly:[]}};

// Draw an original two-color print with sunlit highlights in a blank TEST canvas.
// The page receives it solely via the normal MIME part workflow.
async function printFixture(page){
 return page.evaluate(()=>{
  const paper=document.createElement('canvas');paper.width=1320;paper.height=420;
  const c=paper.getContext('2d');
  c.scale(2,2);
  const fill=(color,x,y,w,h)=>{c.fillStyle=color;c.fillRect(x,y,w,h)};
  const shape=(color,d)=>{c.fillStyle=color;c.fill(new Path2D(d))};
  const blue='#12435d',orange='#f17846',cream='#ffe6b6';
  fill(cream,0,0,660,210);
  c.beginPath();c.arc(434,95,60,0,Math.PI*2);c.fillStyle=orange;c.fill();
  fill(orange,0,122,660,88);
  shape(blue,'M0 65 Q56 50 128 81 T220 99 Q269 87 350 121 L0 123 M660 50 Q590 66 564 95 L483 121 H660');
  fill(blue,0,121,660,7);
  fill(blue,0,135,660,75);
  let seed=793;
  const random=()=>((seed=seed*16807%2147483647)/2147483647);
  for(let i=0;i<157;i++){
   const y=130+79*random(),x=random()*660;
   fill(Math.abs(x-434)<55?cream:orange,x,y,random()*57+3,random()*1.9+.3);
  }
  for(let y=122;y<210;y+=4)fill(cream,395+random()*42,y,35+random()*46,2.3);
  for(const [x,y,k] of [[167,139,1.45],[283,130,.7],[547,140,.52]]){
   c.save();c.translate(x,y);c.scale(k,k);
   shape(blue,'M-42 0H33L27 9H-33ZM-2 -81H0V0H-2Z');
   shape(cream,'M-5 -77L-5 -4H-41ZM3 -62L25 -6H3Z');
   shape(orange,'M-7 -65L-7 -7H-32Z');
   c.restore();
  }
  for(const [x,y] of [[255,58],[282,39],[318,49]]){
   c.save();c.translate(x,y);shape(blue,'M-12 -4 Q-4 -5 0 0 Q6 -5 13 -4 Q4 -2 0 4 Q-4 -2 -12 -4');c.restore();
  }
  const grain=c.getImageData(0,0,1320,420);
  for(let i=0;i<grain.data.length;i+=4){
   const value=Math.floor((random()-.5)*14);
   for(let j=0;j<3;j++)grain.data[i+j]+=value;
  }
  c.putImageData(grain,0,0);
  return paper.toDataURL('image/jpeg',.93).split(',')[1];
 });
}
async function verifyLink(page,selector,address){
 const attrs=await page.locator(selector).evaluate(a=>[a.tagName,a.href,a.target,a.relList.contains('noopener'),
  a.relList.contains('noreferrer'),a.referrerPolicy]);
 assert.deepEqual(attrs,['A',address,'_blank',true,true,'no-referrer']);
}
async function exercise(browser,phone){
 const width=phone?390:1440,height=phone?844:940;
 const context=await browser.newContext({viewport:{width,height},hasTouch:phone,isMobile:phone,
  colorScheme:phone?'dark':'light',serviceWorkers:'block'});
 const p=await context.newPage(),errors=[],parts=[],pictures=[],choices=[];
 const retried=[];
 let lookup=0;
 p.setDefaultTimeout(5500);
 p.on('pageerror',e=>errors.push(e.message));
 context.on('page',()=>errors.push('Unexpected new window'));
 const image=await printFixture(p),size=Buffer.byteLength(image,'base64');
 let consent=false,release;
 const hold=new Promise(resolve=>{release=resolve});
 const invitation={blocks,text:plain,attachments:[{name:'First light.jpg',size,part:'1.2'}]};
 const bodies=[
  invitation,
  {text:'TEST accessible plain fallback',blocks:[{kind:'unsupported',runs:[]}],attachments:[]},
  {text:'TEST alternative',blocks:[{kind:'p',runs:[
   {text:'TEST safe label',href:'mailto:invalid@example.test',button:true},
   {image:'http://assets.example.test/ignored',alt:'invalid'},
   {image:'part:7',alt:'TEST missing file'}
  ]}],attachments:[]},
  {text:'TEST restricted link',blocks:[{kind:'p',runs:[
   {text:'TEST copy only',href:origin+'/details'}
  ]}],attachments:[]},
  {text:'TEST print pickup',blocks:responsive,attachments:[]},
  {text:'TEST travel details',blocks:retryBody,attachments:invitation.attachments}
 ];
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),k=url.pathname;
  if(url.protocol==='blob:'&&url.href.startsWith('blob:'+origin+'/')&&req.resourceType()==='image')return route.continue();
  if(consent==='retry'&&[map,mark].includes(url.href)&&req.resourceType()==='image'){
   retried.push(url.href);
   assert.equal(req.headers().referer,undefined);
   if(url.href===map&&retried.filter(v=>v===map).length===1)return route.fulfill({status:503,body:''});
   return route.fulfill({path:path.join(__dirname,'public/icon.png')});
  }
  if(url.href===remote&&consent&&req.resourceType()==='image'){
   pictures.push({url:req.url(),referer:req.headers().referer});
   return route.fulfill({path:path.join(__dirname,'public/icon.png')});
  }
  const reject=()=>{errors.push(req.method()+' '+url.href);return route.abort()};
  if(url.origin!==origin)return reject();
  if(k==='/api/message'){
   const {id,part}=req.postDataJSON(),i=items.findIndex(r=>r.id===id);
   if(part==='1.2'&&i===5){
    if(++lookup===1)return route.fulfill({status:503,json:{}});
    return route.fulfill({json:{name:'TEST ticket.jpg',base64:image}});
   }
   if(part==='1.2'&&i===0){
    parts.push(part);
    if(parts.length===2)await hold;
    return route.fulfill({json:{name:'First light.jpg',base64:image}});
   }
   if(part||!bodies[i])return reject();
   return route.fulfill({json:{...bodies[i],replyTo:items[i].sender,to:[account.address],cc:[]}});
  }
  if(k==='/api/settings'||k==='/api/preferences')return route.fulfill({json:{ai:false,available:false,cleanup:false}});
  if(k==='/api/choice'){
   const change=req.postDataJSON();
   if(change.id!==items[0].id||!change.star||change.rev||choices.length)return reject();
   choices.push({...change,rev:1});
   return route.fulfill({json:{}});
  }
  if(k==='/api/inbox'||k==='/api/status')return route.fulfill({json:{...snapshot,choices}});
  if(req.method()!=='GET'||!/^\/(?:[\w.-]+)?$/.test(k))return reject();
  const file=path.join(__dirname,'public',k==='/'?'index.html':k);
  return fs.existsSync(file)?route.fulfill({path:file}):reject();
 });
 const row=i=>p.locator('.row[data-id="'+items[i].id+'"]');
 const open=async i=>{
  if(phone&&await p.isVisible('#back'))await p.click('#back');
  await row(i).click();
 };
 const loaded=alt=>p.waitForFunction(name=>{
  const img=[...document.querySelectorAll('.mail-picture')].find(el=>el.alt===name);
  return img?.complete&&img.naturalWidth>0;
 },alt);
 const launch=async(delay=false)=>{
  await p.goto(origin);
  if(process.env.LAYOUT){
   assert(['harbor','nightshift','paper'].includes(process.env.LAYOUT));
   await p.evaluate(layout=>{appearance=layout;applyAppearance()},process.env.LAYOUT);
  }
  await row(0).waitFor();
  if(phone&&process.env.TEST_DIR&&!delay){
   await p.evaluate(()=>document.querySelector('#list header').insertAdjacentHTML('beforeend','<small class="test-watermark">TEST</small>'));
   await p.screenshot({path:path.join(process.env.TEST_DIR,'reader-'+engine+'-list.png')});
  }
  if(phone)await open(0);
  if(delay){
   // Finish the MIME fetch while the formatted view is detached.
   await p.click('#viewMode');
   assert(!await p.isVisible('.mail-story'));
   await verifyLink(p,'.preview .message-url',reserve);
   release();
   await p.evaluate(async()=>{await message.queue});
   await p.click('#viewMode');
  }
  await loaded('Sunrise across the harbor');
 };
 try{
  await launch();
  assert.equal(await p.textContent('.mail-story h3'),'First light on the water');
  assert.equal(await p.textContent('.mail-action'),'Reserve your place');
  assert(!(await p.textContent('.mail-story')).includes('TEST hidden'));
  assert.equal(await p.locator('.mail-story a').count(),0);
  assert.equal(await p.locator('.mail-picture').count(),1);
  assert.deepEqual(parts,['1.2']);
  assert.deepEqual(errors,[]);assert.deepEqual(pictures,[]);
  await p.locator('.picture-consent button').waitFor();
  consent=true;
  await p.click('.picture-consent button');
  await loaded('Studio mark');consent=false;
  assert.deepEqual(pictures,[{url:remote,referer:undefined}]);
  assert(!await p.isVisible('.picture-consent'));
  assert(await p.evaluate(()=>['#reader','.preview','.mail-story'].every(s=>{
   const el=document.querySelector(s);return el.scrollWidth<=el.clientWidth+1;
  })));
  const cta=await p.locator('.mail-action').boundingBox();
  assert(cta&&cta.y>0&&cta.y+cta.height<=height,'CTA is visible at '+width);
  if(process.env.TEST_DIR){
   await p.evaluate(selector=>document.querySelector(selector).insertAdjacentHTML('beforeend',
    '<small class="test-watermark">TEST</small>'),phone?'.eyebrow':'.brand');
   await p.screenshot({path:path.join(process.env.TEST_DIR,'reader-'+engine+(phone?'-phone':'-desktop')+'.png')});
  }
  await p.click('.mail-action');
  assert.equal(await p.textContent('#webAddress'),reserve);
  await verifyLink(p,'#openAddress',reserve);
  await p.click('#dismiss');
  // Same-message updates preserve the open document and its picture consent.
  await p.setViewportSize({width,height:520});
  const scroll=()=>p.locator('#reader').evaluate(el=>el.scrollTop);
  await p.locator('#reader').evaluate(el=>{el.scrollTop=160});
  assert.equal(await scroll(),160);
  await p.evaluate(()=>load(true));
  assert.equal(await scroll(),160);
  assert(!await p.isVisible('#loadPictures'));
  await loaded('Studio mark');
  await p.click('#viewMode');
  assert((await p.textContent('.preview')).includes('morning of printmaking'));
  assert(!await p.isVisible('.mail-story'));
  await p.locator('#reader').evaluate(el=>{el.scrollTop=240});
  await p.click('#star');await p.locator('#toast button').waitFor();
  assert.equal(choices.length,1);
  assert.equal(await scroll(),240);
  assert.equal(await p.textContent('#viewMode'),'Formatted');
  await p.setViewportSize({width,height});
  await p.click('.preview .message-url');
  assert.equal(await p.textContent('#webAddress'),reserve);
  await p.click('#dismiss');await p.click('#viewMode');
  await loaded('Sunrise across the harbor');
  assert.deepEqual(parts,['1.2']);assert.equal(pictures.length,1);
  await open(1);
  await p.getByText('TEST accessible plain fallback',{exact:true}).waitFor();
  assert(!await p.isVisible('#viewMode'));
  await open(2);await p.getByText('TEST safe label',{exact:false}).waitFor();
  assert.equal(await p.locator('.mail-story a,.mail-story button,.mail-story img').count(),0);
  assert.equal(await p.textContent('.picture-slot'),'TEST missing file');
  await p.setViewportSize({width:phone?320:1920,height});
  await open(4);
  await p.locator('.mail-action').waitFor();
  assert.equal(await p.locator('.mail-action').count(),1);
  assert.equal(await p.textContent('.mail-action'),'View the map and directions to the print studio');
  assert.equal(await p.locator('.picture-consent,.picture-slot').count(),0);
  const column=await p.locator('.preview').boundingBox();
  assert(phone?column.width>=276:column.width<=600,'Appropriate message width at '+(phone?320:1920));
  if(phone)await p.evaluate(()=>document.documentElement.style.fontSize='120%');
  assert(await p.evaluate(()=>['#reader','.mail-story','.mail-action'].every(s=>{
   const el=document.querySelector(s);return el.scrollWidth<=el.clientWidth+1;
  })));
  await p.click('.mail-action');await verifyLink(p,'#openAddress',directions);
  await p.click('#dismiss');
  await p.setViewportSize({width,height});
  await open(5);
  await p.locator('#retryInline').waitFor();
  assert.equal(await p.textContent('.mail-action'),'View arrival details');
  await p.click('.mail-action');await verifyLink(p,'#openAddress',directions);await p.click('#dismiss');
  await p.click('#viewMode');await p.click('#viewMode');
  assert.equal(lookup,1);
  assert.deepEqual(retried,[]);
  await p.click('#retryInline');await loaded('TEST ticket');
  assert.equal(lookup,2);
  assert(!await p.isVisible('#retryInline'));
  assert.deepEqual(retried,[]);
  consent='retry';
  await p.click('#loadPictures');await loaded('TEST mark');
  await p.getByText(/Some pictures didn’t load/).waitFor();
  consent=false;
  await p.click('#viewMode');await p.click('#viewMode');
  await p.evaluate(()=>load(true));
  await p.evaluate(()=>document.querySelector('#loadPictures').click());
  assert.deepEqual([...retried].sort(),[map,mark].sort());
  consent='retry';await p.click('#loadPictures');await loaded('TEST map');consent=false;
  assert.equal(retried.length,3);assert.equal(retried[2],map);
  assert(!await p.isVisible('#loadPictures'));
  assert.equal(lookup,2);
  await p.addInitScript(()=>{globalThis.dayfoldExternalLinks=true;globalThis.dayfoldPictures=true});
  await launch(true);
  await verifyLink(p,'.mail-action',reserve);
  await verifyLink(p,'.mail-story .message-url','https://events.example.test/details');
  assert(await p.isVisible('.picture-consent button'));
  await p.click('#loadPictures');
  const nativeSlot=p.locator('.picture-slot[data-picture] img.mail-picture');
  assert.equal(await nativeSlot.count(),1);
  assert.equal(await nativeSlot.getAttribute('src'),null);
  assert.equal(await nativeSlot.evaluate(el=>el.parentNode.dataset.picture),remote);
  // The native reader cancels work when the story detaches. A retry always
  // uses the same trusted-click bridge, never the web image transport.
  const firstNative=await nativeSlot.elementHandle();
  await p.click('#viewMode');await p.click('#viewMode');
  await p.locator('#loadPictures').waitFor();
  assert.equal(await p.innerText('#loadPictures'),'Load Pictures');
  await p.click('#loadPictures');
  assert.equal(await firstNative.evaluate(img=>img.isConnected),false);
  assert.equal(await nativeSlot.getAttribute('src'),null);
  // Native failure replaces the unsourced placeholder with its alt text.
  await nativeSlot.evaluate(img=>{img.parentNode.textContent=img.alt});
  await p.getByText(/Some pictures didn’t load/).waitFor();
  assert.equal(await nativeSlot.count(),0);
  await p.click('#loadPictures');
  assert.equal(await nativeSlot.getAttribute('src'),null);
  const stale=await nativeSlot.elementHandle();
  await open(3);
  await stale.evaluate(img=>{img.parentNode.textContent=img.alt});
  assert.equal(await p.locator('#loadPictures').count(),0);
  await p.click('button.message-url');
  assert.equal(await p.textContent('#webAddress'),origin+'/details');
  assert.equal(await p.locator('#openAddress').count(),0);
  assert(await p.isVisible('#copyAddress'));
  assert.equal(p.url(),origin+'/');assert.equal(pictures.length,1);
  assert.deepEqual(parts,['1.2','1.2']);assert.deepEqual(errors,[]);
 }finally{release();await context.close()}
}
(async()=>{
 const browser=await require('playwright')[engine].launch();
 try{for(const phone of [false,true])await exercise(browser,phone)}
 finally{await browser.close()}
 console.log('TEST '+engine+' reader desktop + phone, pictures, consent, fallback, inspection and native links passed');
})().catch(e=>{console.error(e);process.exitCode=1});

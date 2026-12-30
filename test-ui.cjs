// TEST. Serve synthetic data to isolated desktop and phone browser contexts.
const chromium=require('playwright')[process.env.ENGINE||'chromium'];
const layout=process.env.LAYOUT||'harbor';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root='https://test.invalid';
const now=Math.floor(Date.now()/1000),items=[],accounts=[],choices=new Map();
const users=['studio','home','travel','updates','orders','archive','notes'];
for(let i=0;i<7;i++)accounts.push({id:'a'+i,provider:i?'Google':'iCloud',address:users[i]+'@example.test'});
const examples=[
 ['Maya Chen','First light on the coast','The new cover proofs are in. I keep coming back to the photograph with the small blue boat.','support'],
 ['Eli Park','Dinner on Thursday','I booked the little place across from the park. Seven works for us.','personal'],
 ['North Air','Your flight to Lisbon','Choose your seats for the morning flight. Check-in opens 24 hours before departure.','travel'],
 ['Leo Santos','Studio notes','The samples arrived this morning. Here are a few details worth a closer look.','updates'],
 ['Nina Patel','Thank you for the workshop','I took my camera out again for the first time in years. Your advice about light made all the difference.','warm'],
 ['Jordan Wells','Sponsoring the summer issue','Would you be open to a print partnership? We’d like to sponsor the next issue of Coast.','sponsor'],
 ['The Reading Room','An evening with June Ellis','Join us on Friday for a conversation about making books. The doors open at six.','updates'],
 ['Harbor Press','Receipt for your print order','Your deposit went through. The balance will be due when the books ship.','finance'],
 ['Claire Wong','A question about my order','Can I change the shipping address before the book goes out? I moved last week.','support'],
 ['Noah Reed','Field recordings','The harbour at dawn, plus a few minutes of rain. I left the ferry horn in the second clip.','other'],
 ['Sam Lowe','Weekend plans','The weather looks good for a long walk. Should we meet by the station?','personal'],
 ['Studio Arts','Your exhibition invitation','Opening night is next Saturday. You can bring a guest.','updates'],
 ['River Books','Monthly statement','The latest sales report and royalty breakdown are now available.','finance'],
 ['Elena Flores','Print proofs','I can send a replacement if you let me know which copy has a misprint.','support'],
 ['Atlas Weekly','New in the archive','Take a closer look at an early collection of city photographs.','updates'],
 ['Will Andersen','New address','I’ve moved closer to the park. Come visit when you’re in town.','personal'],
 ['Mika Gray','My favorite issue so far','The essay on the lighthouse keeper made my day. Thank you for publishing it.','warm'],
 ['Lou Martin','Found your scarf','I’ll leave it at the front desk for you.','personal'],
 ['Gallery Notes','Artist residency applications','Applications for the fall residency close on Friday.','updates']
];
const received=[0,7,15,18,24,36,48,63,75,82,95,123,165,205,230,265,287,298,318];
for(let i=0;i<200;i++){
 const [name,subject,snippet,category]=examples[i%examples.length];
 const days=i>130?31+i-131:Math.floor(i/examples.length);
 const time=now-received[i%examples.length]*60-days*86400;
 items.push({id:'d'+i,account:'a'+i%7,sender:name.toLowerCase().replaceAll(' ','.')+'@example.test',name,
   subject:days?subject+' · '+new Date(time*1000).toISOString().slice(5,10):subject,snippet,
   category,categorySource:'rules',categoryRev:0,time,unread:i===2||i===4||i%9===0,
   needsReply:i===0||i===13,subfilter:category==='updates'?'newsletters':category==='finance'?'statements':'',
   ...(category==='travel'?{trip:{place:'Lisbon',year:new Date().getFullYear()+1}}:{}),
   priority:i%8===0,important:false,flagged:false,reason:i%8===0?'A':'',old:i>130,header:'test'+i+'@example.test'});
}
items[14].snippet='<img src=x onerror=alert(1)> TEST';
const supportCount=items.filter(m=>m.category==='support').length;
const warmCount=items.filter(m=>m.category==='warm').length;
items[2].flagged=true;
items[3].flagged=true;
choices.set(items[3].id,{id:items[3].id,done:true,rev:1});
const link='https://proofs.example.test/view?tracking='+'dayfold'.repeat(100);
const recipients={replyTo:'proofs@example.test',to:['Studio@Example.test','maya@example.test','PROOFS@example.test'],
 cc:['MAYA@example.test','home@example.test','eli@example.test'],bcc:['hidden@example.test']};
const result=()=>({capabilities:{read:true,drafts:true,send:true},at:now,indexTime:now,version:'v'+choices.size,items,accounts,choices:[...choices.values()]});
(async()=>{
 const browser=await chromium.launch();
 const errors=[];
 let draft,submissions=0;
 try{
 async function device(w,h,bridge=false){
  const p=await browser.newPage({viewport:{width:w,height:h},hasTouch:w<740,isMobile:w<740});
  p.setDefaultTimeout(5500);p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',r=>{
   const req=r.request(),url=new URL(req.url());
   if(url.origin!==root){errors.push('external URL');return r.abort()}
   const k=url.pathname;
   if(k==='/accounts.css')return r.fulfill({contentType:'text/css',body:''});
   if(k==='/accounts.js'||k==='/ondevice.js')return r.fulfill({contentType:'text/javascript',body:''});
   if(['/api/brief','/api/suggest'].includes(k)){errors.push('unexpected server AI');return r.abort()}
   if(k==='/api/category'){
     const {id,rev,category}=req.postDataJSON();
     const m=items.find(row=>row.id===id);
     if(m.categoryRev!==rev)return r.fulfill({status:409,json:{}});
     Object.assign(m,{category:category||examples[items.indexOf(m)%examples.length][3],categorySource:category?'manual':'rules',categoryRev:rev+1});
     return r.fulfill({json:{}});
   }
   if(k==='/api/message'){
    const m=items.find(m=>m.id===req.postDataJSON().id);
    return r.fulfill({json:{replyTo:m.sender,...(m.id==='d0'?recipients:m.id==='d2'?{to:['invalid'],cc:[]}:{}),
      attachments:[],text:m.id==='d0'?
      'Hi Alex,\n\n'+m.snippet+' It feels like the right opening for the summer issue.\n\nCould you take one last look before Thursday? If the blue looks right to you, I’ll send it to the printer that afternoon.\n\nSee the cover proofs here: '+link+'\n\nMaya':m.snippet}});
   }
   if(k==='/api/settings'||k==='/api/preferences')return r.fulfill({json:{ai:false,cleanup:false,available:false}});
   if(k==='/api/save'){draft=req.postDataJSON();draft.state='draft';draft.rev++;return r.fulfill({json:draft})}
   if(k==='/api/drafts')return r.fulfill({json:[draft]});
   if(k==='/api/review')return r.fulfill({json:{token:'TEST',body:draft}});
   if(k==='/api/submit'){submissions++;return r.fulfill({json:{state:'accepted'}})}
   if(k==='/api/choice'){
    const c=req.postDataJSON();
    choices.set(c.id,{...c,rev:c.rev+1});
    return r.fulfill({json:{}});
   }
   if(k.startsWith('/api/'))return r.fulfill({json:result()});
   return r.fulfill({path:path.join(__dirname,'public',k==='/'?'index.html':k)});
  });
  await p.addInitScript(look=>localStorage.setItem('appearance',look),layout);
  if(bridge)await p.addInitScript(()=>{
    const status={available:true,enabled:false,reason:''};
    window.calls=[];
    window.dayfoldAI={
      async status(){return {...status}},
      async enable(enabled){status.enabled=enabled;return {...status}},
      async brief(rows){window.calls.push(['brief',rows.length]);return {text:'TEST local brief'}},
      async suggest(row){window.calls.push(['suggest',row.id]);return {text:'TEST local reply'}},
      async onSync(){window.calls.push(['sync'])}
    };
    window.openConnections=()=>{window.calls.push(['connections'])};
  });
  await p.goto(root+(bridge?'#connections':''));
  await p.locator('.row').first().waitFor({timeout:4000});
  return p;
 }
 const desktop=await device(1440,940),phone=await device(390,844);
 await desktop.getByText('Hi Alex,',{exact:false}).waitFor({timeout:5000});
 await desktop.evaluate(()=>document.querySelector('.brand').insertAdjacentHTML('beforeend','<small class="test-watermark">TEST</small>'));
 await phone.evaluate(()=>document.getElementById('count').insertAdjacentHTML('afterend','<small class="test-watermark">TEST</small>'));
 for(const [page,file] of [[desktop,'desktop'],[phone,'phone']]){
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.TEST_DIR)await page.screenshot({path:path.join(process.env.TEST_DIR,layout+(file==='phone'?'-phone':'')+'.png')});
 }
 const unread=items.filter(m=>m.unread&&!choices.get(m.id)?.done).length;
 assert.equal(await desktop.textContent('#count'),unread+' unread');
 assert.equal(await desktop.textContent('[data-view=inbox] .num'),String(unread));
 assert.equal(await desktop.textContent('[data-view=star] .num'),'2');
 await desktop.focus('[data-view=inbox]');
 await desktop.keyboard.press('ArrowDown');assert.equal(await desktop.evaluate(()=>document.activeElement.dataset.view),'asks');
 await desktop.focus('.row.selected');await desktop.keyboard.press('ArrowDown');
 assert.equal(await desktop.evaluate(()=>document.activeElement.dataset.id),'d1');
 await desktop.keyboard.press('ArrowUp');await desktop.locator('.message-url').waitFor();
 assert.equal(await desktop.evaluate(()=>document.activeElement.dataset.id),'d0');
 assert(await desktop.evaluate(()=>document.activeElement.matches(':focus-visible')));
 await phone.locator('.row').first().click();
 await phone.locator('.message-url').waitFor();
 await phone.evaluate(()=>document.getElementById('tools').insertAdjacentHTML('afterend','<small style="position:absolute;right:8px;top:60px" class="test-watermark">TEST</small>'));
 if(process.env.TEST_DIR)await phone.screenshot({path:path.join(process.env.TEST_DIR,layout+'-reader.png')});
 assert.equal(await desktop.locator('.message-url').textContent(),'proofs.example.test');
 assert.equal(await desktop.locator('#reader a').count(),0);
 await desktop.click('.message-url');assert.equal(await desktop.textContent('#webAddress'),link);
 await desktop.click('#dismiss');
 await desktop.click('#details');assert(!((await desktop.textContent('#dialog')).includes('hidden@example.test')));
 await desktop.click('#dismiss');
 for(const p of [desktop,phone]){
  await p.evaluate(()=>{
   document.querySelector('.preview').append('\nTEST'.repeat(65));
   document.getElementById('reader').scrollTop=2000;
  });
  assert.equal((await p.locator('#replyAll').boundingBox()).y<32,true);
  if(p===phone)await p.click('#replyAll');else await p.keyboard.press('Shift+r');
  assert.equal(await p.inputValue('#to'),'proofs@example.test, maya@example.test');
  assert.equal(await p.inputValue('#cc'),'eli@example.test');
  assert.equal(await p.inputValue('#bcc'),'');
  await p.click('#dismiss');await p.locator('#dialog').waitFor({state:'hidden'});
 }
 await phone.click('#back');
 await desktop.keyboard.press('Shift+f');
 assert((await desktop.inputValue('#text')).includes(link));
 assert.equal(await desktop.inputValue('#to'),'');
 await desktop.click('#dismiss');await desktop.locator('#dialog').waitFor({state:'hidden'});
 await desktop.click('#next');await desktop.waitForFunction(()=>!document.getElementById('forward').disabled);
 assert(await desktop.isDisabled('#replyAll'));
 await desktop.click('#next');await desktop.waitForFunction(()=>!document.getElementById('forward').disabled);
 assert(await desktop.isDisabled('#replyAll'));
 await desktop.locator('.row').first().click();
 await desktop.keyboard.press('Control+k');
 await desktop.keyboard.press('ArrowDown');
 assert.equal(await desktop.locator('#results .chosen').getAttribute('data-command'),'1');
 await desktop.keyboard.press('Escape');
 await desktop.click('#reply');assert.equal(await desktop.inputValue('#to'),'proofs@example.test');
 await desktop.fill('#text','TEST answer');
 await desktop.click('#save');
 await phone.click('#menu');await phone.click('#drafts');await phone.click('[data-draft]');
 assert.equal(await phone.inputValue('#text'),'TEST answer');
 await phone.click('#review');await phone.locator('#confirm').waitFor();
 assert.equal(submissions,0);await phone.click('#confirm');
 await phone.locator('#dialog').waitFor({state:'hidden'});
 assert.equal(submissions,1);await phone.click('#closeMenu');
 await desktop.keyboard.press('Control+k');await desktop.fill('#find','daily brief');await desktop.keyboard.press('Enter');
 await desktop.locator('#seeFocus').waitFor();await desktop.click('#dismiss');
 await desktop.click('[data-view=cat-support]');
 await desktop.click('#category');
 items[0].categoryRev++;
 await desktop.click('[data-category=warm]');
 await desktop.getByText('Changed on another device. Refreshing…',{exact:true}).waitFor();
 await desktop.waitForFunction(()=>!loading);
 assert.equal(items[0].category,'support');
 assert.equal(await desktop.locator('.row').count(),supportCount);
 await desktop.click('#category');await desktop.click('[data-category=warm]');
 await desktop.getByText('Filed under Warm & Fuzzy',{exact:true}).waitFor();
 await desktop.waitForFunction(expected=>document.querySelectorAll('.row').length===expected,supportCount-1);
 await desktop.click('[data-view=cat-warm]');
 await desktop.click('#category');
 await desktop.click('[data-category=""]');
 await desktop.waitForFunction(expected=>document.querySelectorAll('.row').length===expected,warmCount);
 await desktop.click('[data-view=inbox]');
 await desktop.keyboard.press('f');
 await desktop.locator('#toast button').waitFor({timeout:2500});
 await phone.reload();
 await phone.click('#menu');
 await phone.click('[data-view=star]');
 assert.equal(await phone.locator('.row').count(),3);
 await phone.locator('.row').first().click();
 await phone.click('#more');await phone.click('#later');
 await phone.click('[data-when="1"]');
 await phone.locator('#toast button').waitFor({timeout:2500});
 assert(choices.get('d0').later>now);
 await phone.click('#toast button');
 await phone.waitForFunction(()=>document.getElementById('toast').textContent==='Undone');
 assert.equal(choices.get('d0').later,0);
 await desktop.reload();
 await desktop.locator('.row').first().waitFor();
 await desktop.keyboard.press('j');
 assert.equal(await desktop.locator('#reader h2').first().textContent(),examples[1][1]);
 await desktop.keyboard.press('e');
 await desktop.locator('#toast button').waitFor();
 assert(choices.get('d1').done);
 await desktop.fill('#search','onerror');
 assert.equal(await desktop.locator('#reader img').count(),0);
 await desktop.keyboard.press('Escape');
 await desktop.click('[data-view=old]');
 await desktop.getByText('Routine only',{exact:true}).click();
 assert.equal(await desktop.locator('.row').count(),0);
 await desktop.click('[data-view=inbox]');
 await desktop.evaluate(()=>document.getElementById('rows').scrollTop=9000);
 await desktop.waitForFunction(()=>document.querySelectorAll('.row').length>65);
 await desktop.click('#settings');await desktop.click('#aiSettings');await desktop.locator('#ai').waitFor();
 assert(await desktop.isDisabled('#ai'));
 await desktop.click('#layout');await desktop.click('[data-look=auto]');
 for(const [colorScheme,look] of [['dark','nightshift'],['light','harbor']]){
  await desktop.emulateMedia({colorScheme});
  await desktop.waitForFunction(expected=>document.documentElement.dataset.layout===expected,look);
 }
 await desktop.click('#connections');
 await desktop.locator('.account-mount').getByText('studio@example.test',{exact:true}).waitFor();
 await desktop.click('#dismiss');
 await desktop.keyboard.press('Control+k');await desktop.fill('#find','sponsor');await desktop.keyboard.press('Enter');
 await desktop.locator('h1').getByText('Sponsorships',{exact:true}).waitFor();
 await desktop.fill('#search','is:flagged');assert.equal(await desktop.locator('.row').count(),3);
 await desktop.keyboard.press('Escape');
 await desktop.click('#moreViews summary');await desktop.click('[data-view=check]');
 assert(await desktop.locator('.row').count()>=2);
 await phone.click('#back');await phone.click('#menu');
 await phone.click('[data-view=cat-support]');
 assert.equal(await phone.locator('.row').count(),supportCount);
 await phone.locator('.row').first().click();
 await phone.click('#category');await phone.click('[data-category=personal]');
 await phone.waitForFunction(expected=>document.querySelectorAll('.row').length===expected,supportCount-1);
 // Browser-only bridge double. No native service or actual AI requests.
 const native=await device(1210,800,true);
 await native.waitForFunction(()=>window.calls.some(c=>c[0]==='connections'));
 assert(await native.isHidden('#suggest'));
 await native.click('#aiSettings');await native.check('#ai');
 await native.locator('.pref-feedback').getByText('Saved').waitFor();await native.click('#dismiss');
 await native.locator('#suggest').waitFor();
 await native.click('#today');await native.getByText('TEST local brief',{exact:true}).waitFor();
 await native.click('#dismiss');
 // Leaving the single-column reader cancels the intent to open a reply.
 await native.setViewportSize({width:320,height:730});
 await native.locator('.row').first().click();
 await native.evaluate(()=>{
  const real=dayfoldAI.suggest;
  dayfoldAI.suggest=()=>new Promise(resolve=>{window.finishDraft=()=>{
   dayfoldAI.suggest=real;resolve({text:'TEST late suggestion'});
  }});
 });
 await native.click('#suggest');await native.click('#back');
 await native.evaluate(()=>window.finishDraft());
 await native.waitForFunction(()=>!document.getElementById('suggest').disabled);
 assert.equal(await native.locator('dialog[open]').count(),0);
 await native.locator('.row').first().click();
 await native.click('#suggest');
 await native.locator('#text').waitFor();
 assert.equal(await native.inputValue('#text'),'TEST local reply');
 const calls=await native.evaluate(()=>window.calls);
 assert(calls.some(([k])=>k==='sync'));
 assert(calls.some(([k,n])=>k==='brief'&&n===12));
 assert(calls.some(([k,id])=>k==='suggest'&&id==='d0'));
 await native.close();
 for(const width of [320,375,740,741,820,1051,1180]){
   const devicePage=await device(width,756);
   const fits=async()=>assert.deepEqual(await devicePage.evaluate(()=>
     [...document.querySelectorAll('main,aside,#dock,#tools,.body,#list,#rows,#reader,dialog')].filter(
       el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1).map(el=>el.id||el.tagName)),[]);
   const scale=async size=>devicePage.evaluate(size=>document.documentElement.style.fontSize=size,size);
   for(const size of ['','22.5px','30px']){await scale(size);await fits()}
   await scale('');
   if(width<=740)await devicePage.locator('.row').first().click();
   for(const size of ['','22.5px','30px']){await scale(size);await fits()}
   await scale('');
   await devicePage.click('#category');
   await fits();
   await devicePage.close();
 }
 assert.deepEqual(errors,[]);
 console.log('TEST desktop, phone, Reply All, Forward, link inspection, filters, category edits, automatic appearance, cross-device flags, Later, Undo, keyboard, Archive, search, safe text and paging passed');
 }finally{await browser.close()}
})();

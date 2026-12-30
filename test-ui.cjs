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
 ['Maya Chen','First light on the coast','The new cover proofs are in. I keep coming back to the photograph with the small blue boat.'],
 ['Eli Park','Dinner on Thursday','I booked the little place across from the park. Seven works for us.'],
 ['North Air','Your flight to Lisbon','You can now choose your seats for the morning flight.'],
 ['Leo Santos','Studio notes · Week 18','The samples arrived this morning. Here are a few details worth a closer look.'],
 ['Ada Kim','The print run is ready','We finished a day ahead of schedule.'],
 ['Noah Wells','Field recordings','The harbour at dawn, plus a few minutes of rain.'],
 ['The Reading Room','An evening with June Ellis','Join us for an informal conversation about making books.']
];
for(let i=0;i<200;i++){
 const [name,subject,snippet]=examples[i%7];
 items.push({id:'d'+i,account:'a'+i%7,sender:name.toLowerCase().replaceAll(' ','.')+'@example.test',name,subject,snippet,
   time:now-i*1460,unread:i%3!==1,priority:i%8===0,reason:'A',old:i>130,header:'test'+i+'@example.test'});
}
items[14].snippet='<img src=x onerror=alert(1)> TEST';
const result=()=>({capabilities:{read:true,drafts:true,send:true},at:now,indexTime:now,version:'v'+choices.size,items,accounts,choices:[...choices.values()]});
(async()=>{
 const browser=await chromium.launch();
 const errors=[];
 let draft,submissions=0;
 try{
 async function device(w,h){
  const p=await browser.newPage({viewport:{width:w,height:h},hasTouch:w<740,isMobile:w<740});
  p.setDefaultTimeout(5500);p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',r=>{
   const req=r.request(),url=new URL(req.url());
   if(url.origin!==root){errors.push('external URL');return r.abort()}
   const k=url.pathname;
   if(k==='/api/message'){
    const m=items.find(m=>m.id===req.postDataJSON().id);
    return r.fulfill({json:{replyTo:m.sender,attachments:[],text:m.id==='d0'?
      'Hi Alex,\n\n'+m.snippet+' It feels like the right opening for the summer issue.\n\nCould you take one last look before Thursday? If the blue looks right to you, I’ll send it to the printer that afternoon.\n\nMaya':m.snippet}});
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
  await p.addInitScript(look=>localStorage.setItem('layout',look),layout);
  await p.goto(root);
  await p.locator('.row').first().waitFor({timeout:4000});
  return p;
 }
 const desktop=await device(1440,940),phone=await device(390,844);
 await desktop.getByText('Hi Alex,',{exact:false}).waitFor({timeout:5000});
 await desktop.evaluate(()=>document.querySelector('.brand').insertAdjacentHTML('beforeend','<small class="test-watermark">TEST</small>'));
 await phone.evaluate(()=>document.getElementById('count').textContent='TEST');
 for(const [page,file] of [[desktop,'desktop'],[phone,'phone']]){
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.TEST_DIR)await page.screenshot({path:path.join(process.env.TEST_DIR,layout+(file==='phone'?'-phone':'')+'.png')});
 }
 await desktop.click('#reply');
 await desktop.fill('#text','TEST answer');
 await desktop.click('#save');
 await phone.click('#menu');await phone.click('#drafts');await phone.click('[data-draft]');
 assert.equal(await phone.inputValue('#text'),'TEST answer');
 await phone.click('#review');await phone.locator('#confirm').waitFor();
 assert.equal(submissions,0);await phone.click('#confirm');
 await phone.locator('#dialog').waitFor({state:'hidden'});
 assert.equal(submissions,1);await phone.click('#closeMenu');
 await desktop.keyboard.press('Control+k');await desktop.fill('#find','today');await desktop.keyboard.press('Enter');
 await desktop.locator('#seeFocus').waitFor();await desktop.click('#dismiss');
 await desktop.locator('[data-tab=Focus]').click();
 assert.equal(await desktop.locator('.row').count(),25);
 await desktop.keyboard.press('f');
 await desktop.locator('#toast button').waitFor({timeout:2500});
 await phone.reload();
 await phone.click('#menu');
 await phone.click('[data-view=star]');
 assert.equal(await phone.locator('.row').count(),1);
 await phone.locator('.row').first().click();
 await phone.click('#later');
 await phone.click('[data-when="1"]');
 await phone.locator('#toast button').waitFor({timeout:2500});
 assert(choices.get('d0').later>now);
 await phone.click('#toast button');
 await phone.waitForFunction(()=>document.getElementById('toast').textContent==='Undone');
 assert.equal(choices.get('d0').later,0);
 await desktop.reload();
 await desktop.locator('.row').first().waitFor();
 await desktop.keyboard.press('j');
 assert.equal(await desktop.locator('h2').first().textContent(),examples[1][1]);
 await desktop.keyboard.press('e');
 await desktop.locator('#toast button').waitFor();
 assert(choices.get('d1').done);
 await desktop.fill('#search','onerror');
 assert.equal(await desktop.locator('#reader img').count(),0);
 await desktop.keyboard.press('Escape');
 await desktop.click('[data-view=old]');
 await desktop.getByText('Routine only',{exact:false}).click();
 assert.equal(await desktop.locator('.row').count(),0);
 await desktop.click('[data-view=inbox]');
 await desktop.evaluate(()=>document.getElementById('rows').scrollTop=9000);
 await desktop.waitForFunction(()=>document.querySelectorAll('.row').length>65);
 assert.deepEqual(errors,[]);
 console.log('TEST desktop, phone, Focus, cross-device pins, Later, Undo, keyboard, Done, search, safe text and paging passed');
 }finally{await browser.close()}
})();

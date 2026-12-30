'use strict';
// TEST. Real composer and draft storage, synthetic pages, in-memory SQLite, fake delivery.
const assert=require('node:assert/strict');
const path=require('node:path');
const {mail}=require('./mail.cjs');
const browserType=require('playwright')[process.env.ENGINE||'chromium'];
const root='https://test.invalid';
const snapshot={
  at:Math.floor(Date.now()/1000),indexTime:Math.floor(Date.now()/1000),
  accounts:[{id:'a1',address:'sender@example.test',provider:'TEST'}],
  version:'TEST',items:[],choices:[],capabilities:{drafts:true,send:true,read:false}
};

(async()=>{
 const browser=await browserType.launch();
 const submissions=[],errors=[],writes=[],reviews=[];
 let accepted=true;
 const app=mail(':memory:',{send:async body=>{submissions.push(body);return accepted}});
 const dispatch=(action,input)=>app.dispatch(action,input,snapshot,'TEST',snapshot.at);
 let paused,failNext=false;
 const pause=()=>{
   const {promise:wait,resolve:resume}=Promise.withResolvers();
   const {promise:started,resolve:begin}=Promise.withResolvers();
   paused={wait,begin};
   return {resume,started};
 };
 const page=await browser.newPage();
 page.setDefaultTimeout(5000);
 page.on('pageerror',e=>errors.push(e.message));
 try{
   await page.route('**/*',async route=>{
     const req=route.request(),url=new URL(req.url());
     if(url.origin!==root){errors.push('Unexpected network request');return route.abort()}
     if(!url.pathname.startsWith('/api/'))
       return route.fulfill({path:path.join(__dirname,'public',url.pathname==='/'?'index.html':url.pathname)});
     const action=url.pathname.slice(5);
     if(['inbox','status'].includes(action))return route.fulfill({json:snapshot});
     if(action==='preferences')return route.fulfill({json:{ai:false,cleanup:false}});
     const input=req.postDataJSON();
     if(action==='save'){
       writes.push(input);
       if(paused){const {wait,begin}=paused;paused=null;begin();await wait}
       if(failNext){failNext=false;return route.fulfill({status:503,json:{}})}
     }
     if(action==='review')reviews.push(input);
     const result=await dispatch(action,input);
     return route.fulfill({status:result.status,json:result.value??{}});
   });
   const saved=()=>page.waitForFunction(()=>document.querySelector('#composeStatus')?.textContent==='Draft saved');
   const closed=()=>page.locator('#dialog').waitFor({state:'hidden'});
   const hidden=async value=>page.evaluate(value=>{
     Object.defineProperty(document,'hidden',{configurable:true,value});
     document.dispatchEvent(new Event('visibilitychange'));
   },value);
   const debounce=()=>page.waitForTimeout(700);
   await page.goto(root);
   await page.locator('#views button').first().waitFor();
   await page.click('#compose');
   await page.keyboard.press('Escape');
   await closed();
   assert.equal(writes.length,0);

   // A slow save must not lock typing, duplicate writes, or review old text.
   await page.click('#compose');
   const first=pause();
   await page.fill('#to','person@example.test');
   await page.fill('#subject','TEST reply');
   await page.fill('#text','TEST first');
   await first.started;
   assert.equal(writes.length,1);
   assert(await page.isEditable('#text'));
   await page.fill('#text','TEST newer');
   await debounce();
   await page.fill('#text','TEST newest');
   await page.click('#review');
   assert.equal(writes.length,1);
   assert.equal(reviews.length,0);
   first.resume();
   await page.locator('#confirm').waitFor();
   assert.deepEqual(writes.map(w=>[w.rev,w.text]),[[0,'TEST first'],[1,'TEST newest']]);
   assert.deepEqual(reviews,[{id:writes[0].id,rev:2}]);
   assert.match(await page.innerText('#dialog'),/TEST newest/);
   assert.equal(submissions.length,0);
   await page.click('#edit');
   assert.equal(await page.inputValue('#text'),'TEST newest');
   await page.fill('#text','TEST final');
   await saved();
   await page.click('#review');
   await page.locator('#confirm').waitFor();
   assert.equal(reviews[1].rev,3);
   assert.equal(writes.length,3);
   await page.evaluate(()=>document.getElementById('confirm').click());
   assert.equal(submissions.length,0);
   await page.click('#confirm');
   await closed();
   assert.deepEqual(submissions.map(s=>s.text),['TEST final']);

   // Visibility flushes immediately. Closing during another save drains edits.
   await page.click('#compose');
   const second=pause();
   await page.fill('#text','TEST background');
   await hidden(true);
   await second.started;
   await hidden(false);
   await page.fill('#text','TEST edit after return');
   await page.keyboard.press('Escape');
   assert(await page.isVisible('#dialog'));
   second.resume();
   await closed();
   assert.deepEqual(writes.slice(-2).map(w=>[w.rev,w.text]),[[0,'TEST background'],[1,'TEST edit after return']]);

   // A second writer wins. Keep local edits visible until explicitly copied.
   await page.click('#drafts');
   await page.click('[data-draft]');
   assert.equal(await page.inputValue('#text'),'TEST edit after return');
   const other={...writes.at(-1),rev:2,text:'TEST remote'};
   assert.equal((await dispatch('save',other)).status,200);
   await page.fill('#text','TEST mine');
   await page.getByText('Save as new draft',{exact:true}).waitFor();
   const attempts=writes.length;
   assert(await page.isDisabled('#review'));
   await page.fill('#text','TEST my final edits');
   await hidden(true);
   await hidden(false);
   await debounce();
   assert.equal(writes.length,attempts);
   await page.click('#save');
   await closed();
   assert.notEqual(writes.at(-1).id,other.id);
   assert.equal(writes.at(-1).rev,0);
   const list=(await dispatch('drafts',{})).value;
   assert.deepEqual(list.map(d=>d.text).sort(),['TEST my final edits','TEST remote']);

   // Transient failures retain the form. A user-directed retry reuses its revision.
   await page.click('#compose');
   failNext=true;
   await page.fill('#text','TEST retry');
   await page.getByText('Retry save',{exact:true}).waitFor();
   assert.equal(await page.inputValue('#text'),'TEST retry');
   await page.click('#save');
   await closed();
   assert.deepEqual(writes.at(-1),writes.at(-2));
   await page.click('#compose');
   await page.fill('#text','TEST native close');
   const flushed=page.waitForResponse(root+'/api/save');
   await page.evaluate(()=>document.getElementById('dialog').close());
   await flushed;
   assert.equal(writes.at(-1).text,'TEST native close');
   assert.equal(submissions.length,1);
   // Exercise the real SQLite file store and thread validation. Nothing crosses
   // a network boundary and the transport only records submitted fixtures.
   const replyId='a'.repeat(32),subject='TEST proof';
   Object.assign(snapshot,{senders:['a1'],richSenders:['a1'],items:[{id:replyId,subject,account:'a1',sender:'test@example.test',
     time:snapshot.at,snippet:'TEST fixture',name:'TEST sender',header:'test@example.test'}]});
   await page.waitForFunction(()=>!loading);await page.evaluate(()=>load(true));
   await page.locator('.row').first().waitFor();
   await page.evaluate(({replyId,subject})=>compose({from:'sender@example.test',to:['person@example.test'],
    subject:'Re: '+subject,replyId,text:'TEST integrated reply'}),{replyId,subject});
   const bytes=Buffer.from('TEST integrated attachment');
   await page.setInputFiles('#filePicker',[{name:'TEST note.txt',mimeType:'text/plain',buffer:bytes}]);
   await page.locator('[data-remove]').waitFor();await saved();
   const newest=(await dispatch('drafts',{})).value.find(r=>r.replyId===replyId);
   assert(newest);assert(!('base64' in newest.attachments[0]));
   const file=newest.attachments[0].id;
   await page.click('#dismiss');await closed();
   await page.click('#drafts');await page.locator('[data-draft]').filter({hasText:subject}).click();
   const downloaded=page.waitForEvent('download');await page.click('[data-download]');
   assert.equal((await downloaded).suggestedFilename(),'TEST note.txt');
   await page.fill('#text','TEST updated reply');await saved();
   assert.deepEqual(writes.at(-1).attachments,[{id:file}]);
   await page.click('#review');await page.locator('#confirm').waitFor();
   assert.equal(submissions.length,1);
   await page.click('#confirm');await closed();
   assert.deepEqual(submissions[1].attachments,[{name:'TEST note.txt',type:'text/plain',base64:bytes.toString('base64')}]);
   assert.equal(submissions[1].replyId,replyId);
   assert.equal(submissions[1].text,'TEST updated reply');
   assert.equal((await dispatch('draftFile',{id:newest.id,rev:newest.rev+1,file})).status,409);

   // Closing the uncertain-delivery warning must never retry the action.
   accepted=false;
   await page.click('#compose');
   await page.fill('#to','test@example.test');await page.fill('#subject','TEST unknown');
   await page.fill('#text','TEST no retry');await page.click('#review');await page.click('#confirm');
   await page.getByText(/Delivery is unconfirmed/).waitFor();
   await page.click('#dismiss');await closed();await page.click('#drafts');
   await page.locator('[data-draft]').filter({hasText:'TEST unknown'}).click();
   await page.getByText('Check Sent and Outbox',{exact:true}).waitFor();
   await page.click('#dismiss');await closed();
   await page.evaluate(()=>{data.isolated=true});
   await page.click('#drafts');
   await page.locator('[data-draft]').filter({hasText:'TEST unknown'}).click();
   await page.getByText('Check the receiving TEST inbox',{exact:true}).waitFor();
   assert.doesNotMatch(await page.innerText('#dialog'),/Sent|Outbox/);
   assert.equal(await page.locator('#confirm').count(),0);assert.equal(submissions.length,3);
   assert.deepEqual(errors,[]);
   console.log('TEST autosave, in-flight edits, confirmation, hide/close, conflict copy, file persistence, threading and uncertain result passed');
 }finally{await browser.close();app.close()}
})().catch(error=>{console.error(error);process.exitCode=1});

'use strict';
// TEST. Real page and browser file picker, synthetic mail, in-memory transport only.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const path=require('node:path');
const engine=process.env.ENGINE||'chromium',browserType=require('playwright')[engine];
const root='https://test.invalid',now=Math.floor(Date.now()/1000);
const upload=(name,content='TEST',mimeType='text/plain')=>({name,mimeType,buffer:Buffer.from(content)});
const item={id:'a'.repeat(32),account:'one',sender:'maya@example.test',name:'Maya Chen',
 subject:'First light on the coast',snippet:'The new cover proofs are in.',category:'support',
 time:now,header:'test@example.test',unread:true};
const snapshot={at:now,indexTime:now,accounts:[
 {id:'one',address:'studio@example.test',provider:'Google'},
 {id:'two',address:'home@example.test',provider:'iCloud'}],
 version:'TEST',items:[item],choices:[],capabilities:{drafts:true,send:true,read:true},senders:['one','two'],richSenders:['one']};

async function fixture(browser,width){
 const phone=width<700;
 const page=await browser.newPage({viewport:{width,height:phone?844:876},hasTouch:phone,isMobile:phone,colorScheme:phone?'dark':'light'});
 const errors=[],writes=[],submits=[],downloads=[],reviews=[],records=new Map(),content=new Map();
 const flags={};
 page.setDefaultTimeout(6500);
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==root){errors.push('Unexpected origin');return route.abort()}
  if(!url.pathname.startsWith('/api/'))return route.fulfill({path:path.join(__dirname,'public',url.pathname==='/'?'index.html':url.pathname)});
  const action=url.pathname.slice(5);
  const respond=(json={},status=200)=>route.fulfill({json,status});
  if(['inbox','status'].includes(action))return respond(snapshot);
  if(action==='preferences')return respond({ai:false});
  if(action==='connections')return respond({managed:false});
  if(action==='message')return respond({text:item.snippet,replyTo:item.sender,to:['studio@example.test'],cc:[],
   attachments:[{name:'Original.pdf',size:99,part:'1'}]});
  const payload=req.postDataJSON(),{id,rev,attachments,replyId,...fields}=payload;
  if(action==='drafts')return respond([...records.values()].reverse());
  if(action==='save'){
   writes.push(payload);
   if(flags.pause){const gate=flags.pause;flags.pause=null;gate.begin();await gate.wait}
   if(flags.conflict){flags.conflict=false;return respond({},409)}
   const old=records.get(id);
   if((old?.rev||0)!==rev)return respond({},409);
   if(old?.attachments?.length&&!attachments)errors.push('Dropped file list');
   const files=(attachments??[]).map(f=>{
    if(f.id){
     assert.deepEqual(Object.keys(f),['id']);
     return old.attachments.find(x=>x.id===f.id);
    }
    assert.deepEqual(Object.keys(f).sort(),['base64','name','type']);
    const raw=Buffer.from(f.base64,'base64');
    const part={name:f.name,type:f.type,size:raw.length,id:String(content.size+1).padStart(32,'0'),
      digest:createHash('sha256').update(raw).digest('hex')};
    content.set(part.id,{name:f.name,base64:f.base64});return part;
   });
   const receipt={id,rev:rev+1,...(attachments?{attachments:files}:{}),...(replyId?{replyId}:{})};
   records.set(id,{...fields,...receipt,state:'draft'});
   if(flags.badSave&&files.length)return respond({...receipt,attachments:[{...files[0],digest:'0'.repeat(64)}]});
   return respond(receipt);
  }
  if(action==='review'){
   reviews.push(payload);
   const entry=records.get(id);
   if(!entry||entry.rev!==rev)return respond({},409);
   const body=structuredClone(entry);
   if(flags.badReview==='files')delete body.attachments;
   if(flags.badReview==='reply')delete body.replyId;
   if(flags.badReview==='address')body.to=['changed@example.test'];
   return respond({body,token:'TEST review'});
  }
  if(action==='draftFile'){
   downloads.push(payload);
   if(flags.stale||records.get(id)?.rev!==rev)return respond({},409);
   const file=content.get(payload.file);
   if(flags.badDownload)return respond({...file,base64:Buffer.from('NOPE').toString('base64')});
   return respond(file);
  }
  if(action==='submit'){submits.push(payload);return respond({state:flags.delivery||'accepted'})}
  errors.push(action);return respond({},404);
 });
 await page.goto(root);
 await page.locator('.row').first().waitFor();
 const pick=files=>page.setInputFiles('#filePicker',files);
 const saved=()=>page.waitForFunction(()=>document.getElementById('composeStatus')?.textContent==='Draft saved');
 const closed=()=>page.locator('#dialog').waitFor({state:'hidden'});
 const drafts=async()=>{
  if(phone)await page.click('#menu');
  await page.click('#drafts');await page.locator('[data-draft]').first().click();
 };
 const shot=async mode=>{
  const overflow=await page.evaluate(()=>[...document.querySelectorAll('dialog,.compose-bar,.compose-scroll,.compose-foot,.draft-file,.compose-field,.review-row')]
    .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1).map(el=>el.className));
  assert.deepEqual(overflow,[]);
  if(!process.env.TEST_DIR)return;
  await page.evaluate(()=>{
   const tag=document.createElement('small');tag.textContent='TEST';tag.id='testmark';
   tag.style='font-size:10px;color:var(--sub);margin-left:6px;letter-spacing:1px';
   document.getElementById('composeTitle').append(tag);
   return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  await page.screenshot({path:path.join(process.env.TEST_DIR,'compose-'+mode+'-'+width+'.png')});
  await page.evaluate(()=>document.getElementById('testmark').remove());
 };
 const finish=async()=>{assert.deepEqual(errors,[]);await page.close()};
 return {page,pick,saved,closed,drafts,flags,writes,downloads,reviews,submits,records,shot,finish};
}
async function reviewWorkflow(browser,width){
 const {page:p,pick,saved,closed,writes,submits,shot,finish,flags}=await fixture(browser,width);
 if(width<700)await p.locator('.row').first().click();
 await p.click('#reply');
 await p.fill('#text','Hi Maya,\n\nThe blue looks right to me. I’ve attached the print notes and the final caption for the cover.\n\nThanks,\nAlex');
 await p.click('#showCopies');await p.fill('#cc','eli@example.test');
 await p.fill('#bcc','archive@example.test');
 const chooser=p.waitForEvent('filechooser');
 await p.getByRole('button',{name:'Attach files'}).click();
 const picker=await chooser;
 assert(picker.isMultiple());
 await picker.setFiles([upload('Print notes.txt'),upload('Cover caption.txt','TEST caption')]);
 await p.locator('[data-remove="1"]').waitFor();await saved();
 const first=writes.at(-1);
 assert.equal(first.replyId,item.id);
 assert.equal(first.attachments.length,2);
 assert(await p.locator('#from option').nth(1).isDisabled());
 await shot('editor');
 const reviewButton=await p.locator('#review').boundingBox();
 await p.keyboard.press('Control+Enter');await p.locator('#confirm').waitFor();
 const sendButton=await p.locator('#confirm').boundingBox();
 assert(sendButton.y>reviewButton.y+reviewButton.height);
 assert.equal(submits.length,0);
 assert.match(await p.innerText('#dialog'),/archive@example.test/);
 assert.match(await p.innerText('#dialog'),/Print notes.txt/);
 await shot('review');
 await p.click('#edit');await p.locator('#text').waitFor();
 await p.fill('#text','TEST final reply');await saved();
 assert(writes.at(-1).attachments.every(f=>f.id&&Object.keys(f).length===1));
 for(const bad of ['files','reply','address']){
  flags.badReview=bad;
  await p.click('#review');await p.getByText(/Review differs/).waitFor();
  assert.equal(await p.locator('#confirm').count(),0);
 }
 flags.badReview=false;
 await p.click('#review');await p.locator('#confirm').waitFor();
 await p.evaluate(()=>document.getElementById('confirm').click());
 assert.equal(submits.length,0);
 await p.click('#confirm');await closed();
 assert.deepEqual(submits,[{token:'TEST review',confirm:'send-once'}]);
 await p.click('#forward');await p.locator('#text').waitFor();
 assert.equal(await p.locator('.draft-file').count(),0);
 await p.click('#dismiss');await closed();
 assert(!writes.at(-1).replyId&&!writes.at(-1).attachments);
 await finish();
}
async function attachments(browser){
 const {page:p,pick,saved,closed,drafts,writes,downloads,shot,finish,flags}=await fixture(browser,1280);
 await p.click('#reply');
 await p.fill('#subject','TEST new subject');
 await p.getByText(/sent as a new message/).waitFor();
 await p.locator('#from').selectOption('home@example.test');
 assert(await p.isHidden('#attach'));assert(await p.isVisible('#manageSender'));
 await p.locator('#from').selectOption('studio@example.test');
 const error=async(inputs,match)=>{
  await pick(inputs);await p.locator('#fileStatus').getByText(match).waitFor();
  assert.equal(await p.locator('.draft-file').count(),0);
 };
 await error([upload('.hidden')],/filename/);
 await error([upload('TEST.txt'),upload('test.TXT')],/different names/);
 await error(Array.from({length:6},(_,i)=>upload('TEST'+i)),/5 files/);
 await p.evaluate(()=>{
  const el=document.getElementById('filePicker'),transfer=new DataTransfer();
  transfer.items.add(new File([new Uint8Array(8*1024*1024+1)],'TEST.bin'));
  el.files=transfer.files;el.dispatchEvent(new Event('change'));
 });
 await p.locator('#fileStatus').getByText(/8 MiB/).waitFor();
 const gate=Promise.withResolvers(),started=Promise.withResolvers();
 flags.pause={wait:gate.promise,begin:started.resolve};
 await pick([upload('TEST.txt','TEST','message/rfc822')]);await started.promise;
 assert(!writes.at(-1).replyId);
 assert.equal(writes.at(-1).attachments[0].type,'application/octet-stream');
 await p.fill('#text','TEST edits while uploading');
 await pick([upload('TEST two.txt','')]);await p.locator('[data-remove="1"]').waitFor();
 gate.resolve();await saved();
 await p.waitForFunction(()=>document.querySelectorAll('.draft-file').length===2&&document.querySelector('#composeStatus').textContent==='Draft saved');
 assert(writes.at(-1).attachments[0].id);
 assert.equal(writes.at(-1).attachments[1].base64,'');
 await p.click('[data-remove="1"]');await p.click('[data-keep]');
 assert.equal(await p.locator('.draft-file').count(),2);
 await p.click('[data-remove="1"]');await p.click('[data-confirm-remove]');await saved();
 assert.equal(writes.at(-1).attachments.length,1);
 const local=writes.at(-1);
 await p.keyboard.press('Control+s');await closed();
 await drafts();
 const file=local.attachments[0].id;
 flags.badDownload=true;
 await p.click('[data-download="0"]');await p.getByText(/File unavailable/).waitFor();
 assert.deepEqual(downloads.at(-1),{id:local.id,rev:local.rev+1,file});
 flags.badDownload=false;
 const download=p.waitForEvent('download');
 await p.click('[data-download="0"]');assert.equal((await download).suggestedFilename(),'TEST.txt');
 flags.conflict=true;
 await p.fill('#text','TEST reopened changes');
 await p.getByText('Save as new draft',{exact:true}).waitFor();
 flags.stale=true;
 await p.click('#save');await p.getByText(/A saved file is unavailable/).waitFor();
 assert.equal(await p.inputValue('#text'),'TEST reopened changes');
 assert.equal(await p.locator('.draft-file').count(),1);
 await p.click('#dismiss');await p.click('#keepEditing');
 flags.stale=false;await p.click('#save');await closed();
 assert.notEqual(writes.at(-1).id,local.id);assert.equal(writes.at(-1).rev,0);
 assert(writes.at(-1).attachments[0].base64);
 await drafts();await p.click('[data-remove]');await p.click('[data-confirm-remove]');await saved();
 assert.deepEqual(writes.at(-1).attachments,[]);
 await p.click('#dismiss');await closed();
 await finish();
}
async function limits(browser){
 const {page:p,saved,finish,writes}=await fixture(browser,1180);
 await p.click('#compose');
 await p.evaluate(()=>{
  const input=document.getElementById('filePicker'),transfer=new DataTransfer();
  transfer.items.add(new File([new Uint8Array(8*1024*1024)],'TEST.bin'));
  input.files=transfer.files;input.dispatchEvent(new Event('change'));
 });
 await p.locator('.draft-file').waitFor();
 await saved();
 assert.equal(Buffer.byteLength(writes.at(-1).attachments[0].base64,'base64'),8*1024*1024);
 await p.setInputFiles('#filePicker',[upload('TEST extra.bin','a')]);
 await p.locator('#fileStatus').getByText(/8 MiB/).waitFor();
 assert.equal(await p.locator('.draft-file').count(),1);
 await p.click('#dismiss');await finish();
}
async function conflict(browser){
 const {page:p,pick,saved,closed,writes,downloads,submits,finish,flags}=await fixture(browser,1180);
 await p.click('#compose');await pick([upload('TEST.txt')]);await saved();
 const id=writes.at(-1).id;
 flags.conflict=true;
 await p.fill('#to','friend@example.test');await p.fill('#subject','TEST local');await p.fill('#text','TEST body');
 await p.getByText('Save as new draft',{exact:true}).waitFor();
 await p.click('#save');await closed();
 assert.equal(downloads.length,0);assert.notEqual(writes.at(-1).id,id);
 assert.equal(writes.at(-1).attachments[0].base64,Buffer.from('TEST').toString('base64'));
 await p.click('#compose');flags.badSave=true;await pick([upload('TEST receipt.txt')]);
 await p.getByText('Retry save',{exact:true}).waitFor();
 await p.click('#dismiss');await p.click('#keepEditing');assert(await p.isVisible('.draft-file'));
 await p.keyboard.press('Escape');await p.click('#discard');await closed();
 assert.equal(submits.length,0);
 await finish();
}
(async()=>{
 const browser=await browserType.launch();
 try{
  for(const width of [1280,390,320])await reviewWorkflow(browser,width);
  await attachments(browser);await conflict(browser);await limits(browser);
  console.log('TEST '+engine+' threaded drafts, picker, reference reuse, conflicts, verified downloads, removal and confirmation passed');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});

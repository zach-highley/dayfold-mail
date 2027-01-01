'use strict';
async function api(action,value={},background=false){
 if(globalThis.dayfoldDevice||globalThis.location?.protocol==='dayfold-inbox:'){
   const res=await dayfoldDevice.request(action,value);
   if(!res.ok)throw Error(res.status);
   return res.json();
 }
 const body=JSON.stringify(value);
 const options={method:'POST',headers:{'X-Inbox':'1','Content-Type':'application/json'},body};
 if(action==='message'&&!value.part&&!value.picture)options.signal=AbortSignal.timeout(80000);
 if(['save','draftFile','review'].includes(action)){
   options.signal=AbortSignal.timeout(30000);
   if(background&&new Blob([body]).size<=60000)options.keepalive=true;
 }
 const res=await fetch('/api/'+action,options);
 if(res.status===401&&data?.isolated)location.replace('/');
 if(!res.ok)throw Error(res.status);
 return res.json();
}
function draftID(){
 return globalThis.dayfoldDevice&&!crypto.randomUUID?dayfoldDevice.uuid():crypto.randomUUID();
}
const composeFields=['from','to','cc','bcc','subject','text'];
const composeLabels={from:'From',to:'To',cc:'Cc',bcc:'Bcc',subject:'Subject'};
const receiptMatches=(receipt,draft)=>{
 const body=receipt?.body;
 return typeof receipt?.token==='string'&&receipt.token&&body&&
  composeFields.every(k=>JSON.stringify(body[k])===JSON.stringify(draft[k]))&&
  (body.replyId||'')===(draft.replyId||'')&&composeFiles.matches(draft.attachments,body.attachments??[]);
};
function composeSheet(title,action,markup){
 const d=modal(title,'<header class="compose-bar"><h2 id="composeTitle">'+title+'</h2>'+action+'</header>'+markup);
 d.className='composer';
 const dismiss=$('dismiss'),bar=d.querySelector('.compose-bar');
 bar.prepend(dismiss);
 // The application reuses one dialog. Release this editor's file references
 // when it closes, without clearing a newer editor opened in the meantime.
 function retire(){
   if(d.open&&bar.isConnected)return;
   d.removeEventListener('close',retire);
   if(bar.isConnected){d.replaceChildren();d.oncancel=null;d.onclick=null}
 }
 d.addEventListener('close',retire);
 dismiss.textContent='Close';
 return d;
}
function compose(initial={},local){
 if(!data?.capabilities?.drafts)return notice('Drafts unavailable. Check sync.');
 if(!composeFiles.metadata(initial.attachments??[]))return notice('Couldn’t verify draft files. Reopen the latest draft.');
 const thread=/^[a-f0-9]{32}$/.test(initial.replyId)?initial.replyId:'';
 const field=(key,extra='')=>'<div class="compose-field"><label for="'+key+'">'+composeLabels[key]+'</label>'+
  '<input id="'+key+'" '+(key==='subject'?'':'inputmode="email" autocapitalize="off" autocorrect="off" spellcheck="false"')+
  ' autocomplete="off">'+extra+'</div>';
 const confined=data.isolated===true;
 const preferred=Object.hasOwn(initial,'from')?initial.from:globalThis.outgoingSender?.address(data,view);
 const senderAddress=preferred&&data.accounts.some(a=>a.address===preferred)?preferred:'';
 const allowedRecipients=confined?data.accounts.map(item=>item.address.toLowerCase()):[];
 const restriction=confined?'<div id="testRecipients">TEST mail stays between these accounts. Use test content only.'+
   '<div>'+allowedRecipients.map(a=>'<button type="button" data-recipient="'+esc(a)+'">'+esc(a)+'</button>').join('')+'</div></div>':'';
 const d=composeSheet(thread?'Reply':initial.id?'Edit draft':'New message',
  '<button id="review" class="primary" aria-label="Review before sending">Review</button>',
  '<section class="compose-scroll">'+restriction+'<div class="compose-fields">'+
  '<div class="compose-field"><label for="from">From</label><select id="from">'+
    (senderAddress?'':'<option value="" disabled>Choose sender…</option>')+
    data.accounts.map(a=>'<option>'+esc(a.address)+'</option>').join('')+'</select></div>'+
  field('to','<button id="showCopies" aria-controls="copies" aria-expanded="false">Cc, Bcc</button>')+
  '<div id="copies" hidden>'+field('cc')+field('bcc')+'</div>'+field('subject')+'</div>'+
  '<div id="threadInfo" role="status"></div><button id="detachReply" hidden>Use a new message</button>'+
  '<div id="attachedFiles"></div><div id="fileStatus" role="status"></div>'+
  '<textarea id="text" placeholder="Write a message…" aria-label="Message" dir="auto"></textarea></section>'+
  '<div id="saveProblem" role="alert"></div>'+
  '<div id="discardChoice" hidden><span>Discard your unsaved changes? Any saved draft stays unchanged.</span>'+
   '<button id="keepEditing">Keep editing</button><button id="discard" class="negative">Discard changes</button></div>'+
  '<div class="compose-foot"><button id="attach" aria-label="Attach files" title="Attach up to 5 files · 8 MiB total">'+
   composeFiles.clip+'<span>Attach</span></button><input type="file" multiple id="filePicker" hidden>'+
   '<button id="manageSender">Mail accounts</button><span id="composeStatus" role="status"></span>'+
   '<button id="save" title="Save draft and close">Save draft</button></div>');
 const fields=Object.fromEntries(composeFields.map(k=>[k,$(k)]));
 const status=$('composeStatus'),save=$('save'),review=$('review'),dismiss=$('dismiss'),copies=$('showCopies');
 const problem=$('saveProblem'),discardChoice=$('discardChoice'),manage=$('manageSender'),threadInfo=$('threadInfo');
 for(const [k,el] of Object.entries(fields)){
   el.value=Array.isArray(initial[k])?initial[k].join(', '):initial[k]||
     (k==='from'?senderAddress:'');
 }
 fields.from.value=senderAddress;
 if(confined)$('testRecipients').onclick=e=>{
  const address=e.target.closest('[data-recipient]')?.dataset.recipient;
  if(!address||fields.to.disabled||fields.to.readOnly||finishing)return;
  const values=read().to;
  if(!values.some(v=>v.toLowerCase()===address)){
   fields.to.value=[...values,address].join(', ');
   fields.to.dispatchEvent(new Event('input',{bubbles:true}));
  }
  fields.to.focus();
 };
 function expand(){
  $('copies').hidden=false;copies.hidden=true;copies.setAttribute('aria-expanded','true');
 }
 if(fields.cc.value||fields.bcc.value)expand();
 copies.onclick=()=>{expand();fields.cc.focus()};
 function account(){
   const address=fields.from.value;
   const matches=data?.accounts.filter(a=>address&&a.address.toLowerCase()===address.toLowerCase());
   return matches?.length===1&&matches[0].address===address?matches[0]:null;
 }
 let selectedSender=account()?.id;
 function refreshSender(){
   if(!active())return;
   picker?.dismiss();
   const current=account(),select=fields.from;
   const address=current&&current.id===selectedSender?current.address:'';
   const accounts=data?.accounts||[];
   // A sync can remove an account during editing. Changing the From address
   // is a separate user action. Keep all draft fields until the user decides.
   if(!address||accounts.length!==select.options.length||
       accounts.some((a,i)=>select.options[i].value!==a.address)){
    select.replaceChildren(...accounts.map(a=>new Option(a.address,a.address)));
    if(!address){
     const prompt=new Option('Choose sender…','');
     prompt.disabled=true;select.prepend(prompt);selectedSender=undefined;
    }
    select.value=address;
   }
   update();
 }
 const rich=()=>!!account()&&(globalThis.dayfoldDevice?data.draftAccounts?.includes(account().id)===true:
   data.richSenders?.includes(account().id)===true&&(!data.senders||data.senders.includes(account().id)));
 const target=()=>rich()&&data.items.some(r=>r.id===thread&&r.account===account().id&&r.header&&r.subject&&
   (fields.subject.value===r.subject||fields.subject.value==='Re: '+r.subject));
 const detach=$('detachReply');
 let separate=false;
 const threaded=()=>thread&&!separate&&fields.subject.value===initial.subject&&fields.from.value===initial.from&&
   (initial.id||target());
 const read=()=>{
   const raw=Object.fromEntries(composeFields.map(k=>[k,['to','cc','bcc'].includes(k)?
    fields[k].value.split(/[,;]/).map(v=>v.trim()).filter(Boolean):fields[k].value]));
   if(threaded())raw.replyId=thread;
   return raw;
 };
 let id=initial.id||draftID(),rev=initial.rev||0;
 let timer,pending,finishing=false,conflict=false,failed=false,background=false,copyError=false;
 let formatProblem=false;
 const files=composeFiles.mount(initial.attachments||[],()=>({id,rev}),changed,update,local);
 let hadFiles=!!files.count;
 const stamp=(body,selection)=>JSON.stringify([body,selection.key]);
 const fingerprint=()=>stamp(read(),files.snapshot());
 let saved=initial.id?fingerprint():null;
 const empty=JSON.stringify([{from:fields.from.value,to:[],cc:[],bcc:[],subject:'',text:''},[]]);
 const dirty=()=>fingerprint()!==(saved??empty);
 const active=()=>status.isConnected&&d.open;
 const listeners=new AbortController();
 const picker=!confined&&typeof recipientPicker!=='undefined'&&typeof validRecipient==='function'?
   recipientPicker.mount(fields,()=>data,validRecipient,listeners.signal):null;
 const stop=()=>{clearTimeout(timer);listeners.abort()};
 const unsupported=()=>!!files.count&&!rich();
 const outsideRoom=()=>confined&&['to','cc','bcc'].some(key=>read()[key].some(a=>!allowedRecipients.includes(a.toLowerCase())));
 const blocked=()=>!account()||outsideRoom()||(unsupported()&&(conflict||initial.from!==fields.from.value||files.items.some(f=>!f.id)));
 function update(note=''){
   if(!active())return;
   const sender=account(),allowed=rich(),enabled=sender&&data.capabilities?.send&&(!data.senders||data.senders.includes(sender.id));
   const busy=finishing||files.busy;
   files.lock(finishing,allowed);
   for(const option of fields.from.options){
    const a=data?.accounts.find(a=>a.address===option.value);
    const canAttach=globalThis.dayfoldDevice?data?.draftAccounts:data?.richSenders;
    option.disabled=!a||!!files.count&&!canAttach?.includes(a.id);
   }
   fields.from.disabled=busy;
   dismiss.disabled=busy;copies.disabled=finishing;
   const missing=!!threaded()&&!target();
   const outside=outsideRoom();
   save.disabled=busy||blocked();review.disabled=busy||unsupported()||missing||conflict||!enabled||outside;
   manage.hidden=!!enabled&&allowed;manage.disabled=busy||conflict||blocked();
   detach.hidden=!missing;detach.disabled=busy;
   save.textContent=conflict?'Save as new draft':failed?'Retry save':'Save draft';
   status.textContent=note||(pending?'Saving…':dirty()?'Unsaved changes':saved?'Draft saved':'');
   threadInfo.textContent=missing?'The original thread is unavailable. Keep the draft or switch to a new message.':threaded()?'Reply threading requested.':initial.replyId?'This will be sent as a new message.':'';
   problem.textContent=outside?'Only the TEST addresses above can receive mail here.':copyError?'A saved file is unavailable at this revision. Keep this draft open. Remove the unavailable file only if you want to save without it.':
    conflict?(globalThis.dayfoldDevice?'Draft changed. Save your edits as a separate draft.':'Changed on another device. Save your edits as a separate draft.'):
    failed?(globalThis.dayfoldDevice?'Couldn’t save on this device. Retry before closing.':'Not saved. Check your connection and retry.'):
    unsupported()?'Choose a sender that supports files or remove the attachments.':
    !sender?'Choose a From account to save or send.':
    !enabled?(globalThis.dayfoldDevice&&allowed?'Save a draft now. Reconnect before sending.':'Sending is off for this account.'):
    formatProblem?'Remove hidden characters from the subject or file names and include visible message text.':
    !allowed?(globalThis.dayfoldDevice?'Files unavailable for this sender.':'To attach files, connect this account directly.'):'';
 }
 // Snapshot the fields and the exact file objects together. A slow receipt can
 // assign handles to the submitted objects only, never to a newly selected file.
 async function flush(force=false){
   clearTimeout(timer);
   while(pending)await pending;
   if(conflict||failed||blocked())return false;
   if(!dirty()&&(!force||saved))return true;
   const body=read(),selection=files.snapshot(),withFiles=!!selection.payload.length||hadFiles;
   const payload={...body,id,rev};
   if(withFiles)payload.attachments=selection.payload;
   pending=api('save',payload,background).then(result=>{
     if(result.id!==id||result.rev!==rev+1||(result.replyId||'')!==(body.replyId||''))throw Error();
     selection.acknowledge(withFiles?result.attachments:result.attachments??[]);
     rev=result.rev;hadFiles=!!selection.payload.length;
     saved=stamp(body,selection);
   }).catch(e=>{
     conflict=e.message==='409';
     failed=!conflict;
     clearTimeout(timer);
   }).finally(()=>{pending=null;update()});
   update();
   await pending;
   return !conflict&&!failed;
 }
 function changed(){
   clearTimeout(timer);
   formatProblem=false;
   discardChoice.hidden=true;
   if(!files.count)copyError=false;
   if(!conflict){
     failed=false;
     if(pending||dirty())timer=setTimeout(()=>flush(),550);
   }
   update();
 }
 for(const field of Object.values(fields))field.oninput=changed;
 fields.from.onchange=()=>{selectedSender=account()?.id;changed()};
 detach.onclick=()=>{separate=true;changed()};
 function lock(value){
   if(value)picker?.dismiss();
   finishing=value;
   for(const el of Object.values(fields))el.disabled=value;
   update();
 }
 function close(){
   stop();d.close();
 }
 $('keepEditing').onclick=()=>{discardChoice.hidden=true;fields.text.focus()};
 $('discard').onclick=()=>{if(!discardChoice.hidden&&!finishing)close()};
 async function finish(action){
   if(finishing||files.busy)return;
   if(action==='close'&&!account()&&!dirty()&&!conflict&&!failed){close();return}
   if(action==='close'&&(conflict||failed||blocked())){
     discardChoice.hidden=false;$('keepEditing').focus();return;
   }
   if(conflict&&action!=='save')return;
   discardChoice.hidden=true;lock(true);
   if(conflict){
     try{await files.copy()}
     catch{copyError=true;lock(false);return}
     id=draftID();rev=0;saved=null;conflict=false;copyError=false;hadFiles=false;
   }
   failed=false;
   if(!await flush(action!=='close'&&action!=='accounts')){
     lock(false);return;
   }
   if(!active())return;
   if(action!=='review'){
     close();
     if(action==='accounts')openConnectionsSettings();
     else if(saved)notice(globalThis.dayfoldDevice?'Draft saved on this device':'Draft saved');
     return;
   }
   update('Preparing review…');
   try{
     const receipt=await api('review',{id,rev});
     if(!active())return;
     const draft={...read(),id,rev,attachments:files.items};
     if(!receiptMatches(receipt,draft)||!canReviewSender(draft,selectedSender))throw Error('receipt');
     stop();reviewSend(receipt,{...draft,attachments:receipt.body.attachments||[]},files.items);
   }catch(e){
     conflict=e.message==='409';
     formatProblem=!!globalThis.dayfoldDevice&&e.message==='422';
     lock(false);
     if(formatProblem)return;
     update(e.message==='400'?'Check addresses, subject and message. Enter each address once.':
       e.message==='receipt'?'Review differs from this draft. Reopen the saved draft.':
       'Draft saved. Review unavailable. Check sync and try again.');
   }
 }
 save.onclick=()=>finish('save');review.onclick=()=>finish('review');
 manage.onclick=()=>finish('accounts');
 dismiss.onclick=()=>finish('close');
 d.oncancel=e=>{
   e.preventDefault();
   if(picker?.dismiss())return;
   if(!discardChoice.hidden)return $('keepEditing').click();
   if(!files.cancel())finish('close');
 };
 const listen=(target,type,fn)=>target.addEventListener(type,fn,{signal:listeners.signal});
 listen(document,'keydown',e=>{
   if(!active())return;
   if(!(e.metaKey||e.ctrlKey)||e.isComposing||e.altKey)return;
   const button={s:save,Enter:review}[e.key.length===1?e.key.toLowerCase():e.key];
   if(button){e.preventDefault();if(!e.repeat&&discardChoice.hidden)button.click()}
 });
 const preserve=()=>{background=true;if(!finishing&&!conflict&&!failed)flush()};
 listen(document,'visibilitychange',()=>{if(document.hidden)preserve();else{background=false;update()}});
 listen(document,'dayfold-inbox',refreshSender);
 listen(window,'pagehide',preserve);
 listen(window,'beforeunload',e=>{
   if(dirty()||pending||files.busy){preserve();e.preventDefault();e.returnValue=true}
 });
 listen(d,'close',()=>{if(!active()){preserve();stop()}});
 update();
 $(initial.to?.length?'text':'to').focus();
}
function canReviewSender(draft,id){
 const allowed=globalThis.outgoingSender?.options(data)||[];
 return allowed.some(a=>a.id===id&&a.address===draft.from)&&
  (!(draft.replyId||draft.attachments?.length)||data.richSenders?.includes(id));
}
function reviewSend(receipt,draft,local){
 const {body,token}=receipt;
 const fields=['from','to','cc','bcc'].filter(k=>body[k].length).map(k=>
  '<div class="review-row"><span>'+composeLabels[k]+'</span><bdi>'+esc(Array.isArray(body[k])?body[k].join(', '):body[k])+'</bdi></div>').join('');
 // A second tap at the Review coordinates must never submit the message.
 const d=composeSheet('Review','<button id="edit">'+icon('edit')+'Edit</button>',
  '<section class="compose-scroll"><div class="review-fields">'+fields+'</div>'+
  (body.replyId?'<div id="threadInfo">Reply threading requested.</div>':'')+
  '<h3 class="review-subject" dir="auto">'+esc(body.subject)+'</h3>'+
  '<div id="attachedFiles"></div><div id="fileStatus" role="status"></div>'+
  '<div class="review-body" dir="auto">'+esc(body.text)+'</div></section>'+
  '<div class="compose-foot"><span id="reviewStatus" role="status">'+(data.isolated?'TEST delivery stays in this workspace.':'Check recipients and content before sending.')+'</span>'+
  '<button id="confirm" class="primary">Send now</button></div>');
 composeFiles.review(body.attachments||[],draft);
 const identity=data.accounts.find(a=>a.address===draft.from)?.id,confirm=$('confirm');
 const isolated=data.isolated===true;
 const stop=()=>{
   document.removeEventListener('dayfold-inbox',refresh);
   d.removeEventListener('close',retire);
 };
 function retire(){
   // A queued close from the previous editor can arrive after this sheet opens.
   if(!d.open||!confirm.isConnected)stop();
 }
 function refresh(){
   if(!confirm.isConnected||!d.open){stop();return}
   if(!canReviewSender(draft,identity)){
     confirm.disabled=true;
     $('reviewStatus').textContent='Account changed. Edit the draft and review it again.';
     stop();
   }
 }
 document.addEventListener('dayfold-inbox',refresh);
 d.addEventListener('close',retire);
 $('dismiss').textContent='Keep draft';$('edit').onclick=e=>{
  if(e.detail>=2)return;
  if(!data)return notice('Check your connection. The draft is saved.');
  stop();compose(draft,local);
 };
 $('confirm').onclick=async event=>{
   refresh();
   if(!event.isTrusted||confirm.disabled)return;
   stop();
   for(const el of d.querySelectorAll('button'))el.disabled=true;
   d.oncancel=e=>e.preventDefault();$('confirm').textContent='Submitting…';
   let state='unknown';
   try{state=(await api('submit',{token,confirm:'send-once'})).state}
   catch(e){if(e.message==='409')state='held'}
   if(state==='accepted'){
    d.close();notice(isolated?'Delivered to the TEST mailbox':'Accepted for delivery');
    if(isolated)load(true);
    return;
   }
   modal('Check before retrying','<p>'+(state==='held'?'This approval expired, changed, or matches a recent submission. ':'Delivery is unconfirmed. ')+
     (isolated?'Check the receiving TEST inbox and Drafts. ':'Check Sent and Outbox in your mail account. ')+
     'Dayfold won’t retry.</p>');
 };
 $('edit').focus();
}
async function drafts(){
 try{
  const rows=await api('drafts');
  if($('dialog').open)return;
  const d=modal(globalThis.dayfoldDevice?'Drafts on this device':'Drafts',rows.length?rows.map((r,i)=>'<button data-draft="'+i+'"><span class="clip">'+esc(r.subject||'(No subject)')+
   '<small class="draft-owner">'+esc(r.from)+'</small></span>'+(r.attachments?.length?composeFiles.clip:'')+'<span class="meta">'+
   (r.state==='draft'?'Edit':data.isolated?'Check Inbox':'Check Sent')+'</span></button>').join(''):'<p>No drafts.</p>');
  d.onclick=e=>{const b=e.target.closest('[data-draft]');if(!b)return;
   const v=rows[b.dataset.draft];
   if(v.state==='draft')compose(v);
   else modal(data.isolated?'Check the receiving TEST inbox':'Check Sent and Outbox',
    '<p>'+(data.isolated?'The TEST message may have arrived.':'This submission may have left your account.')+
    ' Dayfold won’t resend it.</p><p class="review">'+esc(v.text)+'</p>');
  };
 }catch{notice('Drafts unavailable. Check sync.')}
}
$('compose').onclick=()=>compose();$('drafts').onclick=drafts;

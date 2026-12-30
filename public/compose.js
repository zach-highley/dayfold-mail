'use strict';
async function api(action,value={},background=false){
 const body=JSON.stringify(value);
 const options={method:'POST',headers:{'X-Inbox':'1','Content-Type':'application/json'},body};
 if(action==='save'){
   options.signal=AbortSignal.timeout(20000);
   if(background&&new Blob([body]).size<=60000)options.keepalive=true;
 }
 const res=await fetch('/api/'+action,options);
 if(!res.ok)throw Error(res.status);
 return res.json();
}
const composeFields=['from','to','cc','bcc','subject','text'];
function compose(initial={}){
 if(!data||!data.capabilities?.drafts)return notice('Drafts unavailable. Check sync.');
 const senders=data.accounts.filter(a=>!data.senders||data.senders.includes(a.id));
 const d=modal('New message',
  '<label>From<select id="from">'+data.accounts.map(a=>'<option>'+esc(a.address)+'</option>').join('')+'</select></label>'+
  ['to','cc','bcc','subject'].map(k=>'<label>'+({to:'To',cc:'Cc',bcc:'Bcc',subject:'Subject'})[k]+'<input id="'+k+'" autocomplete="off" autocorrect="off" autocapitalize="off"></label>').join('')+
  '<textarea id="text" placeholder="Write a message…" aria-label="Message"></textarea>'+
  '<div id="composeStatus" role="status"></div><div class="buttons"><button id="save">Save draft</button><button class="primary" id="review">Review send</button></div>');
 d.className='composer';
 const fields=Object.fromEntries(composeFields.map(k=>[k,$(k)]));
 const status=$('composeStatus'),save=$('save'),review=$('review'),dismiss=$('dismiss');
 for(const [k,el] of Object.entries(fields)){
   el.value=Array.isArray(initial[k])?initial[k].join(', '):initial[k]||
     (k==='from'?data.accounts.find(a=>a.id===view)?.address||data.accounts[0].address:'');
 }
 const read=()=>Object.fromEntries(composeFields.map(k=>[k,['to','cc','bcc'].includes(k)?
     fields[k].value.split(/[,;]/).map(v=>v.trim()).filter(Boolean):fields[k].value]));
 let id=initial.id||crypto.randomUUID(),rev=initial.rev||0;
 let saved=initial.id?JSON.stringify(read()):null;
 const empty=JSON.stringify({...read(),to:[],cc:[],bcc:[],subject:'',text:''});
 let timer,pending,finishing=false,conflict=false,failed=false,background=false;
 const dirty=()=>JSON.stringify(read())!==(saved??empty);
 const active=()=>status.isConnected&&d.open;
 const listeners=new AbortController();
 const stop=()=>{clearTimeout(timer);listeners.abort()};
 function update(note=''){
   const enabled=data?.capabilities?.send&&senders.some(a=>a.address===fields.from.value);
   review.disabled=finishing||conflict||!enabled;
   save.textContent=conflict?'Save as new draft':failed?'Retry save':'Save draft';
   const message=conflict?'Changed on another device. Save your edits as a separate draft.':
     note||(failed?'Not saved. Check your connection and retry.':pending?'Saving…':
     dirty()?'Unsaved changes':saved?'Draft saved':'');
   status.textContent=[message,!enabled?'Sending is off for this account.':''].filter(Boolean).join(' ');
 }
 // Exactly one write at a time. A response acknowledges only the submitted copy.
 // Waiters compare the current form again after the preceding revision commits.
 async function flush(force=false){
   clearTimeout(timer);
   while(pending)await pending;
   if(conflict||failed)return false;
   if(!dirty()&&(!force||saved))return true;
   const body=read();
   pending=api('save',{...body,id,rev},background).then(result=>{
     if(result.id!==id||result.rev!==rev+1)throw Error('Invalid save receipt');
     rev=result.rev;
     saved=JSON.stringify(body);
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
   if(!conflict){
     failed=false;
     if(pending||dirty())timer=setTimeout(()=>flush(),550);
   }
   update();
 }
 for(const field of Object.values(fields))field.oninput=changed;
 fields.from.onchange=changed;
 function lock(value){
   finishing=value;
   for(const el of [...Object.values(fields),save,dismiss])el.disabled=value;
   update();
 }
 async function finish(action){
   if(finishing)return;
   if(failed&&action==='close'){
     if(window.confirm('Discard unsaved changes? You can cancel and retry saving instead.')){
       stop();d.close();
     }
     return;
   }
   if(conflict){
     if(action==='close'){
       if(window.confirm('Discard this unsaved copy? The other device’s draft will stay unchanged.')){
         stop();d.close();
       }
       return;
     }
     if(action!=='save')return;
     id=crypto.randomUUID();rev=0;saved=null;conflict=false;
   }
   failed=false;lock(true);
   if(!await flush(action!=='close')){
     lock(false);
     return;
   }
   if(!active())return;
   if(action!=='review'){
     stop();d.close();
     if(saved)notice('Draft saved');
     return;
   }
   update('Preparing review…');
   try{
     const receipt=await api('review',{id,rev});
     if(!active())return;
     stop();reviewSend(receipt,{...read(),id,rev});
   }catch(e){
     conflict=e.message==='409';
     lock(false);
     update(e.message==='400'?'Check addresses, subject and message. Enter each address once.':
       'Draft saved. Review unavailable. Check sync and try again.');
   }
 }
 save.onclick=()=>finish('save');review.onclick=()=>finish('review');
 dismiss.onclick=()=>finish('close');
 d.oncancel=e=>{e.preventDefault();finish('close')};
 const listen=(target,type,fn)=>target.addEventListener(type,fn,{signal:listeners.signal});
 const preserve=()=>{background=true;if(!finishing&&!conflict&&!failed)flush()};
 listen(document,'visibilitychange',()=>{if(document.hidden)preserve();else background=false});
 listen(window,'pagehide',preserve);
 listen(window,'beforeunload',e=>{
   if(dirty()||pending){preserve();e.preventDefault();e.returnValue=true}
 });
 // The shared dialog can be replaced by another view before its close event fires.
 listen(d,'close',()=>{if(!active()){preserve();stop()}});
 update();
 $(initial.to?.length?'text':'to').focus();
}
function reviewSend(receipt,draft){
 const {body,token}=receipt;
 const d=modal('Review before sending',composeFields.filter(k=>body[k].length).map(k=>
  '<div class="review"><b>'+k.toUpperCase()+'</b><p>'+esc(Array.isArray(body[k])?body[k].join(', '):body[k])+'</p></div>').join('')+
  '<div class="buttons"><button id="edit">Edit</button><button id="confirm" class="primary">Send now</button></div>');
 d.className='composer';$('dismiss').textContent='Keep in Drafts';$('edit').onclick=()=>compose(draft);
 $('confirm').onclick=async event=>{
   if(!event.isTrusted||$('confirm').disabled)return;
   for(const el of d.querySelectorAll('button'))el.disabled=true;
   d.oncancel=e=>e.preventDefault();$('confirm').textContent='Submitting…';
   let state='unknown';
   try{state=(await api('submit',{token,confirm:'send-once'})).state}
   catch(e){if(e.message==='409')state='held'}
   if(state==='accepted'){d.close();notice('Accepted for delivery');return}
   modal('Check before retrying','<p>'+(state==='held'?'This approval expired, changed, or matches a recent submission. ':'Delivery is unconfirmed. ')+
     'Check Sent and Outbox before trying again. Dayfold won’t retry.</p>');
 };
 $('edit').focus();
}
async function drafts(){
 try{
  const rows=await api('drafts');
  const d=modal('Drafts',rows.length?rows.map((r,i)=>'<button data-draft="'+i+'"><span class="clip">'+esc(r.subject||'(No subject)')+'</span><span class="meta">'+
   (r.state==='draft'?'Edit':'Check Sent')+'</span></button>').join(''):'<p>No drafts.</p>');
  d.onclick=e=>{const b=e.target.closest('[data-draft]');if(!b)return;
   const v=rows[b.dataset.draft];
   if(v.state==='draft')compose(v);
   else modal('Check Sent and Outbox','<p>This submission may have left your account. Dayfold won’t resend it.</p><p class="review">'+esc(v.text)+'</p>');
  };
 }catch{notice('Drafts unavailable. Check sync.')}
}
$('compose').onclick=()=>compose();$('drafts').onclick=drafts;

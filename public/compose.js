'use strict';
async function api(action,value={}){
 const res=await fetch('/api/'+action,{method:'POST',headers:{'X-Inbox':'1','Content-Type':'application/json'},body:JSON.stringify(value)});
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
 const id=initial.id||crypto.randomUUID();
 let rev=initial.rev||0,saving=false;
 for(const k of composeFields)$(k).value=initial[k] instanceof Array?initial[k].join(', '):initial[k]||(k==='from'?data.accounts.find(a=>a.id===view)?.address||data.accounts[0].address:'');
 const read=()=>Object.fromEntries(composeFields.map(k=>[k,['to','cc','bcc'].includes(k)?
     $(k).value.split(/[,;]/).map(v=>v.trim()).filter(Boolean):$(k).value]));
 const update=()=>{
   $('review').disabled=saving||!data.capabilities.send||!senders.some(a=>a.address===$('from').value);
   $('composeStatus').textContent=$('review').disabled&&!saving?'Sending is off for this account. You can save a draft.':'';
 };
 $('from').onchange=update;update();
 async function save(review){
   if(saving)return;
   saving=true;const body=read();
   for(const el of d.querySelectorAll('input,select,textarea,button'))el.disabled=true;
   $('composeStatus').textContent='Saving…';
   try{
     const result=await api('save',{...body,id,rev});rev=result.rev;
     if(!review){d.close();notice('Draft saved');return}
     const receipt=await api('review',{id,rev});
     reviewSend(receipt,{...body,id,rev});
   }catch(e){
     for(const el of d.querySelectorAll('input,select,textarea,button'))el.disabled=false;
     saving=false;update();
     $('composeStatus').textContent=e.message==='409'?'Draft changed on another device. Copy your edits before reopening.':
       e.message==='400'?'Check addresses, subject and message. Enter each address once.':'Connection interrupted. Check Drafts before retrying.';
   }
 }
 $('save').onclick=()=>save(false);$('review').onclick=()=>save(true);
 const start=JSON.stringify(read());
 const close=()=>{if(saving)return;if(!initial.id&&JSON.stringify(read())===start&&!initial.text&&!initial.subject)d.close();else save(false)};
 $('dismiss').onclick=close;d.oncancel=e=>{e.preventDefault();close()};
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

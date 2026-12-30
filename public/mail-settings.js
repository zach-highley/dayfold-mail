'use strict';
// These preferences belong to the same store as the current Inbox.
// A write requires the version that the person saw on opening Settings.
const mailSettings=(()=>{
 function bind(el,action,key,commit,live){
  const checkbox=el.type==='checkbox';
  let state=data[action];
  const restore=()=>{
   if(checkbox)el.checked=state[key];
   else el.value=state[key];
  };
  restore();
  el.onchange=async()=>{
   const focus=el.matches(':focus-visible'),value=checkbox?el.checked:el.value;
   if(value===state[key])return;
   el.disabled=true;
   await commit(async()=>{
    let next;
    try{next=await deadline(api(action,{revision:state.revision,[key]:value}))}
    catch(error){
     // A reload after a conflict must start from the latest shared revision.
     lastVersion='';
     await load(true);
     if(data?.[action])state=data[action];
     throw error;
    }
    if(next.revision!==state.revision+1||next[key]!==value)throw Error();
    state=next;
    if(data&&!(data[action]?.revision>next.revision))data[action]=next;
    lastVersion='';
   });
   if(!live())return;
   restore();
   el.disabled=false;
   if(focus)el.focus({preventScroll:true});
  };
 }
 function sender(content,commit,live){
  const preferred=data.senderPreference.account;
  if(data.accounts.length<2&&!preferred)return;
  const allowed=outgoingSender.options(data);
  const missing=preferred&&!allowed.some(a=>a.id===preferred);
  const label=data.accounts.find(a=>a.id===preferred)?.address;
  const unavailable=missing?'<option disabled value="'+esc(preferred)+'">'+
   esc(label?label+' · Read only':'Account unavailable')+'</option>':'';
  const choices=allowed.map(a=>'<option value="'+esc(a.id)+'">'+esc(a.address)+'</option>').join('');
  const select='<label class="pref-row" for="defaultSender"><span>Send new mail from</span>'+
   '<select id="defaultSender" dir="ltr"><option value="">Automatic</option>'+unavailable+choices+'</select></label>';
  content.insertAdjacentHTML('beforeend','<section class="sender-preference">'+
   heading('New messages')+group(select)+
   caption('Automatic uses the first account that can send. When you open a mailbox or reply, Dayfold uses that account.')+'</section>');
  bind($('defaultSender'),'senderPreference','account',commit,live);
 }
 function flags(){
  const auto=all.filter(r=>refine.automatic(r));
  const review=auto.length?'<button id="reviewFlags" class="pref-row">Review automatic flags <small>'+
    count(auto)+'</small>'+icon('left')+'</button>':'';
  return heading('Flagged')+group(toggle('autoFlags','Automatic flags',data.flagging.enabled)+review)+
   caption((globalThis.dayfoldDevice?'This device':'Dayfold')+' checks recent English previews for account risks, failed payments, travel changes and short deadlines. Turning this off leaves existing flags in place.');
 }
 function bindFlags(commit,live){
  bind($('autoFlags'),'flagging','enabled',commit,live);
  if($('reviewFlags'))$('reviewFlags').onclick=()=>{
   $('dialog').close();reset('inbox');$('search').value='is:auto-flagged';render(true);
  };
 }
 function impact(delivery){
  const target=$('filterImpact');
  if(!delivery||!inboxPolicy.valid(delivery)){target.hidden=true;return}
  const n=all.filter(r=>inboxPolicy.filterOnly(r,delivery)).length;
  target.textContent=n?n.toLocaleString()+(n===1?' message skips Inbox.':' messages skip Inbox.'):'No messages currently skip Inbox through filters.';
 }
 return {sender,flags,bindFlags,impact};
})();

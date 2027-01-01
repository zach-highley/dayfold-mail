'use strict';
let message;
function categorize(r){
 const source={manual:'You chose this filter.',rules:'Assigned by a rule.',ai:'Suggested by AI.'};
 const d=modal('Change category','<p>'+esc(source[r.categorySource]||'Assigned automatically.')+
   ' Changes apply only to this message in Dayfold.</p>'+
   Object.entries(categories).map(([key,label])=>'<button class="category-item" data-category="'+key+
    '" aria-pressed="'+(key===categoryFor(r))+'">'+icon(key)+esc(label)+(key===categoryFor(r)?icon('check'):'')+'</button>').join('')+
   (r.categorySource==='manual'?'<button data-category="">Use automatic category</button>':'')+
   '<p id="categoryStatus" role="status"></p>');
 d.onclick=async e=>{
   const b=e.target.closest('[data-category]');if(!b||busy)return;
   const status=$('categoryStatus'),category=b.dataset.category;
   if(loading){status.textContent='Syncing. Try again in a moment.';return}
   busy=true;
   status.textContent='Saving…';
   try{
     await api('category',{id:r.id,category,rev:r.categoryRev||0});
     if(status.isConnected)d.close();
     notice(category?'Filed under '+categories[category]:'Automatic category restored');
   }catch(error){
     if(error.message!=='409'){status.textContent='Couldn’t save. Check your connection.';return}
     if(status.isConnected)d.close();
     notice(globalThis.dayfoldDevice?'Message changed. Refreshing…':'Changed on another device. Refreshing…');
   }finally{busy=false}
   lastVersion='';await load(true);
 };
}
function explain(r){
 if(r.done)return 'Archived in Dayfold. This message is still in its filter and search.';
 if(refine.isFiltered(r))return 'Your filter sends this message past Inbox.';
 if(r.later&&!due(r)&&!pinned(r))return 'This message is in Later until '+full(r.later)+'.';
 if(due(r))return 'Your reminder is due.';
 if(refine.automatic(r))return refine.automatic(r)+'. Check the sender before taking action.';
 if(r.needsReply)return r.replyState==='open'?'You marked this as needing a reply.':'The preview appears to ask for a reply. Check the thread before answering.';
 if(r.flagged)return 'Flagged in the original mailbox.';
 if(r.star)return 'Flagged in Dayfold.';
 if(inboxPolicy.cleanup(r,data?.delivery,now()))return 'Read promotion over 30 days old. Eligible for Dayfold cleanup.';
 if(r.priority)return (reasons[r.reason]||'Attention')+' signal in the sender, subject or preview.';
 return r.important?'Marked important by your provider.':'Kept in your inbox for review.';
}
async function download(id,part){
 try{
  const f=await api('message',{id,part});
  if(globalThis.dayfoldDevice)return await dayfoldDevice.exportFile(f.name,f.base64);
  const bytes=Uint8Array.from(atob(f.base64),c=>c.charCodeAt(0));
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
  a.download=f.name.replace(/[\/\\:\x00-\x1f]/g,'_');a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
 }catch{notice('Attachment unavailable or too large.')}
}
const webAddress=/https?:\/\/[^\s<>"\u0000-\u001f\u007f]+/giu;
function inspectAddress(value){
 let end=value.length;
 while(end&&'.,;:!'.includes(value[end-1]))end--;
 const clean=value.slice(0,end);
 if(clean.endsWith(')')&&clean.split(')').length>clean.split('(').length)end--;
 const result=mailReader.destination(value.slice(0,end));
 return result&&{...result,length:end};
}
function compactSnippet(input){
 return input.replace(/\*\|(?:MC_PREVIEW_TEXT|MC:SUBJECT|FNAME|LNAME)\|\*/gi,'')
  .replace(/[\u034f\u200b\u00ad]+/gu,'')
  // Email preheader spacers often alternate ZWNJ and nonbreaking spaces.
  // Preserve legitimate joiners within a word, including Persian text.
  .replace(/(?:\u200c[\s\u200c\u200d\ufeff]+|\s+\u200c(?=\s|$))/gu,' ')
  .replace(/\s+/gu,' ').trim()
  .replace(webAddress,value=>inspectAddress(value)?.host||value);
}
function displayText(text){
 const el=document.querySelector('.preview');
 el.replaceChildren();
 let cursor=0,count=0;
 for(const m of text.matchAll(webAddress)){
  if(++count>200)break;
  const result=inspectAddress(m[0]);
  if(!result)continue;
  const button=mailReader.link(result);
  button.setAttribute('aria-label','Inspect web address for '+result.host);
  button.innerHTML=icon('link');button.append(result.host);
  el.append(text.slice(cursor,m.index),button);cursor=m.index+result.length;
 }
 el.append(text.slice(cursor));
}
function validRecipient(address){
 if(typeof address!=='string'||address.length>254||address.split('@').length!==2)return false;
 const [local,domain]=address.split('@');
 return local.length<=64&&local.split('.').every(s=>/^[A-Za-z0-9_+'%-]+$/.test(s))&&domain.includes('.')&&
  domain.split('.').every(s=>/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(s));
}
function recipients(body){
 if(!validRecipient(body?.replyTo)||![body.to,body.cc].every(v=>Array.isArray(v)&&v.every(validRecipient)))return;
 const seen=new Set(data.accounts.map(a=>a.address.toLowerCase()));
 const unique=address=>{
  const key=address.toLowerCase();
  if(seen.has(key))return false;
  seen.add(key);return true;
 };
 const to=[body.replyTo,...body.to].filter(unique),cc=body.cc.filter(unique);
 if(to.length&&to.length+cc.length<=50)return {to,cc};
}
function showHeaders(r,from,body){
 const line=(key,value)=>value?'<p><b>'+key+'</b><br><bdi>'+esc(value)+'</bdi></p>':'';
 const addresses=list=>Array.isArray(list)?list.filter(validRecipient).join(', '):'';
 modal('Message details',line('From',r.sender)+line('Reply to',body?.replyTo!==r.sender&&body?.replyTo)+
  line('To',addresses(body?.to))+line('Cc',addresses(body?.cc))+line('Account',from)+line('Date',full(r.time)));
}
// Keep the mounted body and its consent for this viewing session. Only
// presentation and status may change. An account, header, source, preview,
// permission or recipient change invalidates the view and its reply handlers.
function readerIdentity(r){
 return JSON.stringify([r.id,r.account,r.header,r.sender,r.name,r.subject,r.time,r.snippet,
   data.accounts.map(a=>[a.id,a.address,a.provider]),data.richSenders?.includes(r.account),
   data.capabilities?.read,data.capabilities?.drafts,data.capabilities?.pictures,
   data.reconnectAccounts?.includes(r.account),data.isolated]);
}
function retainReader(r,immediate){
 if(!message||message.key!==readerIdentity(r)||message.mount!==$('why')||!message.mount?.isConnected)return false;
 if(immediate)message.start?.();
 if(message.ready)reading.opened(r);
 return true;
}
function wireMessage(r,immediate){
 const from=data.accounts.find(a=>a.id===r.account).address;
 const why=$('why');
 const device=!!globalThis.dayfoldDevice;
 const reconnect=data.reconnectAccounts?.includes(r.account);
 const missingTarget='Reply needs one valid reply address from the full message.';
 // A list preview can end in the middle of a URL. Keep it inert and distinct
 // from the original message text used for links, forwarding and read status.
 const preview=compactSnippet(r.snippet||'')||'Preview unavailable.';
 const status=$('messageState');
 document.querySelector('.preview').textContent=preview;
 $('details').onclick=()=>showHeaders(r,from);
 const show=body=>{
   if(current()?.id!==r.id||$('why')!==why)return;
   const text=body&&mailReader.readable(body.text)?body.text:'';
   status.replaceChildren();
   let rendered=false;
   if(body){
    try{rendered=mailReader.formatted(message,body,text)}catch{}
    if(!rendered&&text)displayText(text);
    message.ready=rendered?rendered==='text':!!text;
    if(message.ready)reading.opened(r);
    $('details').onclick=()=>showHeaders(r,from,body);
    $('files').innerHTML=body.attachments.map((f,i)=>'<button class="file" data-file="'+i+'"><span class="clip">'+esc(f.name)+'</span> '+(f.size?Math.ceil(f.size/1024)+' KB':'Unavailable')+'</button>').join('');
    $('files').onclick=e=>{const b=e.target.closest('[data-file]');if(b)download(r.id,body.attachments[b.dataset.file].part)};
   }
   if(!text&&!rendered){
    status.textContent='Preview only · Full message unavailable';
    if(body?.attachments?.length){
     document.querySelector('.preview').textContent='';
     status.textContent='No message text. See attachments below.';
    }else if(reconnect){
     status.textContent='Preview only · Sign in again to read the full message.';
     const accounts=document.createElement('button');
     accounts.textContent='Mail accounts';
     accounts.onclick=()=>openConnectionsSettings();
     status.append(accounts);
    }else if(data.capabilities?.read){
     const retry=document.createElement('button');
     retry.id='retryMessage';retry.textContent='Try again';
     retry.onclick=()=>{
      if($('why')!==why||current()?.id!==r.id)return;
      bodyReads.leave();reading.intent(r.id);read(true);
     };
     status.append(retry);
    }
   }
   // Native providers omit replyTo when an explicit header is ambiguous.
   // The preview sender cannot resolve that ambiguity.
   const target=device?body?.replyTo:body?.replyTo||r.sender;
   const unavailable=device&&!validRecipient(target);
   const everyone=recipients(body);
   const threaded=!!body&&!!r.header&&!!r.subject&&data.richSenders?.includes(r.account);
   const reply=(answer,addresses={to:[target]})=>compose({from,...addresses,
    ...(threaded?{replyId:r.id}:{}),subject:/^re:/i.test(r.subject)?r.subject:'Re: '+r.subject,text:answer});
   $('reply').disabled=!data.capabilities?.drafts||!validRecipient(target);
   if(device)$('reply').title=unavailable?missingTarget:'Reply (R)';
   $('reply').onclick=unavailable?null:()=>reply('');
   $('replyAll').disabled=!data.capabilities?.drafts||!everyone;
   $('replyAll').title=unavailable?missingTarget:everyone?'Reply All (Shift R)':'Reply All unavailable without complete recipients';
   $('replyAll').onclick=()=>{if(everyone)reply('',everyone)};
   $('forward').disabled=!text||!data.capabilities?.drafts;
   $('forward').title=text?'Forward (Shift F)':'Forward needs the original message text';
   $('forward').onclick=()=>compose({from,subject:'Fwd: '+r.subject,text:'\n\n---------- Forwarded message (text only) ----------\nFrom: '+r.sender+'\nDate: '+full(r.time)+'\nSubject: '+r.subject+'\n\n'+text});
   $('suggest').hidden=!canAssist();$('suggest').disabled=$('reply').disabled;
   if(device)$('suggest').title=unavailable?missingTarget:'Suggest reply';
   $('suggest').onclick=async e=>{
    if(unavailable)return;
    const b=e.currentTarget;b.disabled=true;b.textContent='Drafting…';
    const visible=()=>b.isConnected&&!b.hidden&&canAssist()&&!document.hidden&&!$('dialog').open&&
     current()?.id===r.id&&!document.body.classList.contains('drawer')&&(!mobile()||document.body.classList.contains('reading'));
    try{
     const v=await (globalThis.dayfoldAI?dayfoldAI.suggest(r):api('suggest',{id:r.id}));
     if(visible()&&!$('reply').disabled)reply(v.text);
    }catch{if(visible())notice('Suggestion unavailable. Check AI settings.')}
    finally{b.disabled=$('reply')?.disabled??true;b.textContent='Suggest reply'}
   };
 };
 $('reply').disabled=$('replyAll').disabled=$('forward').disabled=true;
 $('reply').onclick=$('replyAll').onclick=$('forward').onclick=null;
 if(device){
  $('suggest').disabled=true;
  $('reply').title=$('replyAll').title=$('suggest').title=missingTarget;
 }
 if(!data.capabilities?.read||reconnect){bodyReads.leave();return show()}
 if(document.hidden||mobile()&&!document.body.classList.contains('reading'))return bodyReads.leave();
 bodyReads.open(r,why,immediate,show);
}
function openItem(id){
 reset('inbox');const r=all.find(r=>r.id===id);
 if(!r)return;
 if(r.done)reset('check');else if(r.later>now())reset('clock');else if(refine.isFiltered(r))reset('cat-'+categoryFor(r));
 select(id,true);
}
function todayBrief(){
 if(!data)return;
 const inbox=all.filter(r=>match(r,'inbox')),recent=inbox.filter(r=>r.time>now()-86400);
 const groups=[['Needs a reply',inbox.filter(r=>r.needsReply)],['Returned',inbox.filter(r=>due(r)&&!r.needsReply)],
  ['Needs attention',inbox.filter(r=>focus(r)&&!due(r)&&!r.needsReply)],
  ['Eligible for cleanup',inbox.filter(r=>inboxPolicy.cleanup(r,data.delivery,now()))]];
 const summary=groups.filter(([,items])=>items.length).map(([title,items])=>{
  const buttons=items.slice(0,6).map(r=>{
   const label=due(r)?'Due':pinned(r)?'Flagged':r.needsReply?'Needs reply':reasons[r.reason]||'Review';
   return '<button data-jump="'+esc(r.id)+'"><span class="brief-rows"><b class="clip">'+esc(name(r))+
    '</b><small class="clip">'+esc(r.subject||'(No subject)')+'</small></span><span class="meta">'+esc(label)+'</span></button>';
  });
  return '<h3>'+title+' · '+items.length+'</h3>'+buttons.join('');
 }).join('');
 const seasonal=typeof seasons==='undefined'?'':seasons.greeting(data?.display?.seasonal!==false);
 const d=modal('Daily Brief',seasonal+'<p class="brief-count">'+recent.length.toLocaleString()+' in the last 24 hours · '+
  inbox.filter(r=>r.unread).length.toLocaleString()+' unread in Inbox</p>'+
  '<div id="digest" class="review"></div><p class="digest-note" id="digestNote" hidden></p>'+
  (summary||'<p>No requests, reminders or flagged mail need a look right now.</p>')+
  '<button id="seeFocus">View all needing attention</button>');
 d.className='wide';
 d.onclick=e=>{const b=e.target.closest('[data-jump]');if(b){d.close();openItem(b.dataset.jump)}};
 $('seeFocus').onclick=()=>{d.close();reset('inbox');$('search').value='is:focus';render(true)};
 if(canAssist()){
  const digest=$('digest');digest.textContent='Preparing a daily brief…';
  const recentRows=inbox.filter(r=>r.time>now()-7*86400&&r.time<=now()+60&&(r.subject.trim()||r.snippet.trim())).sort((a,b)=>b.time-a.time).slice(0,12);
  if(globalThis.dayfoldAI&&recentRows.length){
   $('digestNote').hidden=false;
   $('digestNote').textContent='Apple Intelligence · '+recentRows.length+' recent Inbox previews from the past week';
  }
  (globalThis.dayfoldAI?dayfoldAI.brief(recentRows):api('brief')).then(v=>digest.textContent=v.text).catch(()=>digest.textContent='AI brief unavailable.');
 }
}
function startSearch(){
 document.body.className='';$('search').focus();$('search').select();
}
function commands(){
 if(!data||$('commands').disabled)return;
 const actions=[['Compose','C',()=>compose()],['Search all','/',startSearch],['Daily Brief','',todayBrief],
  ['Drafts','',drafts],...Object.entries(views).map(([k,v])=>[v,'',()=>reset(k)]),
  ...Object.entries(categories).map(([k,v])=>[v,'',()=>reset('cat-'+k)]),
  ...data.accounts.map(a=>['Inbox · '+a.address,'',()=>reset(a.id)]),
  [globalThis.dayfoldDevice?'Get Mail':'Refresh from Dayfold','',()=>$('sync').click()],
  ['Appearance','',()=>openSettings('appearance')],['Settings','⌘ ,',()=>openSettings()],
  ['Mail accounts','',openConnectionsSettings],['Keyboard shortcuts','?',help]];
 if(current()&&(!mobile()||document.body.classList.contains('reading'))){
  actions.push(['Change category','L',()=>$('category')?.click()],['Toggle flag','F',pin],
   ['Remind me later','H',snooze],[refine.action(current()),'E',done],['Reply','R',()=>$('reply')?.click()]);
  if(data?.display)actions.push([reading.title(current()),'U',()=>reading.toggle(current())]);
  if(!$('replyAll').disabled)actions.push(['Reply All','Shift R',()=>$('replyAll').click()]);
  if(!$('forward').disabled)actions.push(['Forward','Shift F',()=>$('forward').click()]);
 }
 const d=modal('Commands','<input id="find" autocomplete="off" aria-label="Find a command" placeholder="Find a command…">'+
  '<div id="results">'+actions.map(([label,key],i)=>'<button data-command="'+i+'">'+esc(label)+(key?'<kbd>'+key+'</kbd>':'')+
  '</button>').join('')+'<p hidden id="noCommand">No matching commands</p></div>');
 const find=$('find'),buttons=[...d.querySelectorAll('[data-command]')];
 let matches,index;
 function highlight(at){
  buttons.forEach(b=>b.classList.remove('chosen'));
  index=matches.length?(at+matches.length)%matches.length:0;
  const active=matches[index];if(!active)return;
  active.classList.add('chosen');active.scrollIntoView({block:'nearest'});
 }
 find.oninput=()=>{
  buttons.forEach((b,i)=>b.hidden=!actions[i][0].toLowerCase().includes(find.value.trim().toLowerCase()));
  matches=buttons.filter(b=>!b.hidden);$('noCommand').hidden=!!matches.length;highlight(0);
 };
 find.focus();find.oninput();
 find.onkeydown=e=>{
  if(e.isComposing||!['Enter','ArrowDown','ArrowUp'].includes(e.key))return;
  e.preventDefault();e.stopPropagation();
  if(e.key==='Enter')matches[index]?.click();
  else highlight(index+(e.key==='ArrowDown'?1:-1));
 };
 d.onclick=e=>{
   const b=e.target.closest('[data-command]');if(b){d.close();actions[b.dataset.command][2]()}
 };
}
$('commands').onclick=commands;$('today').onclick=todayBrief;
load(true);
refreshAssistance();

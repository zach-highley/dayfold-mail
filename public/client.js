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
     notice('Changed on another device. Refreshing…');
   }finally{busy=false}
   lastVersion='';await load(true);
 };
}
function explain(r){
 if(due(r))return 'Your reminder is due.';
 if(r.flagged)return 'Flagged in the original mailbox.';
 if(r.star)return 'Flagged in Dayfold.';
 if(r.routine)return 'Read, over 30 days old and matched a routine message pattern.';
 if(r.priority)return (reasons[r.reason]||'Attention')+' signal in the sender, subject or preview.';
 return r.important?'Marked important by your provider.':'Kept in your inbox for review.';
}
async function download(id,part){
 try{
  const f=await api('message',{id,part});
  const bytes=Uint8Array.from(atob(f.base64),c=>c.charCodeAt(0));
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
  a.download=f.name.replace(/[\/\\:\x00-\x1f]/g,'_');a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
 }catch{notice('Attachment unavailable or too large.')}
}
// Never turn message data into HTML or a navigation target. Show the actual
// parsed host, with the complete address available only for inspection or copy.
const webAddress=/https?:\/\/[^\s<>"\u0000-\u001f\u007f]+/giu;
function inspectAddress(value){
 let end=value.length;
 while(end&&'.,;:!'.includes(value[end-1]))end--;
 const address=value.slice(0,end);
 if(/[\\\u202a-\u202e\u2066-\u2069]/u.test(address))return;
 try{
  const url=new URL(address);
  if(!url.username&&!url.password&&url.host)return {address,host:url.host};
 }catch{}
}
function compactSnippet(input){
 return input.replace(webAddress,value=>inspectAddress(value)?.host||value);
}
function showAddress(address,host){
 modal('Web address','<p>Destination <bdi>'+esc(host)+'</bdi></p><p id="webAddress" dir="ltr">'+esc(address)+'</p>'+
  '<button id="copyAddress" class="primary">Copy address</button><p role="status" id="copyStatus"></p>');
 const status=$('copyStatus');
 $('copyAddress').onclick=async()=>{
  try{await navigator.clipboard.writeText(address);status.textContent='Copied'}
  catch{status.textContent='Select the address above to copy it.'}
 };
}
function displayText(text){
 const el=document.querySelector('.preview');
 el.replaceChildren();
 let cursor=0,count=0;
 for(const m of text.matchAll(webAddress)){
  if(++count>200)break;
  const result=inspectAddress(m[0]);
  if(!result)continue;
  const {address,host}=result;
  const button=document.createElement('button');
  button.className='message-url';button.dir='ltr';
  button.setAttribute('aria-label','Inspect web address for '+host);
  button.innerHTML=icon('link');button.append(host);
  button.onclick=()=>showAddress(address,host);
  el.append(text.slice(cursor,m.index),button);cursor=m.index+address.length;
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
function wireMessage(r){
 const from=data.accounts.find(a=>a.id===r.account).address;
 const why=$('why');
 displayText(r.snippet||'Preview unavailable.');
 $('details').onclick=()=>showHeaders(r,from);
 const show=body=>{
   if(current()?.id!==r.id||$('why')!==why)return;
   const text=body?.text||r.snippet||'';
   $('messageState').textContent=body?'':'Preview only · Full message unavailable';
   if(body){
    displayText(text||'No readable text');
    $('details').onclick=()=>showHeaders(r,from,body);
    $('files').innerHTML=body.attachments.map((f,i)=>'<button class="file" data-file="'+i+'"><span class="clip">'+esc(f.name)+'</span> '+(f.size?Math.ceil(f.size/1024)+' KB':'Unavailable')+'</button>').join('');
    $('files').onclick=e=>{const b=e.target.closest('[data-file]');if(b)download(r.id,body.attachments[b.dataset.file].part)};
   }
   const target=body?.replyTo||r.sender;
   const everyone=recipients(body);
   const reply=(answer,addresses={to:[target]})=>compose({from,...addresses,subject:/^re:/i.test(r.subject)?r.subject:'Re: '+r.subject,text:answer});
   $('reply').disabled=!data.capabilities?.drafts||!validRecipient(target);
   $('reply').onclick=()=>reply('');
   $('replyAll').disabled=!data.capabilities?.drafts||!everyone;
   $('replyAll').title=everyone?'Reply All (Shift R)':'Reply All unavailable without complete recipients';
   $('replyAll').onclick=()=>{if(everyone)reply('',everyone)};
   $('forward').disabled=!body||!data.capabilities?.drafts;
   $('forward').onclick=()=>compose({from,subject:'Fwd: '+r.subject,text:'\n\n---------- Forwarded message (text only) ----------\nFrom: '+r.sender+'\nDate: '+full(r.time)+'\nSubject: '+r.subject+'\n\n'+text});
   $('suggest').hidden=!canAssist();$('suggest').disabled=$('reply').disabled;
   $('suggest').onclick=async e=>{
    const b=e.currentTarget;b.disabled=true;b.textContent='Drafting…';
    try{const v=await (globalThis.dayfoldAI?dayfoldAI.suggest(r):api('suggest',{id:r.id}));if(b.isConnected&&!$('dialog').open&&!$('reply').disabled)reply(v.text)}
    catch{notice('Suggestion unavailable. Check AI settings.')}
    finally{b.disabled=false;b.textContent='Suggest reply'}
   };
 };
 $('reply').disabled=$('replyAll').disabled=$('forward').disabled=true;
 $('reply').onclick=$('replyAll').onclick=$('forward').onclick=null;
 if(!data.capabilities?.read)return show();
 if(mobile()&&!document.body.classList.contains('reading'))return;
 if(message?.id!==r.id){
   const job={id:r.id};
   job.promise=new Promise(resolve=>setTimeout(resolve,170)).then(()=>{
    if(message!==job)return;
    return api('message',{id:r.id});
   });
   message=job;
 }
 $('messageState').textContent='Loading message…';
 message.promise.then(show).catch(()=>{if(message?.id===r.id)message=null;show()});
}
function openItem(id){
 reset('inbox');const r=all.find(r=>r.id===id);
 if(!r)return;
 if(r.done)reset('check');else if(r.later>now())reset('clock');
 select(id,true);
}
function todayBrief(){
 if(!data)return;
 const inbox=all.filter(r=>match(r,'inbox')),recent=inbox.filter(r=>r.time>now()-86400);
 const groups=[['Returned',inbox.filter(due)],['Needs attention',inbox.filter(r=>focus(r)&&!due(r))],['Routine · 30 days or older',inbox.filter(r=>r.routine)]];
 const d=modal('Today','<p>'+recent.length+' in the last 24 hours · '+inbox.filter(r=>r.unread).length+' unread</p>'+
  '<div id="digest" class="review"></div>'+groups.map(([title,items])=>'<h3>'+title+' · '+items.length+'</h3>'+
    (items.length?items.slice(0,6).map(r=>'<button data-jump="'+r.id+'"><span class="clip">'+esc(r.subject||name(r))+'</span><span class="meta">'+esc(due(r)?'Due':pinned(r)?'Flagged':reasons[r.reason]||'Review')+'</span></button>').join(''):'<p>Nothing here right now.</p>')).join('')+
  '<button id="seeFocus">View all needing attention</button>');
 d.className='wide';
 d.onclick=e=>{const b=e.target.closest('[data-jump]');if(b){d.close();openItem(b.dataset.jump)}};
 $('seeFocus').onclick=()=>{d.close();reset('inbox');$('search').value='is:focus';render(true)};
 if(canAssist()){
  const digest=$('digest');digest.textContent='Preparing a daily brief…';
  const recentRows=inbox.filter(r=>r.time>now()-7*86400&&r.time<=now()+60&&(r.subject.trim()||r.snippet.trim())).sort((a,b)=>b.time-a.time).slice(0,12);
  (globalThis.dayfoldAI?dayfoldAI.brief(recentRows):api('brief')).then(v=>digest.textContent=v.text).catch(()=>digest.textContent='AI brief unavailable.');
 }
}
function startSearch(){
 document.body.className='';$('search').focus();$('search').select();
}
function commands(){
 const actions=[['Compose','C',()=>compose()],['Search all','/',startSearch],['Today','',todayBrief],
  ['Drafts','',drafts],...Object.entries(views).map(([k,v])=>[v,'',()=>reset(k)]),
  ...Object.entries(categories).map(([k,v])=>[v,'',()=>reset('cat-'+k)]),
  ['Appearance','',()=>openSettings('appearance')],['Settings','⌘ ,',()=>openSettings()],
  ['Mail accounts','',openConnectionsSettings],['Keyboard shortcuts','?',help]];
 if(current()&&(!mobile()||document.body.classList.contains('reading'))){
  actions.push(['Change category','L',()=>$('category')?.click()],['Toggle flag','F',pin],
   ['Remind me later','H',snooze],['Toggle Done','E',done],['Reply','R',()=>$('reply')?.click()]);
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

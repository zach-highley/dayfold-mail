'use strict';
const layouts={harbor:'Harbor',nightshift:'Nightshift',paper:'Paper'};
function layout(k){
 if(!Object.hasOwn(layouts,k))k='harbor';
 document.documentElement.dataset.layout=k;
 $('layout').lastChild.textContent=layouts[k]+' layout';
 try{localStorage.setItem('layout',k)}catch{}
}
try{layout(localStorage.getItem('layout'))}catch{layout('harbor')}
$('layout').onclick=()=>{
 const notes=['Classic three panes','Dense and dark','Quiet reading'];
 const d=modal('Choose a layout',Object.entries(layouts).map(([k,v],i)=>
   '<button data-look="'+k+'"><b>'+v+'</b><span class="meta">'+notes[i]+'</span></button>').join(''));
 d.onclick=e=>{const b=e.target.closest('[data-look]');if(b){layout(b.dataset.look);d.close();document.body.classList.remove('drawer')}};
};
let message,preferences={};
function explain(r){
 if(due(r))return 'Your reminder is due.';
 if(r.flagged)return 'Flagged in the original mailbox.';
 if(r.star)return 'You pinned this message.';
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
function wireMessage(r){
 const from=data.accounts.find(a=>a.id===r.account).address;
 const why=$('why');
 const source=document.querySelector('.eyebrow .label');
 if(source){
  source.title='Why this message?';
  source.onclick=()=>{why.textContent=why.textContent?'':explain(r);why.className='reason'};
 }
 const show=body=>{
   if(current()?.id!==r.id||$('why')!==why)return;
   const text=body?.text||r.snippet||'';
   $('messageState').textContent=body?'':'Preview only · Full message unavailable';
   if(body){
    document.querySelector('.preview').textContent=text||'No readable text';
    $('files').innerHTML=body.attachments.map((f,i)=>'<button class="file" data-file="'+i+'"><span class="clip">'+esc(f.name)+'</span> '+(f.size?Math.ceil(f.size/1024)+' KB':'Unavailable')+'</button>').join('');
    $('files').onclick=e=>{const b=e.target.closest('[data-file]');if(b)download(r.id,body.attachments[b.dataset.file].part)};
   }
   const reply=answer=>compose({from,to:[body?body.replyTo:r.sender].filter(Boolean),subject:/^re:/i.test(r.subject)?r.subject:'Re: '+r.subject,text:answer});
   $('reply').disabled=!data.capabilities?.drafts;
   $('reply').onclick=()=>reply('');
   $('forward').disabled=!body||!data.capabilities?.drafts;
   $('forward').onclick=()=>compose({from,subject:'Fwd: '+r.subject,text:'\n\n---------- Forwarded message (text only) ----------\nFrom: '+r.sender+'\nDate: '+full(r.time)+'\nSubject: '+r.subject+'\n\n'+text});
   $('suggest').hidden=!preferences.ai;
   $('suggest').onclick=async e=>{
    const b=e.currentTarget;b.disabled=true;b.textContent='Drafting…';
    try{const v=await api('suggest',{id:r.id});if(b.isConnected&&!$('dialog').open)reply(v.text)}
    catch{notice('Suggestion unavailable. Check AI settings.')}
    finally{b.disabled=false;b.textContent='Suggest reply'}
   };
 };
 $('reply').disabled=$('forward').disabled=true;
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
    (items.length?items.slice(0,6).map(r=>'<button data-jump="'+r.id+'"><span class="clip">'+esc(r.subject||name(r))+'</span><span class="meta">'+esc(due(r)?'Due':pinned(r)?'Pinned':reasons[r.reason]||'Review')+'</span></button>').join(''):'<p>Nothing here right now.</p>')).join('')+
  '<button id="seeFocus">See all Focus messages</button>');
 d.className='wide';
 d.onclick=e=>{const b=e.target.closest('[data-jump]');if(b){d.close();openItem(b.dataset.jump)}};
 $('seeFocus').onclick=()=>{d.close();reset('inbox');tab='Focus';render(true)};
 if(preferences.ai){
  const digest=$('digest');digest.textContent='Preparing a daily brief…';
  api('brief').then(v=>digest.textContent=v.text).catch(()=>digest.textContent='AI brief unavailable.');
 }
}
async function history(){
 try{
  const list=await api('history');
  const d=modal('Automatic cleanup',list.length?list.map((entry,i)=>'<button data-undo="'+i+'"><span class="clip">'+
    esc(all.find(r=>r.id===entry.id)?.subject||'Message')+'</span> Undo</button>').join(''):'<p>No automatic changes to undo.</p>');
  d.onclick=async e=>{
    const b=e.target.closest('[data-undo]');if(!b)return;
    const {id,rev}=list[b.dataset.undo];b.disabled=true;
    try{await api('undo',{id,rev});d.close();await load(true);notice('Restored to Inbox')}
    catch{d.close();notice('Changed on another device. Refresh.')}
  };
 }catch{notice('History unavailable.')}
}
async function settings(){
 try{
  preferences=await api('settings');
  const d=modal('Settings','<h3>Mail accounts · '+data.accounts.length+'</h3>'+
   data.accounts.map(a=>'<p class="clip">'+esc(a.address)+' · '+esc(a.provider)+'</p>').join('')+
   '<h3>Assistant</h3><label><input type="checkbox" id="ai">Enable AI · Beta</label>'+
   '<p>Daily briefs and suggested replies use message previews with gpt-oss:20b on your server. Check drafts before sending.</p>'+
   (preferences.available?'':'<p>Local model unavailable. Start Ollama with gpt-oss:20b on your server to enable.</p>')+
   '<label><input type="checkbox" id="clean">Automatic cleanup</label>'+
   '<p>Move eligible read mail older than 30 days to Done in Dayfold only. Keep flags, important, and uncertain messages in Inbox.</p>'+
   '<button id="history">Review and undo cleanup</button><button class="primary" id="apply">Save settings</button>');
  d.className='wide';
  $('ai').checked=preferences.ai;$('ai').disabled=!preferences.available&&!preferences.ai;
  $('clean').checked=preferences.cleanup;
  $('history').onclick=history;
  $('apply').onclick=async()=>{
   try{preferences=await api('settings',{ai:$('ai').checked,cleanup:$('clean').checked});d.close();read();notice('Settings saved')}
   catch{notice('Couldn’t save settings.')}
  };
 }catch{notice('Settings unavailable. Check sync.')}
}
function commands(){
 const actions=[['Compose','C',()=>compose()],['Search all','/',()=>{document.body.className='';$('search').focus()}],
  ['Today','',todayBrief],['Focus','',()=>{reset('inbox');tab='Focus';render(true)}],
  ['Drafts','',drafts],['Pinned','',()=>reset('star')],['Later','',()=>reset('clock')],['Done','',()=>reset('check')],
  ['Appearance','',()=>$('layout').click()],['Settings','',settings]];
 const d=modal('Commands','<input id="find" autocomplete="off" placeholder="Find a command…">'+actions.map(([label,key],i)=>
  '<button data-command="'+i+'">'+label+(key?'<kbd>'+key+'</kbd>':'')+'</button>').join(''));
 const find=$('find');find.focus();
 find.oninput=()=>d.querySelectorAll('[data-command]').forEach(b=>b.hidden=!b.textContent.toLowerCase().includes(find.value.toLowerCase()));
 find.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();e.stopPropagation();d.querySelector('[data-command]:not([hidden])')?.click()}};
 d.onclick=e=>{const b=e.target.closest('[data-command]');if(b){d.close();actions[b.dataset.command][2]()}};
}
$('settings').onclick=settings;$('commands').onclick=commands;$('today').onclick=todayBrief;
load(true).then(async()=>{if(data?.capabilities?.drafts)try{preferences=await api('preferences');if($('suggest'))$('suggest').hidden=!preferences.ai}catch{}});

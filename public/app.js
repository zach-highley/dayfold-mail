'use strict';
const $=id=>document.getElementById(id);
const localMail=!!globalThis.dayfoldDevice||globalThis.location?.protocol==='dayfold-inbox:';
const icons={
 asks:'M5 17H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9l-6 4v-4z M8 10h.1M12 10h.1M16 10h.1',
 archive:'M3 4h18v4H3z M5 8v12h14V8 M10 12h4',
 calendar:'M4 5h16v16H4z M4 10h16 M8 3v4 M16 3v4 M8 14h2 M14 14h2 M8 17h2',
 draft:'M6 2h8l5 5v15H6z M14 2v6h5 M9 12h6 M9 16h4',
 command:'M9 9h6v6H9zM9 9H6a3 3 0 1 1 3-3v3m6 0V6a3 3 0 1 1 3 3h-3m0 6h3a3 3 0 1 1-3 3v-3m-6 0v3a3 3 0 1 1-3-3z',
 more:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12h.2m3.7 0h.2m3.7 0h.2',
 warm:'M12 21C9 18 2 13 2 8a5 5 0 0 1 10-1 5 5 0 0 1 10 1c0 5-7 10-10 13Z',
 support:'M3 14v-3a9 9 0 0 1 18 0v5q0 5-7 5h-3M3 11h4v7H5q-2 0-2-2zm18 0h-4v7h2',
 sponsor:'M4 9h5l11-5v15L9 14H4q-3 0-3-2.5T4 9ZM7 14l2 7h4l-2-6M9 9v5',
 finance:'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM2 10h20M6 15h4',
 travel:'M11 4q1-4 2 0l1 5 8 5v2l-8-2-1 5 3 2v1l-4-1-4 1v-1l3-2-1-5-8 2v-2l8-5Z',
 updates:'M5 5h16v14q0 2-2 2H5q-2 0-2-2V9h3v10q0 2-1 2M10 9h7m-7 4h7m-7 4h4',
 personal:'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21q0-7 8-7t8 7Z',
 other:'M3 6h7l2 2h9v12H3zM3 11h18',
 edit:'M14 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-9 M9 12 19 2l3 3-10 10-4 1Z',
 settings:'M3 7h5m5 0h8M3 17h9m5 0h4M13 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M17 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
 reply:'M10 4 2 11l8 7v-4.5c5.5 0 9 2 12 6C21.8 12 18.2 8 10 8.5Z',
 replyAll:'M9 4 1 11l8 7 M15 4l-8 7 8 7v-4.5c3.5 0 6 2 8 6C22.8 12 21 8 15 8.5Z',
 link:'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
 forward:'M14 6l7 6-7 6v-4q-8-1-11 5Q4 8 14 9Z',
 inbox:'M3 13 6 5h12l3 8v6H3z M3 13h5l2 3h4l2-3h5',
 star:'M12 3l2.8 6 6.6.7-4.9 4.6 1.4 6.4-5.9-3.3-5.9 3.3 1.4-6.4L2.6 9.7 9.2 9Z',
 clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2',
 check:'m4 12 5 5L20 6',close:'M6 6l12 12M18 6 6 18',
 filter:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M7 10h10m-8 4h6',
 search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
 panel:'M3 5h18v14H3z M9 5v14',down:'m6 9 6 6 6-6',up:'m6 15 6-6 6 6',left:'m15 5-7 7 7 7',
 keyboard:'M2 5h20v14H2z M6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15h8',
 open:'M14 4h6v6M20 4 9 15 M10 5H4v15h15v-6',
 refresh:'M20 10a8 8 0 0 0-14-3L3 10m0-5v5h5 M4 14a8 8 0 0 0 14 3l3-3m0 5v-5h-5',
 attention:'M12 8v5m0 3h.01M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0',
 priority:'M12 3 9 9l-6 3 6 3 3 6 3-6 6-3-6-3z',
 old:'M3 10a9 9 0 1 1 1 7M3 4v6h6M12 7v5l3 2',
 flag:'M5 21V4q4-2 8 0t7 0v11q-3 2-7 0t-8 0'
};
const icon=k=>'<svg '+(k==='left'?'class="chevron" ':'')+'viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[k]+'"/></svg>';
document.querySelectorAll('[data-icon]').forEach(b=>b.insertAdjacentHTML('afterbegin',icon(b.dataset.icon)));
const esc=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const mobile=()=>matchMedia('(max-width:740px)').matches;
const now=()=>Math.floor(Date.now()/1000);
const fmt=(t,options)=>new Date(t*1000).toLocaleString(undefined,options);
const today=t=>new Date(t*1000).toDateString()===new Date().toDateString();
const when=t=>fmt(t,today(t)?{hour:'numeric',minute:'2-digit'}:{month:'short',day:'numeric'});
const full=t=>fmt(t,{dateStyle:'medium',timeStyle:'short'});
const focus=r=>r.needsReply||due(r)||pinned(r)||(r.priority&&r.time>now()-7*86400);
const due=r=>r.later>0&&r.later<=now();
const pinned=r=>r.star||r.flagged;
const views={inbox:'All Inboxes',star:'Flagged',old:'30+ Days',clock:'Later',check:'Archive',asks:'Needs a Reply'};
const reasons={C:'Time-sensitive',S:'Account or service',P:'Partnership',B:'Billing',A:'Request',D:'Upcoming',attention:'Alert'};
let data,all=[],rows=[],selected='',view='inbox',tab='All',onlyUnread=false,busy=false,loading=false,limit=65,failed=false;
let undoTimer,lastVersion='';
let deviceRefreshing=false,deviceChanged=false,refreshFailed=false;
let failedAccounts=[];
function match(r,k){
 if(k==='clock')return r.later>now();
 if(k==='check')return r.done;
 if(k==='star')return pinned(r);
 if(k==='asks')return r.needsReply===true;
 if(k.startsWith('cat-'))return categoryFor(r)===k.slice(4);
 if(k==='old')return r.old;
 return (k==='inbox'||r.account===k)&&refine.keep(r);
}
function name(r){return r.name||r.sender.split('@')[0]||'Unknown sender'}
function avatar(r){
 const v=name(r),initials=v.split(/[ ._-]+/).slice(0,2).map(p=>[...p][0]||'').join('').toUpperCase();
 return '<span aria-hidden="true" class="avatar c'+(v.charCodeAt(0)%7)+'">'+esc(initials)+'</span>'
}
function count(arr){return arr.length.toLocaleString()}
function navigation(){
 const nav=(key,title,mark)=>{
  const active=view===key&&!$('search').value.trim();
  const unread=key==='inbox'||data.accounts.some(a=>a.id===key);
  const total=all.filter(r=>(!unread||r.unread)&&match(r,key)).length;
  const label=title+', '+total.toLocaleString()+(unread?' unread':' messages');
  return '<button title="'+esc(label)+'" aria-label="'+esc(label)+'" '+(active?'class="active" aria-current="page" ':'')+
   'data-view="'+esc(key)+'">'+mark+'<span class="clip">'+esc(title)+'</span>'+
   (total?'<span class="num">'+total.toLocaleString()+'</span>':'')+'</button>';
 };
 const box=k=>nav(k,views[k],icon(k==='star'?'flag':k==='check'?'archive':k));
 $('views').innerHTML=['inbox','asks','star','old'].map(box).join('');
 $('secondary').innerHTML=['clock','check'].map(box).join('');
 $('filters').innerHTML=Object.entries(categories).map(([k,title])=>nav('cat-'+k,title,icon(k))).join('');
 $('accounts').innerHTML=data.accounts.map((a,i)=>nav(a.id,a.address,'<span class="dot c'+i+'"></span>')).join('');
 $('accountCount').textContent=data.accounts.length;
}
function updateStatus(){
 if(!data)return;
 const age=Math.max(0,Math.floor((now()-data.at)/60));
 const partial=localMail&&data.failedAccounts?.length;
 const incomplete=localMail&&data.partialAccounts?.length;
 const reconnect=localMail&&data.reconnectAccounts?.length;
 const stale=failed||refreshFailed||partial||(localMail&&data.offline)||age>=6||now()-data.indexTime>3600;
 $('warning').hidden=!stale;
 $('warning').textContent=localMail?(reconnect?(reconnect===1?'One account needs':'Some accounts need')+' a new sign-in. Open Settings → Mail accounts.':
  data.offline?'Inbox is offline. Your saved drafts are available.':
  incomplete?'Some messages couldn’t load. Retry to check for the rest.':
  partial===data.accounts.length?'Mail couldn’t refresh. Retry or check Settings → Mail accounts.':partial?'Some accounts couldn’t refresh. Retry or check Settings → Mail accounts.':
  'Showing mail from '+full(data.at)+'. Try again to check for new mail.'):'Saved view · Snapshot '+full(data.at)+' · Source '+full(data.indexTime);
 $('sync').innerHTML=icon('refresh')+(deviceRefreshing?'Checking mail…':stale?'Saved view · Retry':age<1?'Synced just now':'Synced '+(age<60?age+'m':Math.floor(age/60)+'h')+' ago');
 $('sync').title=localMail?'Get Mail':'Last snapshot '+full(data.at)+'. Refresh from Dayfold';
 if(localMail)$('sync').disabled=deviceRefreshing;
}
function render(reset=false){
 if(!data)return;
 seasons.paint(data?.display?.seasonal!==false);
 const priorIndex=rows.findIndex(r=>r.id===selected);
 const priorView=document.activeElement?.dataset?.view;
 const priorTab=document.activeElement?.dataset?.tab;
 navigation(); updateStatus();
 if(priorView)document.querySelector('[data-view="'+CSS.escape(priorView)+'"]')?.focus({preventScroll:true});
 const query=$('search').value.toLowerCase().trim();
 const matches=compileQuery(query,{flagged:pinned,focus,due,inbox:r=>match(r,'inbox'),later:r=>match(r,'clock'),
  cleanup:r=>inboxPolicy.cleanup(r,data.delivery,now()),
  address:r=>data.accounts.find(a=>a.id===r.account).address});
 const matching=all.filter(r=>query?matches(r):match(r,view));
 const base=onlyUnread?matching.filter(r=>r.unread):matching;
 const routine=view==='old'&&!query;
 const refined=refine.tabs(base,!query&&view.startsWith('cat-')?view.slice(4):'',matching);
 rows=routine&&tab==='Routine only'?base.filter(r=>inboxPolicy.cleanup(r,data.delivery,now())):refined.rows;
 if(view==='clock'&&!query)rows.sort((a,b)=>a.later-b.later);
 else if(!query)rows.sort((a,b)=>+due(b)-+due(a)||b.time-a.time);
 $('tabs').innerHTML=refined.html+(routine?'<button data-tab="Routine only" aria-pressed="'+(tab==='Routine only')+'">Routine only</button>':'')+
  (onlyUnread?'<button data-tab="Unread" aria-pressed="true">Unread '+icon('close')+'</button>':'');
 if(priorTab){
  const target=Array.from($('tabs').querySelectorAll('[data-tab]')).find(b=>b.dataset.tab===priorTab);
  (target||$('tabs').querySelector('[aria-pressed=true]')||$('unread')).focus({preventScroll:true});
 }
 if(refined.html){
  const rail=$('tabs'),active=rail.contains(document.activeElement)?document.activeElement:rail.querySelector('[aria-pressed=true]');
  if(active)rail.scrollLeft=Math.max(0,active.offsetLeft-rail.offsetLeft-rail.clientWidth/2+active.clientWidth/2);
 }
 const title=query?'Search results':views[view]||categories[view.slice(4)]||data.accounts.find(a=>a.id===view)?.address||'Inbox';
 document.querySelector('h1').textContent=data.isolated?'TEST · '+title:title;
 $('back').title='Back to '+title;
 const badge=view==='inbox'&&!query;
 $('count').textContent=badge?count(rows.filter(r=>r.unread))+' unread':count(rows);
 $('count').title=count(rows)+' messages';
 $('unread').setAttribute('aria-pressed',onlyUnread);
 if(reset){reading.intent('');limit=65;$('rows').scrollTop=0;selected=''}
 if(!rows.some(r=>r.id===selected)){
  selected=rows[reset||priorIndex<0?0:Math.min(priorIndex,rows.length-1)]?.id||'';document.body.classList.remove('reading');
 }
 drawList();read();
}
const mailbox=mailList($('rows'),id=>rows.find(r=>r.id===id),select,drawList);
guardReaderTools($('tools'),current,notice);
function drawList(){
 if(!data||mailbox.paused())return;
 let html='',last='';
 const mixed=data.accounts.length>1&&($('search').value.trim()||!data.accounts.some(a=>a.id===view));
 const accountById=new Map(data.accounts.map(a=>[a.id,a.address]));
 for(const r of rows.slice(0,limit)){
  const group=due(r)?'Returned':view==='clock'?'Scheduled':today(r.time)?'Today':fmt(r.time,{month:'long',year:'numeric'});
  if(group!==last){html+='<div class="group">'+esc(group)+'</div>';last=group}
  const category=categoryFor(r);
  html+='<button class="row'+(r.unread?' unread':'')+(selected===r.id?' selected':'')+'" tabindex="'+(selected===r.id?0:-1)+'" data-id="'+r.id+'">'+(r.unread?'<span class="sr-only">Unread</span>':'')+avatar(r)+
   '<span class="summary"><span class="line"><span class="from">'+esc(name(r))+'</span>'+
   (pinned(r)?'<span class="pinned" aria-label="Flagged">'+icon('flag')+'</span>':
    focus(r)?'<span class="attention" title="'+esc(explain(r))+'" aria-label="Needs attention">'+icon('attention')+'</span>':'')+
   '<span class="time">'+esc(when(view==='clock'?r.later:r.time))+'</span></span>'+
   '<span class="subj">'+esc(r.subject||'(No subject)')+'</span><span class="snippet">'+esc(compactSnippet(r.snippet||r.sender))+'</span>'+
   '<span class="source-line">'+esc(refine.label(r))+
   (mixed?'<bdi class="row-account">'+esc(accountById.get(r.account))+'</bdi>':'')+'</span></span></button>';
 }
 if(!rows.length)html='<div class="empty">'+icon('inbox')+(onlyUnread?'No unread messages here.':
  view==='old'&&tab==='Routine only'?'No read promotions qualify. Flags, reminders and uncertain mail stay put.':'No messages in this view.')+'</div>';
 mailbox.paint(html);
}
function current(){return rows.find(r=>r.id===selected)}
function read(immediate=false){
 if(!data)return;
 const r=current(),i=rows.indexOf(r);
 $('prev').disabled=i<1;$('next').disabled=i<0||i===rows.length-1;
 for(const k of ['archive','star','more'])$(k).disabled=!r;
 if(!r)for(const k of ['reply','replyAll','forward'])$(k).disabled=true;
 if(!r){bodyReads.leave();$('star').setAttribute('aria-pressed',false);$('reader').innerHTML='<div class="empty">'+icon('inbox')+'No message selected</div>';return}
 const archive=$('archive');
 archive.title=r.done?'Move to Inbox (E)':'Archive in Dayfold (Delete)';
 archive.setAttribute('aria-label',refine.action(r));
 archive.innerHTML=icon(r.done?'inbox':'archive');
 $('star').setAttribute('aria-pressed',pinned(r));
 $('star').title=r.flagged?'Flagged in your mailbox':r.star?'Remove flag (F)':'Flag (F)';
 if(refine.automatic(r))$('star').title+=' · '+refine.automatic(r);
 $('star').setAttribute('aria-label',$('star').title);
 const n=data.accounts.findIndex(a=>a.id===r.account),category=categoryFor(r);
 const state=refine.status(r);
 if(mobile()&&!document.body.classList.contains('reading'))bodyReads.leave();
 if(retainReader(r,immediate)){
  const button=$('category');
  if(button.dataset.cat!==category){
   button.dataset.cat=category;
   button.innerHTML=icon(category)+esc(categories[category])+icon('down');
   button.setAttribute('aria-label','Change category, '+categories[category]);
  }
  button.onclick=()=>categorize(r);
  $('readerStatus').textContent=state;
  $('readerStatus').hidden=!state;
  return;
 }
 $('reader').innerHTML='<div class="body"><div class="person">'+avatar(r)+
  '<div class="person-info"><div class="line"><b class="clip">'+esc(name(r))+'</b><span class="time">'+esc(full(r.time))+'</span></div>'+
  '<div class="meta clip">'+esc(r.sender)+'</div><button id="details" aria-label="Show message details"><span class="clip">To '+esc(data.accounts[n].address)+'</span>'+icon('left')+'</button></div></div>'+
  '<h2>'+esc(r.subject||'(No subject)')+'</h2><div class="eyebrow">'+
  '<button id="category" data-cat="'+category+'" aria-label="Change category, '+esc(categories[category])+'">'+icon(category)+
  esc(categories[category])+icon('down')+'</button><span id="readerStatus" class="label"'+(state?'':' hidden')+'>'+esc(state)+'</span>'+
  '<button id="suggest" hidden>Suggest reply</button></div>'+
  '<div id="messageState" class="hint" role="status"></div><div class="preview" dir="auto"></div>'+
  '<div id="files"></div><div id="why"></div></div>';
 $('category').onclick=()=>categorize(r);
 wireMessage(r,immediate);
 $('reader').scrollTop=0;
}
function notice(text,undo){
 clearTimeout(undoTimer);const t=$('toast');t.hidden=false;t.textContent=text;
 if(undo){let b=document.createElement('button');b.textContent='Undo';b.onclick=()=>{t.hidden=true;undo()};t.append(b)}
 undoTimer=setTimeout(()=>t.hidden=true,5200)
}
function select(id,reveal){
 if(!rows.some(r=>r.id===id))return;
 reading.intent(id);
 selected=id;const i=rows.findIndex(r=>r.id===id);
 if(i>=limit){limit=i+50;drawList()}
 const prior=document.querySelector('.row.selected');
 if(prior){prior.classList.remove('selected');prior.tabIndex=-1}
 const b=document.querySelector('[data-id="'+id+'"]');b?.classList.add('selected');
 if(b)b.tabIndex=0;
 if(reveal)b?.scrollIntoView({block:'nearest'});
 if(reveal&&!mobile())b?.focus({preventScroll:true});
 document.body.classList.add('reading');read(true);
}
function step(n){const r=rows[rows.indexOf(current())+n];if(r)select(r.id,true)}
function reset(k){
 if(k==='clock'||k==='check')$('moreViews').open=true;
 if(data?.accounts.some(a=>a.id===k))$('accountList').open=true;
 view=k;tab='All';$('search').value='';onlyUnread=false;document.body.className='';render(true)}
async function change(r,patch,msg,undo=true){
 if(!r||busy)return;
 const latest=all.find(item=>item.id===r.id);
 if(!latest||latest.rev!==r.rev)return notice('Message changed. Check the latest version.');
 r=latest;
 if(loading){notice('Syncing. Try again in a moment.');return}
 const automaticArchive=r.autoArchive;
 const before={star:r.star,done:r.done,later:r.later,keep:r.keep};
 const update={...before,...patch};
 busy=true;
 try{
  const payload={id:r.id,rev:r.rev,...update};
  const res=localMail?await dayfoldDevice.request('choice',payload):await fetch('/api/choice',{
    method:'POST',headers:{'Content-Type':'application/json','X-Inbox':'1'},body:JSON.stringify(payload)});
  if(!res.ok)throw Error(res.status);
  const i=rows.indexOf(r);Object.assign(r,update,{rev:r.rev+1,autoArchive:false});
  if(!r.star)delete r.autoFlag;
  const advance=selected===r.id&&!before.done&&update.done;
  if(advance){
   const next=rows.slice(i+1).find(row=>!row.done)||rows.slice(0,i).reverse().find(row=>!row.done);
   if(next)selected=next.id;
   if(mobile())document.body.classList.remove('reading');
  }else if(selected===r.id&&!match(r,view)&&!$('search').value){
   selected=rows[i+1]?.id||rows[i-1]?.id||'';
   document.body.classList.remove('reading');
  }
  render();
  if(advance&&!mobile())document.querySelector('.row.selected')?.scrollIntoView({block:'nearest'});
  const rev=r.rev;
  notice(msg,undo?async()=>{
   const target=all.find(x=>x.id===r.id);
   if(target?.rev!==rev)return notice(localMail?'Message changed':'Changed on another device');
   if(!automaticArchive)return change(target,before,'Undone',false);
   // The visible state may differ from the saved automatic move. Return to
   // the actual prior revision so a future provider flag can still override it.
   if(busy||loading)return notice('Syncing. Try again in a moment.');
   busy=true;
   try{await api('undo',{id:r.id,rev});notice('Undone')}
   catch(e){notice(e.message==='409'?'Changed elsewhere. Refreshing…':'Couldn’t undo. Check sync.')}
   finally{busy=false;lastVersion='';load(true)}
  }:null)
 }catch(e){notice(e.message==='409'?'Changed elsewhere. Refreshing…':'Couldn’t save. Check sync.');lastVersion=''}
 finally{busy=false;if(!lastVersion)load(true)}
}
function modal(title,body){
 reading.intent('');
 const d=$('dialog');if(d.open)d.close();d.onclick=null;d.oncancel=null;d.removeAttribute('aria-label');d.className='';d.innerHTML='<h2>'+title+'</h2>'+body+'<button id="dismiss">Close</button>';d.showModal();
 $('dismiss').onclick=()=>d.close();return d
}
function snooze(r=current()){
 if(!r)return;
 if(r.later&&!due(r))return change(r,{later:0,done:false,keep:true},'Returned to Inbox');
 const t=new Date(), next=new Date(t);next.setDate(t.getDate()+1);next.setHours(9,0,0,0);
 const mon=new Date(next);mon.setDate(mon.getDate()+(8-mon.getDay())%7);
 const times=[['In 3 hours',new Date(+t+10800000)],['Tomorrow',next],['Next Monday',mon],['In a week',new Date(+next+6*86400000)]];
 const d=modal(pinned(r)?'Remind me in Inbox':'Return to Inbox',times.map(([l,v],i)=>'<button data-when="'+i+'">'+l+'<span class="meta">'+esc(full(+v/1000))+'</span></button>').join(''));
 d.onclick=e=>{const b=e.target.closest('[data-when]');if(b){d.close();change(r,{later:Math.floor(+times[b.dataset.when][1]/1000),done:false},pinned(r)?'Reminder set · Kept in Inbox':'Moved to Later')}}
}
function pin(){
 const r=current();if(!r)return;
 if(r.flagged)return notice('Flagged in your mailbox. Remove the flag there.');
 if(!r.star&&r.autoArchive)return change(r,{star:true,done:false,keep:true},'Flagged · Kept in Inbox');
 change(r,r.star?{star:false,keep:true}:{star:true},
   r.star?'Flag removed':r.done?'Flagged · Still in Archive':'Flagged in Dayfold');
}
function done(r=current()){if(r)change(r,{done:!r.done,later:0,keep:r.done||r.keep},r.done?'Moved to Inbox':'Archived in Dayfold')}
function clearInbox(setup=false){
 mailbox.reset();touch=null;
 reading.intent('');bodyReads.clear();message=null;data=null;all=[];rows=[];selected='';lastVersion='';failed=true;
 document.dispatchEvent(new Event('dayfold-inbox'));
 document.body.classList.remove('reading');
 const main=document.querySelector('main');
 main.classList.toggle('setup',setup||localMail);
 $('toast').hidden=true;
 for(const id of ['views','secondary','filters','accounts','reader','tabs','count','accountCount'])$(id).replaceChildren();
 for(const key of ['reply','replyAll','forward','prev','next','more','archive','star','compose','unread','today','drafts','search','commands'])$(key).disabled=true;
 $('sync').disabled=setup;
 $('warning').hidden=setup;$('warning').textContent=setup?'':'No current snapshot';
 $('sync').textContent='Try again';$('sync').removeAttribute('title');
 if(localMail){
  document.body.classList.remove('drawer');
  $('search').value='';view='inbox';tab='All';onlyUnread=false;
  deviceWelcome(setup);
  return;
 }
 if(!setup){
  $('rows').innerHTML='<p class="empty">Inbox unavailable. Check your connection and mail source.</p>';return;
 }
 if($('connectAccount'))return;
 document.body.classList.remove('drawer');
 $('search').value='';view='inbox';tab='All';onlyUnread=false;
 $('rows').innerHTML='<section class="welcome"><img width="72" height="72" src="/icon.svg" alt="">'+
  '<h2>Connect your mail</h2><p>Bring your accounts together in Dayfold. You can add more later in Settings.</p>'+
  '<button id="connectAccount" class="primary">Connect an account</button></section>';
 $('connectAccount').onclick=openConnectionsSettings;
}
// A local snapshot read never initiates a provider refresh. Coalesce native
// change notifications while the current read or a user action finishes.
function deviceUpdate(){
 deviceChanged=true;
 lastVersion='';
 if(!loading&&!busy&&!document.hidden)load(true);
}
if(localMail)document.addEventListener('dayfold-device-changed',()=>{
 refreshFailed=false;
 failedAccounts=[];
 deviceUpdate();
});
async function getMail(){
 if(deviceRefreshing)return;
 deviceRefreshing=true;
 if(data)updateStatus();
 const retry=$('retryMail');
 if(retry){retry.disabled=true;retry.textContent='Checking mail…'}
 try{
  const result=await api('refresh');
  failedAccounts=result.failedAccounts||[];
  refreshFailed=false;
  deviceUpdate();
 }catch{
  refreshFailed=true;
  // Even a failed read can revoke sending or leave an offline draft store.
  if(localMail)deviceUpdate();
  else if(data&&now()-data.at<86400)updateStatus();
  else clearInbox(false);
 }finally{
  deviceRefreshing=false;
  if(data)updateStatus();
  else if(retry?.isConnected){retry.disabled=false;retry.textContent='Try again'}
 }
}
async function load(force=false){
 if(loading||busy||document.hidden)return;
 deviceChanged=false;
 loading=true;
 try{
  if(!force&&lastVersion){
   seasons.paint(data?.display?.seasonal!==false);
   const head=localMail?await dayfoldDevice.request('status'):await fetch('/api/status',{cache:'no-store'});
   if(head.status===401&&data?.isolated){location.replace('/');return}
  if(head.status===428){clearInbox(true);return}
   if(!head.ok)throw Error();
   const info=await head.json();
   if(info.version===lastVersion){
    if(failed||all.some(r=>r.later&&due(r)&&r.later>now()-20))render();
    failed=false;updateStatus();return;
   }
  }
  const res=localMail?await dayfoldDevice.request('inbox'):await fetch('/api/inbox',{headers:{'X-Inbox':'1'},cache:'no-store'});
  if(res.status===401&&data?.isolated){location.replace('/');return}
  if(res.status===428){clearInbox(true);return}
  if(!res.ok)throw Error();
  const snapshot=await res.json();
  if(busy)return;
  if(localMail){
   // Legacy server snapshots may omit senders. On a device only explicit
   // account IDs enable sending, threading and attachment controls.
   const allowed=list=>Array.isArray(list)?list.filter(id=>snapshot.accounts.some(a=>a.id===id)):[];
   snapshot.senders=allowed(snapshot.senders);
   snapshot.richSenders=allowed(snapshot.richSenders).filter(id=>snapshot.senders.includes(id));
   snapshot.draftAccounts=allowed(snapshot.draftAccounts??snapshot.richSenders);
   if(Array.isArray(snapshot.failedAccounts)){
    failedAccounts=allowed(snapshot.failedAccounts);
    refreshFailed=false;
   }
   snapshot.failedAccounts=allowed(snapshot.failedAccounts??failedAccounts);
   for(const key of ['partialAccounts','reconnectAccounts'])
    snapshot[key]=allowed(snapshot[key]).filter(id=>snapshot.failedAccounts.includes(id));
  }
  const choices=new Map(snapshot.choices.map(c=>[c.id,c]));
  const old=selected,scroll=$('reader').scrollTop;
  data=snapshot;failed=false;lastVersion=data.version;
  const marks=new Map((snapshot.marks||[]).map(m=>[m.id,m]));
  all=data.items.map(r=>{
    const c=choices.get(r.id)||{};
    const choice={keep:c.keep??!!c.rev,done:!!c.done,star:!!c.star,later:c.later||0,rev:c.rev||0,autoArchive:c.autoArchive===true};
    return {...reading.merge({...r,...choice},marks.get(r.id)),
      autoFlag:c.star?c.autoFlag:'',
      search:[r.name,r.sender,r.subject,r.snippet,data.accounts.find(a=>a.id===r.account).address].join(' ').toLowerCase()}
  });
  document.querySelector('main').classList.remove('setup');
  document.dispatchEvent(new Event('dayfold-inbox'));
  for(const key of ['compose','unread','today','drafts','search','commands','sync'])$(key).disabled=false;
  render();
  if(globalThis.dayfoldAI)Promise.resolve().then(()=>dayfoldAI.onSync()).catch(()=>{});
  if(old===selected)$('reader').scrollTop=scroll;
 }catch{
  failed=true;lastVersion='';
  if(data&&now()-data.at<86400)updateStatus();
  else if(!$('connectAccount'))clearInbox();
 }finally{loading=false;if(deviceChanged)deviceUpdate()}
}
$('rows').onscroll=()=>{let l=$('rows');if(l.scrollTop+l.clientHeight>=l.scrollHeight-350&&limit<rows.length){limit+=80;drawList()}};
$('tabs').onclick=e=>{
 const button=e.target.closest('[data-tab]');if(!button)return;
 if(button.dataset.tab==='Unread')onlyUnread=false;
 else tab=tab===button.dataset.tab?'All':button.dataset.tab;
 render(true);
};
document.querySelector('.rail').addEventListener('click',e=>{
 const b=e.target.closest('[data-view]');if(b)reset(b.dataset.view);
});
$('unread').onclick=()=>{onlyUnread=!onlyUnread;render(true)};
$('menu').onclick=()=>{reading.intent('');document.body.classList.add('drawer');$('closeMenu').focus()};
$('closeMenu').onclick=$('shade').onclick=()=>{document.body.classList.remove('drawer');$('menu').focus()};
$('search').oninput=()=>render(true);
$('sync').onclick=()=>{if(localMail)getMail();else load(true);if(globalThis.dayfoldAI)refreshAssistance()};
$('back').onclick=()=>{reading.intent('');bodyReads.leave();document.body.classList.remove('reading');document.querySelector('.row.selected')?.focus({preventScroll:true})};
$('next').onclick=()=>step(1);$('prev').onclick=()=>step(-1);
$('star').onclick=pin;
$('archive').onclick=()=>done();
$('more').onclick=()=>{
 const r=current();if(!r)return;
 const d=modal('Message actions','<button id="later">'+(r.later&&!due(r)?'Return to Inbox':'Remind me later')+'<kbd>H</kbd></button>'+
   reading.buttons(r)+
   '<button id="done">'+refine.action(r)+'<kbd>E</kbd></button>'+
   (refine.isFiltered(r)?'<button id="restoreFiltered">Keep this message in Inbox</button>':'')+
   '<button id="editReply">'+(r.needsReply?'Mark answered':'Add to Needs a Reply')+'</button>'+
   (r.replyState&&r.replyState!=='auto'?'<button id="autoReplyState">Use automatic reply detection</button>':'')+
   '<button id="editCategory">Change category <kbd>L</kbd></button>'+
   '<div class="phone-nav"><button id="previousMessage">Previous</button><button id="nextMessage">Next</button></div>'+
   '<p class="action-description">'+esc(explain(r))+
    (r.done?'':' Archive removes a message from Dayfold’s Inbox. It stays in its filter and search.')+'</p>');
 for(const [button,control] of [['previousMessage','prev'],['nextMessage','next']]){
  $(button).disabled=$(control).disabled;
  $(button).onclick=()=>{d.close();$(control).click()};
 }
 reading.bind(r,d);
 if($('restoreFiltered'))$('restoreFiltered').onclick=()=>{d.close();change(r,{done:false,later:0,keep:true},'Kept in Inbox')};
 if($('autoReplyState'))$('autoReplyState').onclick=()=>{d.close();refine.replyState(r,'auto')};
 $('editReply').onclick=()=>{d.close();refine.editReply(r)};
 $('later').onclick=()=>{d.close();snooze(r)};
 $('done').onclick=()=>{d.close();done(r)};
 $('editCategory').onclick=()=>categorize(r);
};
document.addEventListener('keydown',e=>{
 if($('dialog').open||e.altKey||e.isComposing)return;
 if(e.key===','&&(e.metaKey||e.ctrlKey)){e.preventDefault();openSettings();return}
 if(!data||$('connectAccount'))return;
 const k=e.key.toLowerCase();
 if(k==='escape'){
  if(document.body.classList.contains('drawer'))return $('closeMenu').click();
  if(mobile()&&document.body.classList.contains('reading'))return $('back').click();
  $('search').value='';$('search').blur();onlyUnread=false;render(true);return;
 }
 if(k==='k'&&(e.metaKey||e.ctrlKey)){e.preventDefault();commands();return}
 if(e.metaKey||e.ctrlKey)return;
 if(k==='/'&&e.target!==$('search')){e.preventDefault();startSearch();return}
 if(e.target===$('search')){
  if((k==='enter'||k==='arrowdown')&&rows.length){e.preventDefault();$('search').blur();select(rows[0].id,true)}
  return;
 }
 if(e.target.closest('.rail button,.rail summary')&&['arrowup','arrowdown'].includes(k)){
  const buttons=[...document.querySelectorAll('.rail button,.rail summary')].filter(b=>b.offsetWidth);
  buttons[buttons.indexOf(e.target)+(k==='arrowdown'?1:-1)]?.focus();e.preventDefault();return;
 }
 if(document.body.classList.contains('drawer')){
  if(k==='tab'&&((e.shiftKey&&e.target===$('closeMenu'))||(!e.shiftKey&&e.target===$('commands')))){
   e.preventDefault();$(e.shiftKey?'commands':'closeMenu').focus();
  }
  return;
 }
 if(mobile()&&!document.body.classList.contains('reading')&&['e','f','h','r','l','u','delete','backspace'].includes(k))return;
 if(k==='delete'||k==='backspace'){
  if(e.target.closest('input,textarea,select,[contenteditable],.rail,#tabs'))return;
  e.preventDefault();
  if(!e.repeat&&!current()?.done)done();
  return;
 }
 const act={c:()=>compose(),r:()=>$(e.shiftKey?'replyAll':'reply').click(),j:()=>step(1),k:()=>step(-1),
   u:()=>reading.toggle(current()),h:snooze,f:e.shiftKey?()=>$('forward').click():pin,e:done,
   arrowdown:()=>step(1),arrowup:()=>step(-1),l:()=>$('category')?.click(),'?':help}[k];
 if(typeof act==='function'&&(!e.repeat||['arrowup','arrowdown','j','k'].includes(k))){e.preventDefault();act()}
});
let touch;
$('rows').addEventListener('touchstart',e=>{
 if(e.touches.length!==1){touch=null;return}
 const t=e.touches[0];touch={x:t.clientX,y:t.clientY,id:e.target.closest('[data-id]')?.dataset.id}
},{passive:true});
$('rows').addEventListener('touchcancel',()=>{touch=null},{passive:true});
$('rows').addEventListener('touchend',e=>{
 const start=touch;touch=null;
 if(!start?.id||start.x<30)return;
 const t=e.changedTouches[0],dx=t.clientX-start.x;
 if(Math.abs(dx)<95||Math.abs(t.clientY-start.y)>36)return;
 e.preventDefault();
 const row=rows.find(r=>r.id===start.id),allowed=mailbox.matches(row);
 mailbox.release();
 if(!allowed)return;
 selected=row.id;read();if(dx>0)pin();else $('more').click();
},{passive:false});
matchMedia('(max-width:740px)').addEventListener('change',()=>{if(data)read()});
window.addEventListener('blur',()=>reading.intent(''));
document.addEventListener('visibilitychange',()=>{
 if(document.hidden){reading.intent('');bodyReads.clear()}
 else{if(!message&&data)read();load(true);if(globalThis.dayfoldAI)refreshAssistance()}
});
setInterval(()=>load(),15000);

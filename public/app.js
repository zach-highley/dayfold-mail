'use strict';
const $=id=>document.getElementById(id);
const icons={
 edit:'M14 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-9 M9 12 19 2l3 3-10 10-4 1Z',
 settings:'M3 7h5m5 0h8M3 17h9m5 0h4M13 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M17 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
 reply:'M10 6 3 12l7 6v-4q8-1 11 5-1-11-11-10Z',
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
 priority:'M12 3 9 9l-6 3 6 3 3 6 3-6 6-3-6-3z',
 old:'M3 4h18v4H3zM5 8v12h14V8m-9 4h4',
 flag:'M5 21V4h13l-3 4 3 4H5'
};
const icon=k=>'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[k]+'"/></svg>';
document.querySelectorAll('[data-icon]').forEach(b=>b.insertAdjacentHTML('afterbegin',icon(b.dataset.icon)));
const esc=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const mobile=()=>matchMedia('(max-width:740px)').matches;
const now=()=>Math.floor(Date.now()/1000);
const fmt=(t,options)=>new Date(t*1000).toLocaleString(undefined,options);
const today=t=>new Date(t*1000).toDateString()===new Date().toDateString();
const when=t=>fmt(t,today(t)?{hour:'numeric',minute:'2-digit'}:{month:'short',day:'numeric'});
const full=t=>fmt(t,{dateStyle:'medium',timeStyle:'short'});
const focus=r=>due(r)||pinned(r)||(r.priority&&r.time>now()-7*86400);
const due=r=>r.later>0&&r.later<=now();
const pinned=r=>r.star||r.flagged;
const views={inbox:'All Inboxes',star:'Pinned',clock:'Later',check:'Done',old:'30 days +'};
const reasons={C:'Time-sensitive',S:'Account or service',P:'Partnership',B:'Billing',A:'Request',D:'Upcoming',attention:'Alert'};
let data,all=[],rows=[],selected='',view='inbox',tab='All',onlyUnread=false,busy=false,loading=false,limit=65,failed=false;
let undoTimer,lastVersion='';
function match(r,k){
 if(k==='clock')return r.later>now();
 if(k==='check')return r.done;
 if(k==='star')return pinned(r)&&!r.done;
 if(r.done||r.later>now())return false;
 if(k==='old')return r.old;
 if(k==='inbox')return true;
 return r.account===k;
}
function name(r){return r.name||r.sender.split('@')[0]||'Unknown sender'}
function avatar(r){
 const v=name(r),initials=v.split(/[ ._-]+/).slice(0,2).map(p=>[...p][0]||'').join('').toUpperCase();
 return '<span class="avatar c'+(v.charCodeAt(0)%7)+'">'+esc(initials)+'</span>'
}
function count(arr){return arr.length.toLocaleString()}
function navigation(){
 const nav=(key,title,mark)=>'<button title="'+esc(title)+'" class="'+(view===key?'active':'')+
  '" data-view="'+key+'">'+mark+'<span class="clip">'+esc(title)+'</span><span class="num">'+count(all.filter(r=>match(r,key)))+'</span></button>';
 $('views').innerHTML=Object.entries(views).map(([k,v])=>nav(k,v,icon(k))).join('');
 $('accounts').innerHTML=data.accounts.map((a,i)=>nav(a.id,a.address,'<span class="dot c'+i+'"></span>')).join('');
}
function updateStatus(){
 if(!data)return;
 const age=Math.floor((now()-data.at)/60);
 const stale=failed||age>=6||now()-data.indexTime>3600;
 $('warning').hidden=!stale;
 $('warning').textContent='Saved view · Snapshot '+full(data.at)+' · Source '+full(data.indexTime);
 $('sync').innerHTML=icon('refresh')+(age<1?'Synced just now':'Synced '+(age<60?age+'m':Math.floor(age/60)+'h')+' ago');
 $('sync').title='Last snapshot '+full(data.at)+'. Refresh view';
}
function render(reset=false){
 if(!data)return;
 navigation(); updateStatus();
 const query=$('search').value.toLowerCase().trim();
 const matches=compileQuery(query,{pinned,focus,due,inbox:r=>match(r,'inbox'),later:r=>match(r,'clock'),
  address:r=>data.accounts.find(a=>a.id===r.account).address});
 const base=all.filter(r=>(query?matches(r):match(r,view))&&(!onlyUnread||r.unread));
 const split=!query&&(view==='inbox'||view==='old'||!views[view]);
 const filters={'All':()=>true,'Focus':focus,'Other':r=>!focus(r)};
 if(view==='old'){delete filters.Focus;delete filters.Other;filters['Routine only']=r=>r.routine}
 const current=split&&filters[tab]?tab:'All';
 rows=base.filter(filters[current]);
 if(view==='clock'&&!query)rows.sort((a,b)=>a.later-b.later);
 else if(!query)rows.sort((a,b)=>+due(b)-+due(a)||b.time-a.time);
 $('tabs').innerHTML=split?Object.keys(filters).map(k=>'<button data-tab="'+k+'" class="'+(k===current?'active':'')+'">'+k+
  (k==='All'?'':' · '+count(base.filter(filters[k])))+'</button>').join(''):'';
 document.querySelector('h1').textContent=query?'Search':views[view]||data.accounts.find(a=>a.id===view)?.address||'Inbox';
 $('count').textContent=count(rows);
 $('unread').setAttribute('aria-pressed',onlyUnread);
 if(reset){limit=65;$('rows').scrollTop=0;selected=''}
 if(!rows.some(r=>r.id===selected)){
  selected=rows[0]?.id||'';document.body.classList.remove('reading');
 }
 drawList();read();
}
function drawList(){
 const list=$('rows'),top=list.scrollTop;
 let html='',last='';
 for(const r of rows.slice(0,limit)){
  const group=due(r)?'Returned':view==='clock'?'Scheduled':today(r.time)?'Today':fmt(r.time,{month:'long',year:'numeric'});
  if(group!==last){html+='<div class="group">'+esc(group)+'</div>';last=group}
  const n=data.accounts.findIndex(a=>a.id===r.account);
  html+='<button class="row'+(r.unread?' unread':'')+(selected===r.id?' selected':'')+'" data-id="'+r.id+'">'+avatar(r)+
   '<span class="summary"><span class="line"><span class="from">'+esc(name(r))+'</span>'+
   (pinned(r)?'<span class="pinned">'+icon('star')+'</span>':'')+
   (r.priority?'<span class="priority">'+icon('priority')+'</span>':'')+
   '<span class="time">'+esc(when(view==='clock'?r.later:r.time))+'</span></span>'+
   '<span class="subj">'+esc(r.subject||'(No subject)')+'</span><span class="snippet">'+esc(r.snippet||r.sender)+'</span>'+
   '<span class="source-line"><span class="dot c'+n+'"></span><span class="clip">'+esc(data.accounts[n].address)+'</span>'+
   (due(r)?' · Returned':r.priority?' · '+esc(reasons[r.reason]||'Alert'):'')+'</span></span></button>';
 }
 if(!rows.length)html='<div class="empty">'+icon('inbox')+(view==='old'&&tab==='Routine only'?'No messages qualify for cleanup.':'No messages in this view.')+'</div>';
 list.innerHTML=html;list.scrollTop=top;
}
function current(){return rows.find(r=>r.id===selected)}
function read(){
 if(!data)return;
 const r=current(),i=rows.indexOf(r);
 $('prev').disabled=i<1;$('next').disabled=i<0||i===rows.length-1;
 for(const k of ['star','later','done'])$(k).disabled=!r;
 if(!r){message=null;$('reader').innerHTML='<div class="empty">'+icon('inbox')+'Select a message to preview it here.</div>';return}
 $('star').setAttribute('aria-pressed',!!r.star);
 $('star').disabled=!!r.flagged;
 $('star').title=r.flagged?'Flagged in your mail provider':r.star?'Unpin (F)':'Pin (F)';
 $('later').innerHTML=icon('clock')+(r.later&&!due(r)?'Return':'Later');
 $('done').innerHTML=icon('check')+(r.done?'Restore':'Done');
 const n=data.accounts.findIndex(a=>a.id===r.account);
 const status=r.done?'Done':r.later?(due(r)?'Back in Inbox':'Later · '+full(r.later)):r.priority?(reasons[r.reason]||'Alert'):r.flagged?'Flagged in Mail':r.important?'Gmail Important':'';
 $('reader').innerHTML='<div class="body"><div class="eyebrow"><span class="dot c'+n+'"></span>'+esc(data.accounts[n].address)+
  (status?'<span class="label">'+esc(status)+'</span>':'')+'</div><h2>'+esc(r.subject||'(No subject)')+'</h2>'+
  '<div class="person">'+avatar(r)+'<div class="clip"><b>'+esc(name(r))+'</b><div class="meta clip">'+esc(r.sender)+'</div>'+
  '<div class="meta">'+esc(full(r.time))+'</div></div></div><p class="preview">'+esc(r.snippet||'Preview unavailable.')+'</p>'+
  '<div id="files"></div><div id="messageState" class="hint"></div>'+
  '<div class="actions"><button id="reply">'+icon('reply')+'Reply</button><button id="forward">'+icon('forward')+'Forward</button><button id="suggest" hidden>Suggest reply</button></div>'+
  '<div id="why"></div></div>';
 wireMessage(r);
 $('reader').scrollTop=0;
}
function notice(text,undo){
 clearTimeout(undoTimer);const t=$('toast');t.hidden=false;t.textContent=text;
 if(undo){let b=document.createElement('button');b.textContent='Undo';b.onclick=()=>{t.hidden=true;undo()};t.append(b)}
 undoTimer=setTimeout(()=>t.hidden=true,5200)
}
function select(id,reveal){
 selected=id;const i=rows.findIndex(r=>r.id===id);
 if(i>=limit){limit=i+50;drawList()}
 document.querySelector('.selected')?.classList.remove('selected');
 const b=document.querySelector('[data-id="'+id+'"]');b?.classList.add('selected');
 if(reveal)b?.scrollIntoView({block:'nearest'});
 document.body.classList.add('reading');read();
}
function step(n){const r=rows[rows.indexOf(current())+n];if(r)select(r.id,true)}
function reset(k){view=k;tab='All';$('search').value='';onlyUnread=false;document.body.className='';render(true)}
async function change(r,patch,msg,undo=true){
 if(!r||busy)return;
 if(loading){notice('Syncing. Try again in a moment.');return}
 const before={star:r.star,done:r.done,later:r.later};
 const update={...before,...patch};
 busy=true;
 try{
  const res=await fetch('/api/choice',{method:'POST',headers:{'Content-Type':'application/json','X-Inbox':'1'},
    body:JSON.stringify({id:r.id,rev:r.rev,...update})});
  if(!res.ok)throw Error(res.status);
  const i=rows.indexOf(r);Object.assign(r,update,{rev:r.rev+1});
  if(!match(r,view)&&!$('search').value){selected=rows[i+1]?.id||rows[i-1]?.id||'';document.body.classList.remove('reading')}
  render();const rev=r.rev;
  notice(msg,undo?()=>{const target=all.find(x=>x.id===r.id);if(target?.rev===rev)change(target,before,'Undone',false);else notice('Changed on another device')}:null)
 }catch(e){notice(e.message==='409'?'Changed elsewhere. Refreshing…':'Couldn’t save. Check sync.');lastVersion=''}
 finally{busy=false}
}
function modal(title,body){
 const d=$('dialog');if(d.open)d.close();d.onclick=null;d.oncancel=null;d.className='';d.innerHTML='<h2>'+title+'</h2>'+body+'<button id="dismiss">Close</button>';d.showModal();
 $('dismiss').onclick=()=>d.close();return d
}
function snooze(){
 const r=current();if(!r)return;
 if(r.later&&!due(r))return change(r,{later:0,done:false},'Returned to Inbox');
 const t=new Date(), next=new Date(t);next.setDate(t.getDate()+1);next.setHours(9,0,0,0);
 const mon=new Date(next);mon.setDate(mon.getDate()+(8-mon.getDay())%7);
 const times=[['In 3 hours',new Date(+t+10800000)],['Tomorrow',next],['Next Monday',mon],['In a week',new Date(+next+6*86400000)]];
 const d=modal('Return to Inbox',times.map(([l,v],i)=>'<button data-when="'+i+'">'+l+'<span class="meta">'+esc(full(+v/1000))+'</span></button>').join(''));
 d.onclick=e=>{const b=e.target.closest('[data-when]');if(b){d.close();change(r,{later:Math.floor(+times[b.dataset.when][1]/1000),done:false},'Moved to Later')}}
}
function pin(){const r=current();if(r&&!r.flagged)change(r,{star:!r.star},r.star?'Unpinned':'Pinned')}
function done(){const r=current();if(r)change(r,{done:!r.done,later:0},r.done?'Restored':'Done in this app')}
async function load(force=false){
 if(loading||busy||document.hidden)return;
 loading=true;
 try{
  if(!force&&lastVersion){
   const head=await fetch('/api/status',{cache:'no-store'});
   if(!head.ok)throw Error();
   const info=await head.json();
   if(info.version===lastVersion){
    if(failed||all.some(r=>r.later&&due(r)&&r.later>now()-20))render();
    failed=false;updateStatus();return;
   }
  }
  const res=await fetch('/api/inbox',{headers:{'X-Inbox':'1'},cache:'no-store'});
  if(!res.ok)throw Error();
  const snapshot=await res.json();
  if(busy)return;
  const choices=new Map(snapshot.choices.map(c=>[c.id,c]));
  const old=selected,scroll=$('reader').scrollTop;
  data=snapshot;failed=false;lastVersion=data.version;
  all=data.items.map(r=>{
    const c=choices.get(r.id)||{};
    return {...r,done:!!c.done,star:!!c.star,later:c.later||0,rev:c.rev||0,
      search:[r.name,r.sender,r.subject,r.snippet,data.accounts.find(a=>a.id===r.account).address].join(' ').toLowerCase()}
  });
  render();if(old===selected)$('reader').scrollTop=scroll;
 }catch{
  failed=true;lastVersion='';
  if(data&&now()-data.at<86400)updateStatus();
  else {message=null;data=null;all=[];rows=[];selected='';document.body.className='';
   for(const id of ['views','accounts','reader','tabs','count'])$(id).replaceChildren();
   $('rows').innerHTML='<p class="empty">Inbox unavailable. Check your connection and mail source.</p>';
   $('sync').textContent='Try again';$('warning').hidden=false;$('warning').textContent='No current snapshot'}
 }finally{loading=false}
}
$('rows').onscroll=()=>{let l=$('rows');if(l.scrollTop+l.clientHeight>=l.scrollHeight-350&&limit<rows.length){limit+=80;drawList()}};
$('rows').onclick=e=>{let b=e.target.closest('[data-id]');if(b)select(b.dataset.id)};
$('tabs').onclick=e=>{let b=e.target.closest('[data-tab]');if(b){tab=b.dataset.tab;render(true)}};
$('views').onclick=$('accounts').onclick=e=>{const b=e.target.closest('[data-view]');if(b)reset(b.dataset.view)};
$('unread').onclick=()=>{onlyUnread=!onlyUnread;render(true)};
$('menu').onclick=()=>document.body.classList.add('drawer');
$('closeMenu').onclick=$('shade').onclick=()=>document.body.classList.remove('drawer');
$('search').oninput=()=>render(true);
$('sync').onclick=()=>{document.body.classList.remove('drawer');load(true)};
$('back').onclick=()=>document.body.classList.remove('reading');
$('next').onclick=()=>step(1);$('prev').onclick=()=>step(-1);
$('later').onclick=snooze;$('star').onclick=pin;$('done').onclick=done;
$('help').onclick=()=>modal('Using Dayfold',
 '<p>Focus shows pins, returning mail, and possible requests and alerts from the last seven days. Check Other too. The dot means unread in your mail provider.</p>'+
 '<p>Pins, Later and Done sync across this app only. your mail provider flags also appear under Pinned. Change those flags in Mail. Nothing here marks mail read or archives it.</p>'+
 '<p><kbd>⌘ K</kbd> Commands &nbsp; <kbd>/</kbd> Search &nbsp; <kbd>J</kbd> <kbd>K</kbd> Navigate</p><p><kbd>F</kbd> Pin &nbsp; <kbd>H</kbd> Later &nbsp; <kbd>E</kbd> Done</p>'+
 '<p>Try <kbd>is:focus</kbd>, <kbd>from:maya</kbd>, <kbd>account:home</kbd>, <kbd>subject:"travel plans"</kbd>, <kbd>-is:done</kbd> or <kbd>after:2026-01-01</kbd>. Search covers headers and previews.</p>'+
 '<p>On touch screens swipe a row right for Later or left for Done. Use Undo to reverse it.</p>'+
 (data?'<p>Snapshot '+esc(full(data.at))+' · Source last changed '+esc(full(data.indexTime))+'</p>':''));
document.addEventListener('keydown',e=>{
 if($('dialog').open||e.altKey)return;
 const k=e.key.toLowerCase();
 if(k==='escape'){document.body.className='';$('search').value='';$('search').blur();render(true);return}
 if(k==='k'&&(e.metaKey||e.ctrlKey)){e.preventDefault();commands();return}
 if(k==='/'&&e.target!==$('search')){
  e.preventDefault();document.body.className='';$('search').focus();return
 }
 if(e.target===$('search')||e.metaKey||e.ctrlKey)return;
 if(mobile()&&!document.body.classList.contains('reading')&&'efhr'.includes(k))return;
 const act={c:()=>compose(),r:()=>$('reply')?.click(),j:()=>step(1),k:()=>step(-1),h:snooze,f:pin,e:done,'?':()=>$('help').click()}[k];
 if(act&&!e.repeat){e.preventDefault();act()}
});
let touch;
$('rows').addEventListener('touchstart',e=>{
 const t=e.touches[0];touch={x:t.clientX,y:t.clientY,id:e.target.closest('[data-id]')?.dataset.id}
},{passive:true});
$('rows').addEventListener('touchend',e=>{
 if(!touch?.id||touch.x<30)return;
 const t=e.changedTouches[0],dx=t.clientX-touch.x;
 if(Math.abs(dx)<95||Math.abs(t.clientY-touch.y)>36)return;
 if(!rows.some(r=>r.id===touch.id))return;
 e.preventDefault();selected=touch.id;read();if(dx>0)snooze();else done();touch=null
},{passive:false});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)load(true)});
setInterval(()=>load(),15000);

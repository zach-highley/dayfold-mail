'use strict';
// A Dayfold read flag never changes IMAP or Google. The first automatically
// selected desktop preview is not an open. Preserve explicit user decisions.
const reading=(()=>{
 let wanted='',timer;
 const title=r=>r.unread?'Mark as Read':'Mark as Unread';
 function merge(row,mark){
  const providerUnread=row.providerUnread??row.unread;
  const merged={...row,providerUnread,markRev:mark?.rev||0,markState:mark?.state||'provider',
   unread:mark?.state==='unread'?true:mark?.state==='read'?false:providerUnread};
  if(merged.autoArchive)merged.done=inboxPolicy.archived(merged);
  return merged;
 }
 function intent(id){
  clearTimeout(timer);
  wanted=id;
 }
 async function mark(row,state,automatic=false,undo=true){
  if(!row||!data?.display)return;
  if(busy||loading){if(!automatic)notice('Syncing. Try again in a moment.');return}
  const {id,markRev:rev,markState:before}=row;
  if(!automatic)busy=true;
  try{
   const result=await api('mark',{id,rev,state,...(automatic?{automatic:true}:{})});
   if(result.id!==id||result.state!==state||result.rev!==rev+1)throw Error();
   const target=all.find(item=>item.id===id);
   if(!target||target.markRev!==rev)return;
   Object.assign(target,merge(target,result));
   if(target.autoArchive||onlyUnread||$('search').value.trim())render();
   else{
    const currentButton=document.activeElement?.dataset?.view;
    navigation();drawList();
    if(currentButton)document.querySelector('[data-view="'+CSS.escape(currentButton)+'"]')?.focus({preventScroll:true});
    if(view==='inbox')$('count').textContent=count(rows.filter(r=>r.unread))+' unread';
   }
   if(!automatic){
    const msg={provider:'Using mailbox read status',read:'Marked as read',unread:'Marked as unread'};
    notice(undo?msg[state]:'Undone',undo?()=>{
     const target=all.find(r=>r.id===id);
     if(target?.markRev===result.rev)mark(target,before,false,false);
     else notice('Read status changed. Check the latest version.');
    }:null);
   }
  }catch(error){
   lastVersion='';
   if(!automatic)notice(error.message==='409'?(globalThis.dayfoldDevice?'Message changed. Refreshing…':'Changed on another device. Refreshing…'):'Couldn’t verify read status.');
  }finally{
   if(!automatic)busy=false;
   if(!lastVersion)load(true);
  }
 }
 function opened(row){
  if(!wanted||row.id!==wanted)return;
  wanted='';
  if(!data?.display?.markOpened||row.markRev||!row.unread)return;
  const openedMessage=message,deadline=performance.now()+1400;
  timer=setTimeout(function finish(){
   const remaining=deadline-performance.now();
   if(remaining>0){timer=setTimeout(finish,Math.ceil(remaining));return}
   const selected=current();
   if(openedMessage===message&&message?.ready&&!document.hidden&&document.hasFocus()&&!$('dialog').open&&selected?.id===row.id&&
      selected.unread&&selected.markRev===0&&data?.display?.markOpened&&!onlyUnread&&
      !unreadQuery($('search').value)&&
      !document.body.classList.contains('drawer')&&(!mobile()||document.body.classList.contains('reading'))){
     mark(selected,'read',true);
   }
  },1400);
 }
 function buttons(row){
  if(!data?.display)return '';
  return '<button id="markMessage">'+title(row)+'<kbd>U</kbd></button>'+
   (row.markState!=='provider'?'<button id="followProvider">Use mailbox read status</button>':'');
 }
 function toggle(row){
  if(!row)return;
  intent('');
  return mark(row,row.unread?'read':'unread');
 }
 function bind(row,d){
  if($('markMessage'))$('markMessage').onclick=()=>{d.close();toggle(row)};
  if($('followProvider'))$('followProvider').onclick=()=>{d.close();mark(row,'provider')};
 }
 return {merge,intent,opened,bind,buttons,toggle,title};
})();

// Only selected messages. Keep the parsed response, never a mounted document,
// external images, attachment downloads, or a previous view's picture consent.
const bodyReads=(()=>{
 const recent=new Map(),active=new Set();
 const capacity=8,budget=2*1024*1024,lifetime=120000;
 let waiting;
 function valid(entry){
  if(!data||entry.at!==data.at||Date.now()>=entry.until)return false;
  const row=all.find(r=>r.id===entry.id);
  return row&&readerIdentity(row)===entry.key;
 }
 function forget(id){
  clearTimeout(recent.get(id)?.expiry);
  recent.delete(id);
 }
 function keep(entry){
  if(!valid(entry)||document.hidden)return;
  if((entry.body.html?.length||0)+(entry.body.text?.length||0)>budget)return;
  const size=JSON.stringify(entry.body).length;
  if(size>budget)return;
  forget(entry.id);
  let total=size;
  for(const item of recent.values())total+=item.size;
  while(recent.size>=capacity||total>budget){
   const first=recent.values().next().value;
   total-=first.size;
   forget(first.id);
  }
  const expiry=setTimeout(()=>forget(entry.id),entry.until-Date.now());
  recent.set(entry.id,{...entry,size,expiry});
 }
 function leave(){
  if(!message)return;
  message.cancel?.();
  if(message.entry)keep(message.entry);
  message=null;
 }
 function clear(){
  for(const id of recent.keys())forget(id);
  for(const task of active)task.stale=true;
  if(message)message.entry=null;
  if(message?.cancel)leave();
 }
 document.addEventListener('dayfold-inbox',()=>{
  for(const [id,entry] of recent)if(!valid(entry))forget(id);
  for(const task of active)if(!valid(task))task.stale=true;
  if(message?.entry&&!valid(message.entry))message.entry=null;
 });
 window.addEventListener('pagehide',clear);

 // Two body reads leave room for parts and attachments. With both slots
 // occupied only the latest selection waits. Never queue a traversed list.
 function request(job){
  const same=Array.from(active).find(t=>!t.stale&&t.key===job.key&&t.at===data.at);
  if(same)return same;
  if(active.size>=2)return;
  const task={id:job.id,key:job.key,at:data.at,until:Date.now()+lifetime};
  active.add(task);
  // A missing native reply or stalled response must not hold both slots
  // forever. Failure offers a user-controlled retry, never a second open.
  let timer;
  const deadline=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),localMail?110000:80000)});
  task.promise=Promise.race([api('message',{id:job.id}),deadline]).catch(()=>null).finally(()=>{
   clearTimeout(timer);
   active.delete(task);
   const resume=waiting;
   waiting=null;
   resume?.();
  });
  return task;
 }
 function open(r,mount,immediate,show){
  // Take the selected body before storing the previous one. A full history
  // must not evict the very message we're returning to.
  const saved=recent.get(r.id);
  forget(r.id);
  leave();
  const job=message={id:r.id,key:readerIdentity(r),mount};
  const area=document.querySelector('.preview'),state=$('messageState');
  const currentView=()=>message===job&&mount.isConnected&&!document.hidden&&
   (!mobile()||document.body.classList.contains('reading'));
  let defer,hint,slow;
  function cancel(){
   clearTimeout(defer);clearTimeout(hint);clearTimeout(slow);
   if(waiting===start)waiting=null;
   area.removeAttribute('aria-busy');
   state.classList.remove('retrieving');
   job.cancel=job.start=null;
  }
  function finish(body,source){
   if(!currentView())return;
   cancel();
   try{show(body)}catch{show();return}
   if(job.ready&&!source.stale&&source.at===data.at){
    job.entry={id:r.id,key:job.key,at:source.at,until:source.until,body};
   }
  }
  function start(){
   if(!currentView())return;
   clearTimeout(defer);job.start=null;
   if(saved&&saved.key===job.key&&valid(saved))return finish(saved.body,saved);
   const task=request(job);
   if(!task){waiting=start;return}
   task.promise.then(body=>finish(body,task));
  }
  job.cancel=cancel;
  area.setAttribute('aria-busy','true');
  hint=setTimeout(()=>{
   if(!currentView())return;
   state.classList.add('retrieving');
   state.innerHTML='<span>Preview<span class="sr-only"> · Getting the full message</span></span>';
  },550);
  slow=setTimeout(()=>{
   if(!currentView())return;
   state.classList.remove('retrieving');
   state.textContent='Showing the preview while the full message arrives.';
  },8000);
  // Wait only on incidental desktop selection (search, filtering, refresh).
  // Selecting that same row deliberately promotes the pending read immediately.
  if(immediate||saved)start();
  else{job.start=start;defer=setTimeout(start,170)}
 }
 return {open,leave,clear};
})();

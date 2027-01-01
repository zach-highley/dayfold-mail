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

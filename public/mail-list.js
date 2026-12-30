'use strict';
// A press belongs to the message under the pointer. The model (including
// permissions) still refreshes. Buffer only the visual list until the click,
// including the compatibility click WebKit can send after touchend.
function mailList(list,lookup,activate,redraw){
 let press=null,pending=false,timer;
 const button=target=>target?.closest?.('.row[data-id]');
 function reset(){
  clearTimeout(timer);
  press=null;pending=false;
 }
 function release(){
  const dirty=pending;
  reset();
  if(dirty)redraw();
 }
 function expire(ms){
  clearTimeout(timer);
  timer=setTimeout(release,ms);
 }
 function begin(e){
  const node=button(e.target);
  if(!node||!list.contains(node)||e.isPrimary===false||e.button>0)return;
  if(press?.node===node)return;
  const row=lookup(node.dataset.id);
  if(!row)return;
  press={node,id:row.id,account:row.account,header:row.header,sender:row.sender,time:row.time};
  // A lost pointerup must not leave a long-lived frozen list.
  expire(30000);
 }
 function matches(row){
  return row&&(!press||(row.id===press.id&&row.account===press.account&&row.header===press.header&&
   row.sender===press.sender&&row.time===press.time));
 }
 function end(){
  if(press)expire(650);
 }
 for(const event of ['pointerdown','touchstart'])window.addEventListener(event,begin,{capture:true,passive:true});
 for(const event of ['pointerup','touchend'])window.addEventListener(event,end,{capture:true,passive:true});
 for(const event of ['pointercancel','touchcancel','contextmenu','dragstart','blur','pagehide'])
  window.addEventListener(event,release);
 list.addEventListener('keydown',e=>{if(e.key===' '&&!e.repeat)begin(e)});
 list.addEventListener('keyup',e=>{if(e.key===' ')end()});
 list.onclick=e=>{
  const node=button(e.target),row=node&&lookup(node.dataset.id);
  const allowed=matches(row)&&(!press||node===press.node);
  release();
  if(allowed)activate(row.id);
 };
 function paused(){
  if(!press)return false;
  pending=true;
  return true;
 }

 // Retain focus and a visible scroll anchor across insertions. If the user
 // was at the top, let new mail appear there. Append pages without remounting
 // existing rows or invalidating their accessibility objects.
 function paint(html){
  const top=list.scrollTop,focused=list.contains(document.activeElement);
  const focusId=focused&&button(document.activeElement)?.dataset.id;
  const before=list.getBoundingClientRect().top;
  const anchor=top>0&&Array.from(list.children).find(el=>
   el.dataset.id&&el.getBoundingClientRect().bottom>before);
  const offset=anchor&&anchor.getBoundingClientRect().top-before;
  const next=document.createElement('template');
  next.innerHTML=html;
  const old=list.children,desired=next.content.children;
  let start=0;
  while(start<old.length&&start<desired.length&&old[start].isEqualNode(desired[start]))start++;
  if(start===old.length&&start===desired.length)return;
  // Retain the unchanged tail too. Most updates only alter a flag or insert
  // a handful of rows. Keep the changed range in a single DOM insertion.
  let end=old.length,limit=desired.length;
  while(end>start&&limit>start&&old[end-1].isEqualNode(desired[limit-1])){end--;limit--}
  const marker=old[end]||null,part=document.createDocumentFragment();
  for(let i=start;i<limit;i++)part.append(desired[start]);
  for(let i=start;i<end;i++)old[start].remove();
  list.insertBefore(part,marker);
  const byId=id=>list.querySelector('.row[data-id="'+CSS.escape(id)+'"]');
  const current=anchor&&byId(anchor.dataset.id);
  if(current)list.scrollTop+=current.getBoundingClientRect().top-before-offset;
  else list.scrollTop=top;
  if(focused){
   const target=(focusId&&byId(focusId))||list.querySelector('.row.selected');
   if(target!==document.activeElement)target?.focus({preventScroll:true});
  }
 }
 return {paused,paint,matches,release,reset};
}

// A refresh can advance the reader while the same toolbar buttons stay
// mounted. Never apply a press to the new selection or reverse a newer flag.
function guardReaderTools(toolbar,current,notice){
 let held,timer;
 const target=e=>e.target.closest?.('button');
 function state(){
  const r=current();
  return r&&[r.id,r.account,r.header,r.sender,r.time,r.rev,r.flagged];
 }
 function clear(){
  clearTimeout(timer);held=null;
 }
 function begin(e){
  const key=target(e);
  if(e.button>0||e.isPrimary===false||!key||key.id==='back')return;
  if(held?.key===key&&e.type==='touchstart')return;
  clear();
  held={key,row:state()};
 }
 function end(){
  if(!held)return;
  clearTimeout(timer);
  timer=setTimeout(clear,650);
 }
 for(const type of ['pointerdown','touchstart'])toolbar.addEventListener(type,begin,{capture:true,passive:true});
 for(const type of ['pointerup','touchend'])window.addEventListener(type,end,{capture:true,passive:true});
 for(const type of ['pointercancel','touchcancel','blur','pagehide'])window.addEventListener(type,clear);
 toolbar.addEventListener('keydown',e=>{if(e.key===' '&&!e.repeat)begin(e)});
 toolbar.addEventListener('keyup',e=>{if(e.key===' ')end()});
 toolbar.addEventListener('click',e=>{
  const pressed=held;
  clear();
  if(!pressed)return;
  const next=state();
  if(target(e)===pressed.key&&pressed.row&&next&&next.every((value,i)=>value===pressed.row[i]))return;
  e.stopImmediatePropagation();e.preventDefault();
  notice('Message changed. Check the current selection.');
 },true);
}

'use strict';
// One composer, one in-memory index. An Inbox name is a sender-supplied label.
// Only the address is insertable, and only after a deliberate selection.
const recipientPicker=(()=>{
 const fold=s=>s.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();
 const nameOf=value=>typeof value==='string'?Array.from(value.replace(
   /[\x00-\x1f\x7f-\x9f\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu,' ')
   .replace(/\s+/gu,' ').trim()).slice(0,96).join(''):'';
 function index(snapshot,valid){
  const accounts=new Set(),seen=new Map();
  if(!snapshot||snapshot.isolated||!Array.isArray(snapshot.accounts)||!Array.isArray(snapshot.items))return [];
  function add(address,name,when,own){
   if(!valid(address))return;
   const key=address.toLowerCase(),previous=seen.get(key);
   if(previous&&(previous.own||previous.when>=when))return;
   const label=own?'Your account':nameOf(name);
   seen.set(key,{address,key,when,own,label,match:own?'':fold(label)});
  }
  for(const a of snapshot.accounts){
   if(!a?.id||a.disabled===true||a.enabled===false||!valid(a.address))continue;
   accounts.add(a.id);
   add(a.address,'',0,true);
  }
  for(const row of snapshot.items){
   if(accounts.has(row?.account))add(row.sender,row.name,Number.isFinite(row.time)?row.time:0,false);
  }
  return [...seen.values()];
 }
 // Operate on a single unfinished token. Preserve every separator, surrounding
 // space and address, even when editing in the middle of a recipient list.
 function token(input,valid){
  if(input.disabled||input.readOnly||input.selectionStart!==input.selectionEnd)return;
  const value=input.value,at=input.selectionStart;
  const left=value.slice(0,at),right=value.slice(at).match(/^[^,;]*/)[0];
  const start=Math.max(left.lastIndexOf(','),left.lastIndexOf(';'))+1;
  const part=value.slice(start,at+right.length),query=part.trim();
  if(!query||query.length>254||valid(query))return;
  const from=start+part.indexOf(query);
  return {value,query:fold(query),from,to:from+query.length};
 }
 function mount(fields,snapshot,valid,signal){
  const inputs=[fields.to,fields.cc,fields.bcc];
  const make=(tag,name,text)=>{
   const node=document.createElement(tag);
   if(name)node.className=name;
   if(text)node.textContent=text;
   return node;
  };
  const menu=make('div','recipient-menu'),list=make('div'),status=make('div','sr-only');
  const heading=make('div','recipient-caption','Inbox & accounts');
  heading.append(make('span','','Check the address'));
  heading.setAttribute('aria-hidden','true');
  list.id='recipientOptions';list.setAttribute('role','listbox');
  list.setAttribute('aria-label','Inbox and account addresses');
  menu.hidden=true;menu.append(heading,list);
  status.setAttribute('role','status');
  fields.to.parentElement.append(menu,status);
  const scroll=fields.to.closest('.compose-scroll');
  let active,part,selected=-1,results=[],source,entries,composing=false;
  const on=(node,event,fn)=>node.addEventListener(event,fn,{signal});
  function dismiss(){
   if(!active)return false;
   active.setAttribute('aria-expanded','false');
   active.removeAttribute('aria-activedescendant');
   menu.hidden=true;status.textContent='';list.replaceChildren();
   active=part=undefined;results=[];selected=-1;
   return true;
  }
  function options(t,refresh=false){
   const current=snapshot();
   if(refresh||source!==current||!entries){
    source=current;entries=index(current,valid);
   }
   const used=inputs.flatMap(field=>field.value.split(/[,;]/).map(a=>a.trim().toLowerCase()).filter(Boolean));
   if(used.length>50||!t.query)return [];
   const exclude=new Set(used),matches=[];
   for(const entry of entries){
    if(exclude.has(entry.key))continue;
    const rank=entry.key.startsWith(t.query)?0:entry.match.startsWith(t.query)?1:
     entry.match.includes(' '+t.query)?2:entry.key.includes(t.query)?3:entry.match.includes(t.query)?4:-1;
    if(rank>=0)matches.push({entry,rank});
   }
   return matches.sort((a,b)=>a.rank-b.rank||b.entry.when-a.entry.when).slice(0,5).map(m=>m.entry);
  }
  function choose(i){
   const input=active,entry=results[i];
   if(!input||!entry)return;
   const current=token(input,valid);
   if(signal.aborted||!input.isConnected||input!==document.activeElement||
      current?.value!==part.value||current.from!==part.from||
      !options(current,true).some(item=>item.address===entry.address&&item.label===entry.label)){
    dismiss();return;
   }
   dismiss();
   input.setRangeText(entry.address,current.from,current.to,'end');
   input.dispatchEvent(new Event('input',{bubbles:true}));
  }
  function fit(){
   if(!active)return;
   const bounds=scroll.getBoundingClientRect(),box=menu.getBoundingClientRect();
   const viewport=window.visualViewport;
   const bottom=Math.min(bounds.bottom,viewport?viewport.offsetTop+viewport.height:innerHeight);
   const room=Math.max(100,bottom-bounds.top-active.offsetHeight-16);
   list.style.maxHeight=Math.min(302,room-heading.offsetHeight)+'px';
   const delta=menu.getBoundingClientRect().bottom-bottom+6;
   if(delta>0)scroll.scrollTop+=Math.min(delta,Math.max(0,box.top-active.offsetHeight-bounds.top-12));
  }
  function show(input){
   dismiss();
   if(composing||input!==document.activeElement||!input.isConnected)return;
   const t=token(input,valid);
   if(!t)return;
   const matches=options(t);
   if(!matches.length)return;
   active=input;part=t;results=matches;
   for(const [i,item] of matches.entries()){
    const option=make('div','recipient-option');
    option.id='recipient-option-'+i;option.setAttribute('role','option');option.setAttribute('aria-selected','false');
    const address=make('bdi','recipient-address',item.address);
    address.dir='ltr';option.append(address);
    if(item.label&&item.label.toLowerCase()!==item.key)option.append(make('bdi','recipient-name',item.label));
    list.append(option);
   }
   input.parentElement.append(menu);
   menu.hidden=false;list.scrollTop=0;input.setAttribute('aria-expanded','true');
   status.textContent=results.length+' address suggestion'+(results.length===1?'':'s')+'. Use arrow keys and Enter to select.';
   fit();
  }
  function keydown(e){
   if(composing||e.isComposing||e.metaKey||e.ctrlKey||e.altKey||e.shiftKey)return;
   if(e.key==='ArrowDown'||e.key==='ArrowUp'){
    if(!active)show(e.target);
    if(!active)return;
    e.preventDefault();
    const move=e.key==='ArrowDown'?1:-1;
    if(selected>=0)list.children[selected].setAttribute('aria-selected','false');
    selected=selected===-1&&move<0?results.length-1:(selected+move+results.length)%results.length;
    const current=list.children[selected];
    current.setAttribute('aria-selected','true');
    active.setAttribute('aria-activedescendant',current.id);
    current.scrollIntoView({block:'nearest'});
   }else if(active&&e.key==='Escape'){
    e.preventDefault();e.stopPropagation();dismiss();
   }else if(active&&e.key==='Enter'&&selected>=0){
    e.preventDefault();if(!e.repeat)choose(selected);
   }else if(active&&['Tab','Home','End','ArrowRight','ArrowLeft'].includes(e.key))dismiss();
  }
  for(const input of inputs){
   input.setAttribute('role','combobox');
   input.setAttribute('aria-controls',list.id);
   input.setAttribute('aria-autocomplete','list');
   input.setAttribute('aria-expanded','false');
   on(input,'input',e=>{if(!e.isComposing)show(input)});
   on(input,'compositionstart',()=>{composing=true;dismiss()});
   on(input,'compositionend',()=>{composing=false;show(input)});
   on(input,'keydown',keydown);
   on(input,'blur',()=>{composing=false;dismiss()});
   on(input,'pointerdown',dismiss);
  }
  on(menu,'mousedown',e=>e.preventDefault());
  on(list,'click',e=>{
   const option=e.target.closest('[role=option]');
   // Success removes the entire list. Touch browsers can report a second
   // click even for a fresh set of choices at the same screen coordinates.
   if(option)choose(Array.from(list.children).indexOf(option));
  });
  if(window.visualViewport)on(window.visualViewport,'resize',fit);
  on(document,'visibilitychange',dismiss);
  signal.addEventListener('abort',dismiss,{once:true});
  return {dismiss};
 }
 return {mount};
})();

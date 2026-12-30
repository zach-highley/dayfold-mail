'use strict';
// Views look up the same shared message. No copies, folders or provider changes.
const refine = (() => {
 const options = {
  finance:{bills:'Bills',purchases:'Purchases',receipts:'Receipts',refunds:'Refunds',statements:'Statements',other:'Other'},
  updates:{developer:'Developer',newsletters:'Newsletters',service:'Account & service',offers:'Offers',other:'Other'}
 };
 function settings(){
  function control(key,label){
   if(key==='other')return '<small>Always in Inbox</small>';
   const nested=key.includes('.');
   return '<select data-delivery="'+key+'" aria-label="'+esc(label)+' delivery">'+
    (nested?'<option value="default">Default</option>':'')+
    '<option value="keep">Keep in Inbox</option><option value="filter">Filter only</option></select>';
  }
  function extras(key){
   if(!Object.hasOwn(options,key))return '';
   const sub=inboxPolicy.subfilters.filter(s=>s.startsWith(key+'.'));
   return '<details class="delivery-children"><summary>Choose subfilters</summary>'+
    sub.map(child=>{
     const name=options[key][child.split('.')[1]];
     return '<div class="delivery-row"><span>'+esc(name)+'</span>'+control(child,name)+'</div>';
    }).join('')+caption(key==='finance'?'Bills stay in Inbox.':'Account and service alerts stay in Inbox.')+'</details>';
  }
  const rules=Object.entries(categories).map(([key,label])=>
   '<div class="delivery-unit"><div class="delivery-row"><button class="pref-row category-item" data-category="'+key+'" title="View '+esc(label)+'">'+
   icon(key)+'<span>'+esc(label)+'</span><small>'+count(all.filter(r=>match(r,'cat-'+key)))+'</small></button>'+
   control(key,label)+'</div>'+extras(key)+'</div>').join('');
  return caption('Choose which mail also appears in Inbox. Your choices apply across devices.')+
   '<div class="delivery-area">'+group(rules)+'</div>';
 }
 function trip(row) {
  const place=row.trip?.place, year=row.trip?.year;
  return [place,Number.isInteger(year)?year:''].filter(Boolean).join(' · ')||'Other travel';
 }
 function display(row) {
  const key=categoryFor(row);
  if(key==='travel')return trip(row);
  return options[key]?.[row.subfilter]||categories[key];
 }
 const isFiltered=row=>inboxPolicy.filterOnly(row,data?.delivery);
 const keep=row=>inboxPolicy.keepInInbox(row,data?.delivery,now());
 const isArchive=row=>!!row?.done;
 const action=row=>isArchive(row)?'Move to Inbox':'Archive';
 function tabs(base,key){
  let names,select;
  if (key==='travel'){
   const saved=new Set(base.map(trip));
   const places=[...saved].sort((a,b)=>a==='Other travel'?1:b==='Other travel'?-1:a.localeCompare(b));
   names=Object.fromEntries(places.map(value=>[value,value]));
   select=trip;
  }else if(Object.hasOwn(options,key)){
   names=options[key];
   select=row=>Object.hasOwn(names,row.subfilter)?row.subfilter:'other';
  }else return {rows:base,html:''};
  const counts=new Map();
  for(const row of base)counts.set(select(row),(counts.get(select(row))||0)+1);
  if(!counts.has(tab))tab='All';
  const buttons=[['All','All'],...Object.entries(names).filter(([k])=>counts.has(k))];
  const html=buttons.map(([k,label])=>{
   const n=k==='All'?base.length:counts.get(k);
   return '<button data-tab="'+esc(k)+'" aria-pressed="'+(tab===k)+'" title="'+esc(label)+', '+n+' messages">'+
    esc(label)+'<span aria-hidden="true">'+n.toLocaleString()+'</span></button>';
  }).join('');
  return {rows:tab==='All'?base:base.filter(row=>select(row)===tab),html};
 }

 function status(row){
  if(row.done)return 'Archived';
  if(row.later)return due(row)?'Returned':'Reminder · '+full(row.later);
  if(isFiltered(row))return 'Filter only';
  return '';
 }
 function label(row){
  const which=display(row);
  const prefix=row.done?'Archived':row.later?(due(row)?'Returned':'Reminder'):row.needsReply?'Needs a reply':'';
  return [prefix,which].filter(Boolean).join(' · ');
 }
 async function replyState(row,state,undo=true){
  if(!row||busy||loading)return notice('Syncing. Try again in a moment.');
  const before=row.replyState||'auto';
  busy=true;
  try{
   await api('replyState',{id:row.id,rev:row.replyRev||0,state});
   const rev=(row.replyRev||0)+1;
   notice(state==='open'?'Added to Needs a Reply':state==='cleared'?'Removed from Needs a Reply':'Automatic reply detection restored',undo?()=>{
    const target=all.find(r=>r.id===row.id);
    if(target?.replyRev===rev)replyState(target,before,false);
    else notice('Message changed. Check the latest version.');
   }:null);
  }catch(e){notice(e.message==='409'?'Changed on another device. Refreshing…':'Couldn’t update the reply list.')}
  finally{busy=false;lastVersion='';await load(true)}
 }
 function editReply(row){return replyState(row,row.needsReply?'cleared':'open')}
 return {options,settings,tabs,keep,isFiltered,action,status,label,editReply,replyState};
})();

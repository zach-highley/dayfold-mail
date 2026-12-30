'use strict';
// File bytes live only in the current editor. Subsequent revisions use opaque
// handles, while a conflict copy explicitly reacquires older files if possible.
const composeFiles=(()=>{
 const maxBytes=8*1024*1024;
 const glyph=path=>'<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="'+path+'"/></svg>';
 const clip=glyph('M9 12.5l6.6-6.6a2.3 2.3 0 0 1 3.3 3.3l-9.5 9.5a4 4 0 0 1-5.7-5.6l9.6-9.6a5.5 5.5 0 1 1 7.8 7.8L11 21.4');
 const download=glyph('M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5');
 const fileSize=size=>size<1024?size+' B':size<1048576?Math.ceil(size/1024)+' KiB':(size/1048576).toFixed(1)+' MiB';
 const total=items=>items.reduce((sum,f)=>sum+f.size,0);
 const validName=name=>typeof name==='string'&&[...name].length<=180&&name.length&&
  !/^[\s.]|[\s.]$|[\\/:\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\ud800-\udfff]/u.test(name);
 const mime=type=>/^[a-zA-Z0-9.+_-]{1,64}\/[a-zA-Z0-9.+_-]{1,64}$/.test(type)&&
  !/^(multipart|message)\//i.test(type)?type.toLowerCase():'application/octet-stream';
 function invalid(items){
  if(items.length>5)return 'Attach up to 5 files.';
  if(items.some(f=>!validName(f.name)))return 'Choose a different filename. Use up to 180 characters with no path, controls or outer dots or spaces.';
  if(new Set(items.map(f=>f.name.toLowerCase())).size!==items.length)return 'Choose files with different names.';
  if(items.some(f=>!Number.isSafeInteger(f.size)||f.size<0)||total(items)>maxBytes)return 'Choose files totaling 8 MiB or less.';
  return '';
 }
 function metadata(items){
  return Array.isArray(items)&&items.every(f=>f&&typeof f==='object')&&!invalid(items)&&new Set(items.map(f=>f.id)).size===items.length&&
   items.every(f=>typeof f.id==='string'&&f.id&&/^[a-f0-9]{64}$/.test(f.digest)&&
    typeof f.type==='string'&&mime(f.type)===f.type&&!Object.hasOwn(f,'base64'));
 }
 const same=(a,b)=>a.name===b.name&&a.size===b.size&&a.type===b.type&&a.digest===b.digest&&(!a.id||a.id===b.id);
 function matches(local,received){
  return metadata(received)&&local.length===received.length&&local.every((f,i)=>same(f,received[i]));
 }
 async function digest(bytes,base64){
  if(globalThis.dayfoldDevice&&!crypto.subtle?.digest){
   const {hex}=await api('digest',{base64});
   if(typeof hex!=='string'||!/^[a-f0-9]{64}$/.test(hex))throw Error();
   return hex;
  }
  const sum=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(sum),x=>x.toString(16).padStart(2,'0')).join('');
 }
 async function read(file){
  const bytes=new Uint8Array(await file.arrayBuffer()),chunks=[];
  for(let n=0;n<bytes.length;n+=32768)chunks.push(String.fromCharCode(...bytes.subarray(n,n+32768)));
  const base64=btoa(chunks.join(''));
  return {name:file.name,size:bytes.length,type:mime(file.type),digest:await digest(bytes,base64),base64};
 }
 async function bytesOf(file,{id,rev}){
  if(typeof file.base64==='string')return file.base64;
  const result=await api('draftFile',{id,rev,file:file.id});
  if(result.name!==file.name||typeof result.base64!=='string'||result.base64.length!==Math.ceil(file.size/3)*4)throw Error();
  const bytes=Uint8Array.from(atob(result.base64),c=>c.charCodeAt(0));
  if(bytes.length!==file.size||await digest(bytes,result.base64)!==file.digest)throw Error();
  return result.base64;
 }
 async function saveAs(file,draft,status){
  try{
   const raw=await bytesOf(file,draft);
   if(!status.isConnected||!status.closest('dialog[open]'))return;
   if(globalThis.dayfoldDevice)return await dayfoldDevice.exportFile(file.name,raw);
   const blob=new Blob([Uint8Array.from(atob(raw),c=>c.charCodeAt(0))],{type:'application/octet-stream'});
   const a=document.createElement('a');
   a.href=URL.createObjectURL(blob);a.download=file.name;a.click();
   setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }catch{status.textContent='File unavailable. Check sync and reopen the latest draft.'}
 }
 function selection(items){
  const pick=items.slice();
  return {
   key:pick.map(({name,type,size,digest})=>({name,type,size,digest})),
   payload:pick.map(({id,name,type,base64})=>id?{id}:{name,type,base64}),
   acknowledge(received){
    if(!matches(pick,received))throw Error('Invalid file receipt');
    pick.forEach((item,i)=>item.id=received[i].id);
   }
  };
 }
 function markup(items,editable){
  if(!items.length)return '';
  return '<div class="file-heading">'+items.length+(items.length===1?' attachment':' attachments')+' · '+fileSize(total(items))+'</div>'+
   items.map((f,i)=>'<div class="draft-file">'+
    '<button data-download="'+i+'" title="Download file" aria-label="Download '+esc(f.name)+'">'+download+
    '<span><bdi>'+esc(f.name)+'</bdi><small>'+fileSize(f.size)+(editable?'':' · '+esc(f.type))+'</small></span></button>'+
    (editable?'<button data-remove="'+i+'" aria-label="Remove '+esc(f.name)+'">'+icon('close')+'</button>':'')+'</div>').join('');
 }
 function review(items,draft){
  const host=$('attachedFiles'),status=$('fileStatus');
  host.innerHTML=markup(items,false);
  host.onclick=e=>{
   const b=e.target.closest('[data-download]');
   if(b)saveAs(items[b.dataset.download],draft,status);
  };
 }
 function mount(initial,current,changed,update,local){
  let items=initial.map(({id,name,type,size,digest})=>({id,name,type,size,digest}));
  // Retain verified local bytes while switching between edit and review.
  if(local&&matches(local,items))items.forEach((item,i)=>item.base64=local[i].base64);
  const host=$('attachedFiles'),status=$('fileStatus'),input=$('filePicker'),button=$('attach');
  let locked=false,reading=false,removal=null,available=false;
  function paint(){
   host.innerHTML=markup(items,true);
   if(removal){
    host.innerHTML+='<div class="remove-choice" role="group" aria-label="Confirm removal"><span>Remove <bdi>'+esc(removal.name)+
      '</bdi> from this draft?</span><button data-keep>Keep</button><button class="negative" data-confirm-remove>Remove</button></div>';
    host.querySelector('[data-keep]').focus();
   }
   update();
  }
  button.onclick=()=>{if(available&&!locked&&!reading)input.click()};
  input.onchange=async()=>{
   const picked=Array.from(input.files);
   input.value='';
   if(!picked.length||!available||locked||reading)return;
   const error=invalid([...items,...picked]);
   if(error){status.textContent=error;status.scrollIntoView({block:'nearest'});return}
   reading=true;status.textContent='Reading files…';update();
   try{
    const added=await Promise.all(picked.map(read));
    if(invalid([...items,...added]))throw Error();
    items.push(...added);status.textContent='';changed();
   }catch{status.textContent='Couldn’t read those files. Choose them again.'}
   finally{reading=false;paint()}
  };
  host.onclick=e=>{
   const b=e.target.closest('button');
   if(!b||locked||reading)return;
   status.textContent='';
   if(b.hasAttribute('data-download'))return saveAs(items[b.dataset.download],current(),status);
   if(b.hasAttribute('data-remove'))removal=items[b.dataset.remove];
   else{
    if(b.hasAttribute('data-confirm-remove')&&removal){
     items=items.filter(f=>f!==removal);changed();
    }
    removal=null;
   }
   paint();
  };
  host.innerHTML=markup(items,true);
  return {
   get busy(){return reading||!!removal},
   get count(){return items.length},
   get items(){return items},
   snapshot:()=>selection(items),
   cancel(){if(removal){removal=null;paint();return true}return false},
   lock(value,allowed){
    available=allowed;locked=value;input.disabled=!allowed||value||reading||!!removal;
    button.hidden=!available;button.disabled=input.disabled||items.length>=5;
    for(const b of host.querySelectorAll('button'))b.disabled=value||reading||!!removal&&!b.closest('.remove-choice');
   },
   async copy(){
    // Switch to new file payloads only when every original has been verified.
    const draft=current();
    const copies=[];
    for(const f of items)copies.push({...f,id:undefined,base64:await bytesOf(f,draft)});
    items=copies;status.textContent='';
   }
  };
 }
 return {clip,mount,matches,metadata,review};
})();

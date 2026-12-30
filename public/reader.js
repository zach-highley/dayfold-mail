'use strict';
// Message markup is never inserted into the document. Both plain and rich
// links have the same user-controlled, inspectable handoff to the browser.
const mailReader=(()=>{
 const readable=text=>typeof text==='string'&&/[^\s\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}]/u.test(text);
 const element=(type,cls,text)=>{
  const el=document.createElement(type);
  if(cls)el.className=cls;
  if(text)el.textContent=text;
  return el;
 };
 const publicHost=u=>{
  const h=u.hostname.toLowerCase().replace(/\.$/,'');
  return !u.port&&h!==location.hostname.toLowerCase().replace(/\.$/,'')&&
   /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,63}$/.test(h)&&!/(^|\.)xn--/.test(h)&&
   !/(?:^|\.)(?:localhost|local|home|internal|lan|invalid|onion|ts\.net|arpa)$/.test(h);
 };
 function destination(value){
  if(typeof value!=='string'||value.length>8192||!/^https?:\/\/[^/]/i.test(value)||
     /[\x00-\x20\x7f\\\u202a-\u202e\u2066-\u2069]/u.test(value))return;
  try{
   const url=new URL(value);
   if(url.username||url.password||!url.host)return;
   return {address:url.href,host:url.host,web:publicHost(url),secure:url.protocol==='https:'};
  }catch{}
 }
 function anchor(el,address){
  el.target='_blank';
  el.rel='noreferrer noopener';
  el.referrerPolicy='no-referrer';
  el.href=address;
 }
 function inspect({address,host,web,secure}){
  const legacy=globalThis.dayfoldAppearance&&!globalThis.dayfoldExternalLinks;
  const reason=!web?'This address is available to copy only.':legacy?'Update Dayfold to open links in your browser.':
    !secure?'This site uses an unencrypted connection.':'';
  modal('Web address','<p>Destination <strong><bdi>'+esc(host)+'</bdi></strong></p>'+
   '<p id="webAddress" dir="ltr">'+esc(address)+'</p>'+(reason?'<p>'+reason+'</p>':'')+
   (web&&!legacy?'<a id="openAddress">Open in browser</a>':'')+
   '<button id="copyAddress">Copy address</button><p role="status" id="copyStatus"></p>');
  if($('openAddress'))anchor($('openAddress'),address);
  const status=$('copyStatus');
  $('copyAddress').onclick=async()=>{
   try{await navigator.clipboard.writeText(address);status.textContent='Copied'}
   catch{status.textContent='Select the address above to copy it.'}
  };
 }
 function link(result,button=false){
  const direct=globalThis.dayfoldExternalLinks===true&&result.web;
  const el=element(direct?'a':'button',button?'mail-action':'message-url');
  el.title='View address · '+result.host;
  if(direct)anchor(el,result.address);
  else el.onclick=()=>inspect(result);
  return el;
 }
 function pixels(base64){
  // Restrict untrusted binary parts to common raster formats. SVG, PDF and
  // HTML remain downloads, even when a filename claims otherwise.
  if(typeof base64!=='string'||base64.length>11200000||!/^[A-Za-z0-9+/]+={0,2}$/.test(base64))return;
  const prefix=atob(base64.slice(0,24));
  const type=prefix.startsWith('\x89PNG\r\n\x1a\n')?'png':prefix.startsWith('\xff\xd8\xff')?'jpeg':
   /^GIF8[79]a/.test(prefix)?'gif':/^RIFF[\s\S]{4}WEBP/.test(prefix)?'webp':'';
  return type?'data:image/'+type+';base64,'+base64:undefined;
 }
 function inline(job,part){
  job.images??=new Map();
  if(!job.images.has(part)){
   const loaded=(job.queue||Promise.resolve()).then(async()=>{
    if(job!==message)return;
    const result=await api('message',{id:job.id,part});
    if(job===message)return pixels(result.base64);
   }).catch(()=>undefined);
   job.queue=loaded;
   job.images.set(part,loaded);
  }
  return job.images.get(part);
 }
 function pictures(job,body){
  const attached=new Map(body.attachments.map(f=>[f.part,f.size]));
  const native=globalThis.dayfoldPictures===true;
  const legacy=!!globalThis.dayfoldAppearance&&!native;
  const remote=[];
  let budget=8*1024*1024, n=0, auto=0;
  function add(container,run){
   const alt=typeof run.alt==='string'?run.alt.slice(0,512):'';
   const slot=element('span','picture-slot',alt);
   const part=run.image.startsWith('part:')?run.image.slice(5):'';
   const url=destination(run.image);
   const img=element('img','mail-picture');
   img.alt=alt;
   img.referrerPolicy='no-referrer';
   img.decoding='async';
   if(Number.isInteger(run.width)&&run.width>2&&run.width<=8192)img.width=run.width;
   if(++n>80)return;
   if(!part&&!run.image.startsWith('data:')&&!(url?.secure&&url.web))return;
   const show=src=>{
    if(!src){slot.textContent=alt||'Picture unavailable';return}
    img.onerror=()=>{if(slot.contains(img)){slot.textContent=alt||'Picture unavailable';slot.classList.remove('loaded')}};
    slot.classList.add('loaded');slot.replaceChildren(img);
    if(src.startsWith('data:')){
     const mime=src.slice(5,src.indexOf(';'));
     const bytes=Uint8Array.from(atob(src.slice(src.indexOf(',')+1)),c=>c.charCodeAt(0));
     const handle=URL.createObjectURL(new Blob([bytes],{type:mime}));
     const release=()=>URL.revokeObjectURL(handle);
     img.addEventListener('load',release,{once:true});
     img.addEventListener('error',release,{once:true});
     img.src=handle;
    }else img.src=src;
   };
   container.append(slot);
   if(part){
    const size=attached.get(part);
    if(!Number.isSafeInteger(size)||size<=0||size>budget||auto>=12){
     slot.textContent=alt||'See attachment';return;
    }
    auto++;budget-=size;
    inline(job,part).then(src=>{if(job===message)show(src)});
   }else if(run.image.startsWith('data:')){
    const bits=run.image.split(',')[1];
    if(bits?.length<=350000)try{show(pixels(bits))}catch{show()}
   }else{
    if(!alt&&!run.href)slot.hidden=true;
    if(!alt&&run.href)slot.textContent='View on '+(destination(run.href)?.host||'website');
    if(native)slot.dataset.picture=url.address;
    remote.push(()=>{
     if(!slot.isConnected||job!==message||legacy)return;
     slot.hidden=false;
     if(native)slot.replaceChildren(img);
     else{img.loading='lazy';show(url.address)}
    });
   }
  }
  function control(container){
   if(!remote.length)return;
   const bar=element('div','picture-consent');
   bar.append(element('span',null,legacy?'Update Dayfold to load pictures from the sender.':
    'Loading pictures can tell the sender you opened this message.'));
   if(legacy){container.prepend(bar);return}
   const show=element('button',null,'Load Pictures');
   show.id='loadPictures';
   show.onclick=()=>{if(job===message){bar.remove();remote.forEach(fn=>fn())}};
   bar.append(show);container.prepend(bar);
  }
  return {add,control};
 }
 function formatted(job,body,text){
  const area=document.querySelector('.preview');
  if(!job||!Array.isArray(body.blocks)||!body.blocks.length||body.blocks.length>2048)return false;
  const kit=pictures(job,body),bodyView=element('div','mail-story');
  const types={h1:'h3',h2:'h4',h3:'h5',p:'p',li:'p',quote:'blockquote',pre:'pre',rule:'hr'};
  let count=0,hasContent=false;
  for(const block of body.blocks){
   if(!block||!Object.hasOwn(types,block.kind)||!Array.isArray(block.runs))return false;
   const line=element(types[block.kind],block.kind==='li'?'mail-bullet':'');
   line.dir='auto';
   for(const run of block.runs){
    if(!run||++count>4096)return false;
    const url=destination(run.href);
    let outer=line;
    if(url){
     outer=link(url,run.button===true);
     line.append(outer);
    }
    if(typeof run.image==='string'){
     kit.add(outer,run);
     if(url&&!outer.childNodes.length)outer.append(url.host);
    }else if(typeof run.text==='string'){
     let target=outer;
     for(const k of ['bold','italic']){
      if(run[k]===true){
       const style=element(k==='bold'?'strong':'em');
       target.append(style);target=style;
      }
     }
     target.append(run.text);
     if(readable(run.text))hasContent=true;
    }
   }
   if(line.childNodes.length||block.kind==='rule')bodyView.append(line);
  }
  if(!hasContent&&!bodyView.querySelector('.picture-slot'))return false;
  kit.control(bodyView);
  area.replaceChildren(bodyView);
  if(!readable(text))return hasContent?'text':'pictures';
  const mode=element('button','mail-view-switch','Plain text');
  mode.id='viewMode';
  mode.onclick=()=>{
   const plain=area.contains(bodyView);
   if(plain)displayText(text);
   else area.replaceChildren(bodyView);
   mode.textContent=plain?'Formatted':'Plain text';
  };
  area.parentNode.querySelector('.eyebrow').append(mode);
  return hasContent?'text':'pictures';
 }
 return {formatted,readable,link,destination};
})();

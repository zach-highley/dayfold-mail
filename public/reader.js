'use strict';
// Sender HTML is rebuilt from allowed elements in original.js. Blocks are the
// fallback. All links share one inspectable handoff to the browser.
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
   }).catch(error=>/^4\d\d$/.test(error?.message)&&error.message!=='429'?undefined:null);
   job.queue=loaded;
   job.images.set(part,loaded);
  }
  return job.images.get(part);
 }
 function pictures(job,body){
  const attached=new Map(body.attachments.map(f=>[f.part,f.size]));
  const proxied=data?.capabilities?.pictures===true;
  const native=globalThis.dayfoldPictures===true&&!proxied;
  const legacy=!!globalThis.dayfoldAppearance&&!native&&!proxied;
  const remote=new Set(),local=new Set(),nativeUrls=new Set();
  let story,requested=false;
  let budget=8*1024*1024, n=0, auto=0;
  function offer(actions){
   if(!story||!actions.size||job!==message)return;
   const outside=actions===remote,id=outside?'loadPictures':'retryInline';
   if(story.querySelector('#'+id))return;
   const bar=element('div','picture-consent');
   const note=!outside?'An embedded picture didn’t load.':legacy?'Update Dayfold to load pictures from the sender.':
    (requested?'Some pictures didn’t load. ':'')+'Loading pictures can tell the sender you opened this message.';
   bar.append(element('span',null,note));
   story.prepend(bar);
   if(outside&&legacy)return;
   // Build 3 recognizes this exact button on a trusted click. No background
   // retries, transfer between messages or fallback to browser requests.
   const button=element('button',null,outside?'Load Pictures':'Try again');
   button.id=id;
   button.onclick=e=>{
    if(!e.isTrusted||e.defaultPrevented||e.button!==0||!bar.isConnected||document.hidden||job!==message)return;
    if(outside)requested=true;
    const pending=[...actions];
    actions.clear();bar.remove();
    pending.forEach(run=>run());
   };
   bar.append(button);
  }
  function add(container,run){
   const alt=typeof run.alt==='string'?run.alt.slice(0,512):'';
   const slot=element('span','picture-slot',alt);
   const part=run.image.startsWith('part:')?run.image.slice(5):'';
   const url=destination(run.image);
   const template=element('img','mail-picture');
   template.alt=alt;
   template.referrerPolicy='no-referrer';
   template.decoding='async';
   if(Number.isInteger(run.width)&&run.width>2&&run.width<=8192)template.width=run.width;
   if(++n>80)return;
   if(!part&&!run.image.startsWith('data:')&&!(url?.secure&&url.web))return;
   const show=(src,onFailure)=>{
    if(!src){slot.textContent=alt||'Picture unavailable';return}
    // WebKit can retain a failed load on the original image element.
    const img=template.cloneNode();
    img.onerror=()=>{
     if(!slot.contains(img))return;
     slot.textContent=alt||'Picture unavailable';slot.classList.remove('loaded');
     onFailure?.();
    };
    slot.classList.add('loaded');slot.replaceChildren(img);
    if(src.startsWith('data:')){
     const mime=src.slice(5,src.indexOf(';'));
     const bytes=Uint8Array.from(atob(src.slice(src.indexOf(',')+1)),c=>c.charCodeAt(0));
     const handle=URL.createObjectURL(new Blob([bytes],{type:mime}));
     const release=()=>URL.revokeObjectURL(handle);
     img.addEventListener('load',release,{once:true});
     img.addEventListener('error',release,{once:true});
     img.src=handle;
    }else{img.loading='lazy';img.src=src}
   };
   container.append(slot);
   if(part){
    const size=attached.get(part);
    if(!Number.isSafeInteger(size)||size<=0||size>budget||auto>=12){
     slot.textContent=alt||'See attachment';return;
    }
    auto++;budget-=size;
    const attempt=()=>inline(job,part).then(src=>{
     if(job!==message)return;
     show(src);
     if(src===null){
      job.images.delete(part);
      local.add(attempt);offer(local);
     }
    });
    attempt();
   }else if(run.image.startsWith('data:')){
    const bits=run.image.split(',')[1];
    if(bits?.length<=350000)try{show(pixels(bits))}catch{show()}
   }else{
    if(!alt&&!run.href)slot.hidden=true;
    if(!alt&&run.href)slot.textContent='View on '+(destination(run.href)?.host||'website');
    if(native){
     // Keep the native bridge's eight-URL budget across every retry.
     if(!nativeUrls.has(url.address)&&nativeUrls.size>=8)return;
     nativeUrls.add(url.address);
     slot.dataset.picture=url.address;
    }
    const failed=()=>{
     if(job!==message)return;
     if(!alt&&!run.href&&!run.width&&!run.height){slot.hidden=true;return}
     remote.add(attempt);offer(remote);
    };
    const attempt=()=>{
     if(!slot.isConnected||job!==message||legacy)return;
     slot.hidden=false;
     if(proxied){
      api('message',{id:job.id,picture:url.address},true).then(r=>{
       const src=pixels(r.base64);
       if(job===message)src?show(src,failed):failed();
      },failed);
      return;
     }
     if(!native){show(url.address,failed);return}
     // The isolated native script replaces the image with alt text on
     // failure. A fresh, source-less node also isolates late completions.
     const target=template.cloneNode();
     slot.replaceChildren(target);
     const watch=new MutationObserver(()=>{
      if(!slot.contains(target)){watch.disconnect();failed()}
     });
     watch.observe(slot,{childList:true});
     target.addEventListener('load',()=>watch.disconnect(),{once:true});
    };
    remote.add(attempt);
   }
  }
  function control(container){
   story=container;
   offer(remote);
  }
  function suspend(){
   // Detaching the story cancels an in-flight native batch. Leave its
   // unfinished slots retryable when the reader returns to formatted mail.
   if(!native)return;
   for(const img of story.querySelectorAll('.picture-slot[data-picture] > img:not([src])'))
    img.parentNode.textContent=img.alt||'Picture unavailable';
  }
  return {add,control,suspend};
 }
 function switcher(area,bodyView,text,detach){
  if(!readable(text))return;
  const mode=element('button','mail-view-switch','Plain text');
  mode.id='viewMode';
  mode.onclick=()=>{
   const plain=area.contains(bodyView);
   if(plain){detach?.();displayText(text)}
   else area.replaceChildren(bodyView);
   mode.textContent=plain?'Formatted':'Plain text';
  };
  area.parentNode.querySelector('.eyebrow').append(mode);
 }
 function open(el,address){
  const result=destination(address);
  if(!result)return;
  anchor(el,result.address);
  el.title='View address · '+result.host;
  if(globalThis.dayfoldExternalLinks===true&&result.web)return;
  const show=e=>{e.preventDefault();e.stopPropagation();inspect(result)};
  el.addEventListener('click',show);el.addEventListener('auxclick',show);
 }
 function original(job,body,text){
  const area=document.querySelector('.preview');
  if(!job||typeof body.html!=='string'||!body.html)return false;
  const story=element('div','mail-story'),lost=new Set();
  const again=run=>{
   lost.add(run);
   if(story.querySelector('#retryInline'))return;
   const bar=element('div','picture-consent'),button=element('button',null,'Try again');
   button.id='retryInline';
   bar.append(element('span',null,'An embedded picture didn’t load.'),button);
   button.onclick=()=>{const runs=[...lost];lost.clear();bar.remove();runs.forEach(go=>go())};
   story.prepend(bar);
  };
  const part=key=>inline(job,key).then(src=>{
   if(src!==null||job!==message)return src;
   job.images.delete(key);
   return new Promise(done=>again(()=>done(part(key))));
  });
  const view=mailOriginal.render(body,{part,remote:{pixels},open});
  if(!view)return false;
  story.append(view.host);
  const allowed=view.outside.filter(address=>{const url=destination(address);return url?.secure&&url.web});
  if(data?.capabilities?.pictures===true)fetched(job,view,story,allowed);
  else staged(job,view,story,allowed);
  area.replaceChildren(story);
  switcher(area,story,text,()=>view.suspend?.());
  return view.text||readable(text)?'text':'pictures';
 }
 // The server fetches each picture, so the sender never sees this device.
 function fetched(job,view,story,list){
  const failed=[];
  const run=async()=>{
   for(let address;job===message&&(address=list.shift());){
    let bits;
    try{bits=pixels((await api('message',{id:job.id,picture:address},true)).base64)}catch{}
    if(job===message&&!view.apply(address,bits))failed.push(address);
   }
  };
  Promise.all(Array.from({length:4},run)).then(()=>{
   if(job!==message||!failed.length)return;
   const bar=element('div','picture-consent'),button=element('button',null,'Try again');
   button.id='retryPictures';
   bar.append(element('span',null,failed.length===1?'A picture didn’t load.':failed.length+' pictures didn’t load.'),button);
   button.onclick=()=>{bar.remove();fetched(job,view,story,failed)};
   story.prepend(bar);
  });
 }
 // Without a server, the app loads up to eight pictures after each real click.
 function staged(job,view,story,list,retry){
  view.suspend=null;
  if(!list.length||globalThis.dayfoldPictures!==true)return;
  const bar=element('div','picture-consent'),batch=list.slice(0,8),missed=[];
  bar.append(element('span',null,retry?'Some pictures didn’t load.':'Loading pictures can tell the sender you opened this message.'));
  const button=element('button',null,'Load Pictures');button.id='loadPictures';
  const stage=element('div','picture-stage');stage.setAttribute('aria-hidden','true');
  const slots=batch.map(address=>{
   const slot=element('span','picture-slot');
   slot.dataset.picture=address;stage.append(slot);return slot;
  });
  button.onclick=e=>{
   if(!e.isTrusted||job!==message||document.hidden)return;
   bar.remove();
   let left=batch.length;
   const done=()=>{
    if(--left)return;
    stage.remove();
    const rest=list.slice(8);
    if(job===message)staged(job,view,story,[...rest,...missed],!rest.length);
   };
   batch.forEach((address,i)=>{
    const img=element('img','mail-picture'),slot=slots[i];
    img.referrerPolicy='no-referrer';
    let over=false;
    const finish=shown=>{if(over)return;over=true;watch.disconnect();if(!shown)missed.push(address);done()};
    const watch=new MutationObserver(()=>{if(!slot.contains(img))finish()});
    watch.observe(slot,{childList:true});
    img.onerror=()=>finish();
    img.onload=()=>{
     let shown=false;
     try{
      const paper=document.createElement('canvas');
      paper.width=img.naturalWidth;paper.height=img.naturalHeight;
      paper.getContext('2d').drawImage(img,0,0);
      shown=job===message&&view.apply(address,paper.toDataURL('image/png'));
     }catch{}
     finish(shown);
    };
    slot.append(img);
   });
   // Leaving the story cancels the native batch. Keep its pictures retryable.
   view.suspend=()=>slots.forEach(slot=>slot.querySelector('img:not([src])')?.remove());
  };
  bar.append(button);story.prepend(bar,stage);
 }
 function formatted(job,body,text){
  try{const shown=original(job,body,text);if(shown)return shown}catch{}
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
  switcher(area,bodyView,text,kit.suspend);
  return hasContent?'text':'pictures';
 }
 return {formatted,readable,link,destination};
})();

'use strict';
// Show a message as its sender designed it. Each node is rebuilt from a list of
// allowed elements inside a shadow root. No script, form, frame or sender
// stylesheet reaches the inbox, and the inbox styles never reach the message.
const mailOriginal=(()=>{
 const tags=new Set(('a abbr address article aside b bdi bdo big blockquote br caption center cite code col colgroup '+
  'dd del details dfn div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav '+
  'ol p pre q rp rt ruby s samp section small span strike strong sub summary sup table tbody td tfoot th thead time tr tt '+
  'u ul var wbr').split(' '));
 const swap={form:'div',fieldset:'div',label:'span',button:'span',menu:'ul',dir:'ul'};
 const drop=new Set(('script style link meta base title head iframe frame frameset object embed applet input select '+
  'textarea option svg math video audio source track canvas template noscript slot dialog portal').split(' '));
 const attributes=new Set(('align valign bgcolor border bordercolor cellpadding cellspacing color cols colspan dir face frame '+
  'height hspace lang noshade nowrap role rowspan rules scope size start title type value vspace width class id alt '+
  'aria-label aria-hidden').split(' '));
 const loads=/(?:url|src|image|image-set|cross-fade|element|paint)\s*\(/i;
 const quiet=':host{all:initial;display:block;overflow:hidden;color:inherit;font:inherit;line-height:1.5;'+
  'overflow-wrap:break-word;-webkit-text-size-adjust:100%}html,body{display:block;margin:0;color:inherit}'+
  'a:not([href]){text-decoration:none}';
 const canvas=':host{background:#fff;color:#000;color-scheme:light;font:16px/normal -apple-system,Helvetica,Arial,sans-serif}'+
  'body{padding:8px}';
 let live=[],watcher;

 function address(value){
  if(typeof value!=='string')return '';
  const text=value.replace(/[\t\r\n]+/g,'').trim().replace(/ /g,'%20');
  return text.startsWith('//')?'https:'+text:text;
 }
 // Reset every declaration that could fetch, escape its box or hide a request.
 function clean(style,picture){
  for(const name of Array.from(style)){
   const value=style.getPropertyValue(name),priority=style.getPropertyPriority(name);
   if(name.startsWith('--')){if(/[\\(]/.test(value))style.removeProperty(name);continue}
   if(name==='position'&&/fixed|sticky|var\(/i.test(value)){style.removeProperty(name);continue}
   if(!value){if(loads.test(style.cssText)||style.cssText.includes('\\'))style.removeProperty(name);continue}
   // An escape can spell a function name. Keep one only in plain quoted text.
   const escaped=value.includes('\\')&&(value.includes('(')||!['content','font-family'].includes(name));
   if(!loads.test(value)&&!escaped)continue;
   style.removeProperty(name);
   const source=name==='background-image'&&/url\("([^"\\]+)"\)/.exec(value)?.[1];
   if(source)picture(source,url=>style.setProperty(name,'url("'+url+'")',priority));
  }
  if(loads.test(style.cssText))style.cssText='';
 }
 function rules(list,owner,picture){
  for(let i=list.length-1;i>=0;i--){
   const rule=list[i],kind=rule.constructor.name;
   const media=kind==='CSSMediaRule'&&/prefers-color-scheme\s*:\s*dark/i.test(rule.conditionText||rule.media?.mediaText||'');
   const styled=kind==='CSSStyleRule'||kind==='CSSKeyframeRule';
   if(media||!(styled||['CSSMediaRule','CSSSupportsRule','CSSKeyframesRule'].includes(kind))||
      (kind==='CSSStyleRule'&&/:host|::?slotted|::?part|\\/i.test(rule.selectorText))){
    owner.deleteRule(kind==='CSSKeyframeRule'?rule.keyText:i);continue;
   }
   if(styled)clean(rule.style,picture);
   if(rule.cssRules?.length)rules(rule.cssRules,rule,picture);
  }
 }
 function sheet(css,media,picture){
  const result=new CSSStyleSheet(media?{media}:{});
  result.replaceSync(css.replace(/<!--|-->/g,''));
  rules(result.cssRules,result,picture);
  return result;
 }
 const tiny=el=>['width','height'].every(k=>/^\s*[0-2](?:px)?\s*$/i.test(el.getAttribute(k)||''));

 function build(source,picture,open){
  const styles=[];
  for(const el of source.querySelectorAll('style')){
   try{styles.push(sheet(el.textContent,el.getAttribute('media'),picture))}catch{}
  }
  const root=document.createElement('html'),body=document.createElement('body');
  root.append(body);
  let count=0;
  const decorate=(from,to)=>{
   for(const {name,value} of Array.from(from.attributes)){
    if(attributes.has(name)&&value.length<=4096)to.setAttribute(name,value);
   }
   const css=from.getAttribute('style');
   if(css){to.style.cssText=css;clean(to.style,picture)}
   const back=from.getAttribute('background');
   if(back)picture(back,url=>{to.style.backgroundImage='url("'+url+'")'});
  };
  decorate(source.documentElement,root);decorate(source.body,body);
  const stack=Array.from(source.body.childNodes,node=>[node,body,0]).reverse();
  while(stack.length){
   const [node,parent,depth]=stack.pop();
   if(++count>40000||depth>500)throw Error('size');
   if(node.nodeType===3){parent.append(node.data);continue}
   if(node.nodeType!==1)continue;
   const name=node.localName;
   if(drop.has(name)||node.namespaceURI!=='http://www.w3.org/1999/xhtml')continue;
   let next=parent;
   if(tags.has(name)||Object.hasOwn(swap,name)){
    next=document.createElement(swap[name]||name);
    decorate(node,next);
    if(name==='a')open(next,address(node.getAttribute('href')));
    if(name==='img'){
     next.decoding='async';next.referrerPolicy='no-referrer';
     // Skip invisible tracking pixels.
     if(!tiny(node))picture(node.getAttribute('src'),url=>{next.src=url});
     else next.style.visibility='hidden';
    }
    parent.append(next);
   }
   for(let i=node.childNodes.length-1;i>=0;i--)stack.push([node.childNodes[i],next,depth+1]);
  }
  return {root,body,styles};
 }
 // Desktop newsletters can be wider than a phone. Scale the whole page like Mail.
 function fit(host,page){
  let wide=0,frame=0;
  const measure=()=>{
   frame=0;
   if(!host.isConnected||!host.clientWidth)return;
   page.style.zoom=page.style.width='';
   wide=host.clientWidth;
   const need=Math.min(page.scrollWidth,4000);
   if(need>wide+2){page.style.width=need+'px';page.style.zoom=String(Math.max(wide/need,.3))}
  };
  const again=()=>{frame||=requestAnimationFrame(measure)};
  watcher?.disconnect();
  watcher=new ResizeObserver(()=>{if(host.clientWidth!==wide)again()});
  watcher.observe(host);
  return again;
 }
 function render(body,{part,remote,open}){
  if(typeof body.html!=='string'||!body.html||!('adoptedStyleSheets' in Document.prototype))return;
  live.forEach(url=>URL.revokeObjectURL(url));live=[];
  const keep=live,wanted=new Map();
  const picture=(value,apply)=>{
   // Old mail often names http pictures. Only ever ask over HTTPS.
   const source=address(value).replace(/^http:/i,'https:');
   if(!source)return;
   if(!wanted.has(source)&&wanted.size>=150)return;
   if(!wanted.has(source))wanted.set(source,[]);
   wanted.get(source).push(apply);
  };
  const source=new DOMParser().parseFromString(body.html,'text/html');
  const {root,body:page,styles}=build(source,picture,open);
  const designed=/<table|<img|bgcolor|background|<style/i.test(body.html);
  const host=document.createElement('div');
  host.className='mail-original'+(designed?' designed':'');
  const shadow=host.attachShadow({mode:'open'}),base=new CSSStyleSheet();
  base.replaceSync(quiet+(designed?canvas:''));
  shadow.adoptedStyleSheets=[base,...styles];
  shadow.append(root);
  const refit=fit(host,root);
  const apply=(sources,data)=>{
   if(!data||keep!==live)return false;
   const type=data.slice(5,data.indexOf(';'));
   const bytes=Uint8Array.from(atob(data.slice(data.indexOf(',')+1)),c=>c.charCodeAt(0));
   const url=URL.createObjectURL(new Blob([bytes],{type}));
   keep.push(url);
   for(const source of [].concat(sources))for(const run of wanted.get(source))run(url);
   refit();
   return true;
  };
  shadow.addEventListener('load',refit,true);
  const outside=[],parts=new Map(),sizes=new Map((body.attachments||[]).map(f=>[f.part,f.size]));
  let budget=24*1024*1024;
  for(const source of wanted.keys()){
   if(/^cid:/i.test(source)){
    let key=source.slice(4);
    try{key=decodeURIComponent(key)}catch{}
    key=key.replace(/^<|>$/g,'');
    const id=body.cids&&Object.hasOwn(body.cids,key)&&body.cids[key];
    if(!id)continue;
    // Read each embedded picture once. Oversized sets stay as attachments.
    if(parts.has(id)){parts.get(id).push(source);continue}
    const size=sizes.get(id);
    if(!Number.isSafeInteger(size)||size<=0||size>budget||parts.size>=40)continue;
    budget-=size;parts.set(id,[source]);
    part(id).then(data=>apply(parts.get(id),data));
   }else if(/^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(source))apply(source,remote.pixels(source.slice(source.indexOf(',')+1).replace(/%20/g,'')));
   else outside.push(source);
  }
  const text=page.textContent.replace(/[\s\u034f\u00ad\u200b-\u200f\u2060\ufeff]/gu,'');
  if(!text&&!wanted.size)return;
  return {host,outside,apply,text:!!text};
 }
 return {render};
})();

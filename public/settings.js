'use strict';
const schemes={auto:'Automatic',harbor:'Harbor',nightshift:'Nightshift',paper:'Paper'};
const dark=matchMedia('(prefers-color-scheme:dark)'),compact=matchMedia('(max-width:680px)');
let appearance='auto',preferences={},nativeAI={available:false,enabled:false};
const canAssist=()=>globalThis.dayfoldAI?nativeAI.available&&nativeAI.enabled:!!preferences.ai&&preferences.available!==false;
// Put a bound on waiting for the host. A timed-out write is never retried.
async function deadline(task){
 let id;
 try{
  return await Promise.race([task,new Promise((_,reject)=>{id=setTimeout(reject,12000)})]);
 }finally{clearTimeout(id)}
}
function applyAppearance(){
 document.documentElement.dataset.layout=appearance==='auto'?(dark.matches?'nightshift':'harbor'):appearance;
}
function rememberedAppearance(){
 if(globalThis.dayfoldAppearance)return deadline(dayfoldAppearance.get());
 return localStorage.getItem('appearance')||(['paper','nightshift'].includes(localStorage.getItem('layout'))?localStorage.getItem('layout'):'auto');
}
applyAppearance();dark.addEventListener('change',applyAppearance);
async function restoreAppearance(){
 try{const value=await rememberedAppearance();if(Object.hasOwn(schemes,value))appearance=value}
 catch{return false}
 applyAppearance();return true;
}
restoreAppearance();
async function deviceStatus(){
 if(!globalThis.dayfoldAI)return;
 try{nativeAI=await deadline(dayfoldAI.status())}
 catch{nativeAI={available:false,enabled:false,reason:'Apple Intelligence is unavailable on this device.'}}
}
async function refreshAssistance(){
 await deviceStatus();
 if(!globalThis.dayfoldAI){
  const initial=preferences;
  try{const result=await deadline(api('preferences'));if(initial===preferences)preferences=result}catch{}
 }
 if($('suggest'))$('suggest').hidden=!canAssist();
}

const panels={
 accounts:['Mail accounts','connections','inbox'],
 appearance:['Appearance','layout','panel'],
 inbox:['Inbox & filters','inboxSettings','filter'],
 privacy:['AI & privacy','aiSettings','priority'],
 shortcuts:['Shortcuts','help','keyboard']
};
const heading=s=>'<h3 class="pref-heading">'+esc(s)+'</h3>';
const caption=s=>'<p class="pref-caption">'+esc(s)+'</p>';
const group=s=>'<div class="pref-group">'+s+'</div>';
const toggle=(id,title,checked,disabled=false)=>'<label class="pref-row" for="'+id+'">'+title+
 '<input type="checkbox" role="switch" id="'+id+'" '+(checked?'checked ':'')+(disabled?'disabled':'')+'></label>';

function openSettings(initial){
 const d=$('dialog');
 if(d.open)return;
 document.body.classList.remove('drawer');
 const nav=Object.entries(panels).map(([key,[title,id,mark]])=>
   '<button id="'+id+'" data-pref="'+key+'"><span class="pref-icon">'+icon(mark)+'</span>'+title+icon('left')+'</button>').join('');
 modal('Settings','<header class="pref-top"><button id="prefBack">'+icon('left')+'<span>Settings</span></button>'+
  '<h2 id="prefTitle" tabindex="-1"></h2></header><div class="pref-side"><div class="pref-brand">'+
  '<img src="/icon.svg" alt="" width="24" height="24">Settings</div><nav aria-label="Settings sections">'+nav+
  '</nav></div><div class="pref-pane" role="region" aria-labelledby="prefTitle"></div>');
 d.className='preferences';d.setAttribute('aria-label','Settings');
 const top=d.querySelector('.pref-top'),sidebar=d.querySelector('.pref-side'),pane=d.querySelector('.pref-pane');
 const buttons=[...sidebar.querySelectorAll('button')],back=$('prefBack'),title=$('prefTitle'),done=$('dismiss');
 top.append(done);done.textContent='Done';
 let page=initial||(compact.matches?'':'accounts'),working=false;
 const active=()=>d.open&&pane.isConnected;
 function lock(value){
  working=value;
  for(const b of [...buttons,back,done])b.disabled=value;
  pane.querySelector('.pref-scroll').inert=value;
 }
 function go(key,focus=false){
  if(!active()||working)return;
  page=key;
  d.dataset.section=key;
  const parent=key==='history'?'inbox':key;
  for(const b of buttons){
   if(b.dataset.pref===parent)b.setAttribute('aria-current','page');
   else b.removeAttribute('aria-current');
  }
  back.hidden=key!=='history'&&(!compact.matches||!key);
  back.querySelector('span').textContent=key==='history'?'Inbox':'Settings';
  back.setAttribute('aria-label',key==='history'?'Back to Inbox & filters':'Back to Settings');
  title.textContent=key==='history'?'Cleanup history':panels[key]?.[0]||'Settings';
  pane.replaceChildren();
  if(!key)return;
  if(focus)title.focus({preventScroll:true});
  const content=document.createElement('div');
  content.className='pref-scroll';pane.append(content);
  const status=document.createElement('div');
  status.className='pref-feedback';status.setAttribute('role','status');pane.append(status);
  const live=()=>active()&&content.isConnected;
  function error(text){
   if(!live())return;
   status.textContent=text;
   const retry=document.createElement('button');
   retry.textContent='Reload';retry.onclick=()=>go(key);status.append(retry);
  }
  async function commit(work){
   if(working||!live())return;
   lock(true);status.textContent='Saving…';
   try{await work();if(live())status.textContent='Saved'}
   catch{error('Couldn’t verify the change. Reload to check.')}
   finally{lock(false)}
  }
  const render={accounts:accountPage,appearance:appearancePage,inbox:inboxPage,history:historyPage,
   privacy:privacyPage,shortcuts:shortcutPage}[key];
  content.innerHTML=caption('Loading…');
  Promise.resolve().then(()=>live()&&render({content,go,commit,error,live})).catch(()=>{
   content.replaceChildren();error('Couldn’t load this section.');
  });
 }
 const detailBack=()=>pane.querySelector('.connectionPanel > [data-action="back"]');
 let fromAccount='',returnToAccount=false;
 pane.addEventListener('click',e=>{
  const action=e.target.closest('.connectionPanel [data-action]')?.dataset.action;
  if(!action)return;
  if(!detailBack())fromAccount=action;
  else if(action==='back'){
   returnToAccount=true;
   for(const input of pane.querySelectorAll('input[type=password],input[type=file]'))input.value='';
  }
 },true);
 function syncAccountHeader(){
  const detail=detailBack();
  d.removeAttribute('data-account-detail');
  if(page!=='accounts')return;
  const nested=compact.matches&&detail;
  const heading=pane.querySelector('.connectionPanel > .pref-heading')?.textContent||'';
  const short=nested&&heading&&heading.length<=22;
  if(nested)d.dataset.accountDetail=short?'title':'form';
  title.textContent=short?heading:panels.accounts[0];
  back.querySelector('span').textContent=nested?'Accounts':'Settings';
  back.setAttribute('aria-label',nested?'Back to Mail accounts':'Back to Settings');
  if(nested&&document.activeElement===document.body)title.focus({preventScroll:true});
  if(returnToAccount&&!detail){
   returnToAccount=false;
   pane.querySelector('[data-action="'+CSS.escape(fromAccount)+'"]')?.focus({preventScroll:true});
  }
 }
 const observer=new MutationObserver(syncAccountHeader);
 observer.observe(pane,{childList:true,subtree:true});
 sidebar.onclick=e=>{const b=e.target.closest('[data-pref]');if(b&&page!==b.dataset.pref)go(b.dataset.pref,compact.matches)};
 sidebar.onkeydown=e=>{
  if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
  e.preventDefault();
  const index=buttons.indexOf(e.target)+(e.key==='ArrowDown'?1:-1);
  buttons[e.key==='Home'?0:e.key==='End'?buttons.length-1:(index+buttons.length)%buttons.length].focus();
 };
 back.onclick=()=>{
  if(detailBack()){detailBack().click();return}
  const prior=page;go(prior==='history'?'inbox':'',true);
  if(!page)$(panels[prior][1]).focus();
 };
 d.oncancel=e=>{if(working||!back.hidden||detailBack()){e.preventDefault();if(!working)back.click()}};
 const resize=()=>{
  if(!page&&!compact.matches)go('accounts');
  else back.hidden=page!=='history'&&(!compact.matches||!page);
  syncAccountHeader();
 };
 compact.addEventListener('change',resize);
 function cleanup(){
   if(active())return;
   observer.disconnect();d.removeAttribute('data-account-detail');
   compact.removeEventListener('change',resize);d.removeEventListener('close',cleanup);
   for(const input of pane.querySelectorAll('input[type=password],input[type=file]'))input.value='';
   pane.replaceChildren();
   if(!d.open)d.removeAttribute('aria-label');
 }
 d.addEventListener('close',cleanup);
 go(page);
 if(compact.matches)title.focus({preventScroll:true});
 else sidebar.querySelector('[aria-current]')?.focus();
}

async function accountPage({content,error,live}){
 content.innerHTML='<div class="account-mount"></div>';
 const mount=content.firstChild;
 if(globalThis.dayfoldAppearance?.openServerSettings){
  content.insertAdjacentHTML('afterbegin',group('<button id="serverSettings" class="pref-row">Server settings'+icon('left')+'</button>'));
  $('serverSettings').onclick=async()=>{
   try{await deadline(dayfoldAppearance.openServerSettings());if(live())$('dialog').close()}
   catch{error('Couldn’t open server settings.')}
  };
 }
 if(typeof openConnections==='function'){
  try{return await openConnections(mount)}
  catch{error('Couldn’t load mail accounts.');return}
 }
 const accounts=data?.accounts||[];
 mount.innerHTML=accounts.length?group(accounts.map(a=>
  '<div class="pref-row"><span>'+esc(a.address)+'</span><small>'+esc(a.provider)+'</small></div>').join('')):
  caption('No accounts available. Check the connection to your mail server.');
}
async function appearancePage({content,commit,live,error}){
 const ready=await restoreAppearance();
 if(!live())return;
 const notes=['Match device','Light','Dark','Warm light'];
 content.innerHTML='<fieldset class="looks"><legend>Color scheme</legend>'+
  Object.entries(schemes).map(([key,label],i)=>'<label data-look="'+key+'">'+
   '<span aria-hidden="true" class="swatch"><i></i><i></i></span><span><b>'+label+'</b><small>'+notes[i]+'</small></span>'+
   '<input type="radio" name="scheme" value="'+key+'" '+(appearance===key?'checked':'')+'></label>').join('')+
  '</fieldset>'+caption('Automatic uses Harbor in light mode and Nightshift in dark mode. Your choice is saved '+(globalThis.dayfoldAppearance?'on this device.':'in this browser.'));
 if(!ready)error('Couldn’t read the saved appearance.');
 content.onchange=async e=>{
  const input=e.target,key=input.value,keyboard=input.matches(':focus-visible');
  const inputs=content.querySelectorAll('input');
  inputs.forEach(el=>el.disabled=true);
  await commit(async()=>{
   if(globalThis.dayfoldAppearance)await deadline(dayfoldAppearance.set(key));
   else localStorage.setItem('appearance',key);
   if(await rememberedAppearance()!==key)throw Error();
   appearance=key;applyAppearance();
  });
  inputs.forEach(el=>{el.checked=el.value===appearance;el.disabled=false});
  if(keyboard)content.querySelector('input:checked')?.focus({preventScroll:true});
 };
}

function serverToggle(el,field,commit){
 el.onchange=async()=>{
  const value=el.checked,keyboard=el.matches(':focus-visible');
  el.disabled=true;
  await commit(async()=>{
   const settings=await deadline(api('settings'));
   if(settings[field]!==value)preferences=await deadline(api('settings',{ai:!!settings.ai,cleanup:!!settings.cleanup,[field]:value}));
   else preferences=settings;
   if(preferences[field]!==value)throw Error();
   if($('suggest'))$('suggest').hidden=!canAssist();
  });
  el.checked=!!preferences[field];el.disabled=false;
  if(keyboard)el.focus({preventScroll:true});
 };
}
async function inboxPage({content,commit,go,live}){
 let current;
 try{current=await deadline(api('settings'))}
 catch(e){
  if(e?.message!=='428')throw e;
  content.innerHTML=caption('Connect an account and sync your inbox to manage filters and cleanup.')+
   group('<button class="pref-row">Mail accounts'+icon('left')+'</button>');
  content.querySelector('button').onclick=()=>go('accounts',true);
  return;
 }
 if(!live())return;
 preferences=current;
 content.innerHTML=heading('Organization')+group(toggle('clean','Automatic cleanup',preferences.cleanup)+
  '<button class="pref-row" id="history">Review and undo cleanup'+icon('left')+'</button>')+
  caption('Moves routine messages to Done across devices if they’re read and over 30 days old. Keeps flagged and important mail in place.')+
  heading('Automatic filters')+caption('Choose the category below a message subject to correct it. Each correction applies to that message only.')+
  group(Object.entries(categories).map(([key,label])=>'<button class="pref-row category-item" data-category="'+key+
   '">'+icon(key)+esc(label)+'<small>'+count(all.filter(r=>match(r,'cat-'+key)))+'</small>'+icon('left')+'</button>').join(''));
 serverToggle($('clean'),'cleanup',commit);
 $('history').onclick=()=>go('history',true);
 content.onclick=e=>{
  const b=e.target.closest('[data-category]');
  if(b&&!$('dismiss').disabled){$('dialog').close();reset('cat-'+b.dataset.category)}
 };
}
async function historyPage({content,commit,live}){
 const list=await deadline(api('history'));
 if(!live())return;
 const rows=list.map(({id,at},i)=>'<div class="pref-row"><span>'+esc(all.find(r=>r.id===id)?.subject||'Message')+
  '<small>'+esc(full(at))+'</small></span><button class="pref-action" data-undo="'+i+'">Undo</button></div>');
 content.innerHTML=rows.length?caption('Restoring a message keeps it out of future automatic cleanup.')+group(rows.join('')):
  caption('No automatic changes to undo.');
 content.onclick=async e=>{
  const b=e.target.closest('[data-undo]');if(!b)return;
  const {id,rev}=list[b.dataset.undo];
  b.disabled=true;
  await commit(async()=>{
   await deadline(api('undo',{id,rev}));b.textContent='Restored';load(true);
  });
 };
}
async function privacyPage({content,commit,live,error}){
 await deviceStatus();
 const legacy=!globalThis.dayfoldAI;
 let settings;
 if(legacy)try{settings=await deadline(api('settings'))}
 catch(e){if(e?.message!=='428')error('Couldn’t check the server assistant.')}
 if(!live())return;
 if(settings)preferences=settings;
 const details=legacy?'Open Dayfold on a compatible iPhone or Mac to use Apple Intelligence. Rules still sort your inbox here.':
  nativeAI.available?'Use previews on this device for categories, daily briefs and suggested replies. Review each draft before sending.':
  nativeAI.reason||'Apple Intelligence is unavailable on this device.';
 content.innerHTML=heading('On this device')+group(toggle('ai','Enable Apple Intelligence · Beta',nativeAI.enabled,
  legacy||(!nativeAI.available&&!nativeAI.enabled)))+caption(details)+
  (legacy&&settings?.available?heading('On your server')+group(toggle('serverAI','Server assistant · Beta',preferences.ai))+
    caption('Use a local model on the mail server for briefs and suggested replies. This setting applies across devices.'):'')+
  heading('Your mail')+group('<div class="pref-row">Flags and categories<small>Dayfold only</small></div>'+
   '<div class="pref-row">Opening messages<small>Preserves read status</small></div>'+
   '<div class="pref-row">Sending<small>Requires confirmation</small></div>')+
  caption('Dayfold stores your inbox previews, drafts and choices on your mail server. Full messages and attachments load on demand.');
 if($('serverAI'))serverToggle($('serverAI'),'ai',commit);
 $('ai').onchange=async e=>{
  const el=e.target,value=el.checked,keyboard=el.matches(':focus-visible');
  el.disabled=true;
  await commit(async()=>{
   nativeAI=await dayfoldAI.enable(value);
   if(nativeAI.enabled!==value)throw Error();
   if($('suggest'))$('suggest').hidden=!canAssist();
   if(value)Promise.resolve().then(()=>dayfoldAI.onSync()).catch(()=>{});
  });
  el.checked=nativeAI.enabled;el.disabled=!nativeAI.available&&!nativeAI.enabled;
  if(keyboard)el.focus({preventScroll:true});
 };
}
function shortcutPage({content}){
 const list=entries=>group(Object.entries(entries).map(([name,keys])=>
  '<div class="pref-row">'+name+'<span>'+keys.split(' ').map(k=>'<kbd>'+k+'</kbd>').join(' ')+'</span></div>').join(''));
 const mod=/Mac|iPhone|iPad/.test(navigator.platform)?'⌘':'Ctrl';
 content.innerHTML=heading('Navigation')+list({'Commands':mod+' K','Settings':mod+' ,','Search':'/','Next or previous':'J K','Shortcuts':'?'})+
  heading('Messages')+list({'Compose':'C','Reply':'R','Reply All':'Shift R','Forward':'Shift F','Flag':'F','Change category':'L','Remind me later':'H','Mark Done':'E'})+
  caption('Swipe a row right to flag or left for more actions. Change provider flags in your original mailbox.')+
  heading('Search')+caption('Combine filters with spaces. Try is:flagged, category:warm, from:maya, subject:"travel plans", -is:done or after:2026-01-01.');
}
function help(){openSettings('shortcuts')}
function openConnectionsSettings(){openSettings('accounts')}
function showHash(){if(['#connections','#connections-failed'].includes(location.hash))openConnectionsSettings()}
$('settings').onclick=()=>openSettings();
window.addEventListener('hashchange',showHash);
window.addEventListener('DOMContentLoaded',showHash);

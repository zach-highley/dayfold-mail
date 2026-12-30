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
let statusQuery=0;
async function deviceStatus(){
 if(!globalThis.dayfoldAI)return;
 const request=++statusQuery;
 try{
  const next=await deadline(dayfoldAI.status());
  if(request===statusQuery)nativeAI=next;
 }catch{if(request===statusQuery)nativeAI={available:false,enabled:false,reason:'Apple Intelligence is unavailable on this device.'}}
}
async function refreshAssistance(){
 await deviceStatus();
 if(!globalThis.dayfoldAI){
  const initial=preferences;
  try{const result=await deadline(api('preferences'));if(initial===preferences)preferences=result}catch{}
 }
 if($('suggest'))$('suggest').hidden=!canAssist()||!$('suggest').onclick;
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

async function accountPage({content,error,live,commit}){
 content.innerHTML='<div class="account-mount"></div>';
 const mount=content.firstChild;
 if(data?.senderPreference&&globalThis.outgoingSender&&typeof mailSettings!=='undefined')
   mailSettings.sender(content,commit,live);
 if(!globalThis.dayfoldDevice&&globalThis.dayfoldAppearance?.openServerSettings){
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
async function readDisplay(live){
 if(!data?.display)return;
 const options=await deadline(api('display'));
 if(!live()||!data)return;
 if(typeof options.seasonal!=='boolean'||typeof options.markOpened!=='boolean'||!Number.isSafeInteger(options.revision))throw Error();
 data.display=options;seasons.paint(options.seasonal);
 return options;
}
function displayToggle(options,key,commit,live){
 const el=$(key);
 if(!options||!el)return;
 el.onchange=async()=>{
  const value=el.checked;
  el.disabled=true;
  await commit(async()=>{
   const next=await deadline(api('display',{...options,[key]:value}));
   if(!live()||!data)return;
   if(next[key]!==value||next.revision!==options.revision+1)throw Error();
   Object.assign(options,next);data.display=next;
   seasons.paint(next.seasonal);
  });
  if(live()){el.checked=options[key];el.disabled=false}
 };
}
async function appearancePage({content,commit,live,error}){
 const options=await readDisplay(live);
 const ready=await restoreAppearance();
 if(!live())return;
 const notes=['Match device','Light','Dark','Warm light'];
 content.innerHTML='<fieldset class="looks"><legend>Color scheme</legend>'+
  Object.entries(schemes).map(([key,label],i)=>'<label data-look="'+key+'">'+
   '<span aria-hidden="true" class="swatch"><i></i><i></i></span><span><b>'+label+'</b><small>'+notes[i]+'</small></span>'+
   '<input type="radio" name="scheme" value="'+key+'" '+(appearance===key?'checked':'')+'></label>').join('')+
  '</fieldset>'+caption('Automatic uses Harbor in light mode and Nightshift in dark mode. Your choice is saved '+(globalThis.dayfoldAppearance?'on this device.':'in this browser.'));
 if(options){
  content.insertAdjacentHTML('beforeend',heading('Little details')+group(toggle('seasonal','Seasonal greetings & artwork',options.seasonal))+
   caption(globalThis.dayfoldDevice?'Show a small holiday illustration in the sidebar and Daily Brief on this device. Nothing is added to your mail.':
    'A small illustration for holidays in the sidebar and Daily Brief. This setting syncs across devices. Nothing is added to your mail.'));
  displayToggle(options,'seasonal',commit,live);
 }
 if(!ready)error('Couldn’t read the saved appearance.');
 content.onchange=async e=>{
  if(e.target.name!=='scheme')return;
  const input=e.target,key=input.value,keyboard=input.matches(':focus-visible');
  const inputs=content.querySelectorAll('input[name=scheme]');
  inputs.forEach(el=>el.disabled=true);
  await commit(async()=>{
   if(globalThis.dayfoldAppearance)await deadline(dayfoldAppearance.set(key));
   else localStorage.setItem('appearance',key);
   if(await rememberedAppearance()!==key)throw Error();
   appearance=key;applyAppearance();
  });
  inputs.forEach(el=>{el.checked=el.value===appearance;el.disabled=false});
  if(keyboard)content.querySelector('input[name=scheme]:checked')?.focus({preventScroll:true});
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
   if($('suggest'))$('suggest').hidden=!canAssist()||!$('suggest').onclick;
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
 const options=await readDisplay(live);
 if(!live())return;
 let delivery=data?.delivery;
 if(delivery){
  const fresh=await deadline(api('delivery'));
  if(!live())return;
  if(!inboxPolicy.valid(fresh))throw Error();
  delivery=fresh;
  if(data&&fresh.revision!==data.delivery?.revision){data.delivery=fresh;lastVersion='';render()}
 }
 content.innerHTML=heading('Show in Inbox')+refine.settings()+
  '<p id="filterImpact" class="pref-caption" role="status"></p>'+
  caption('Filter only leaves mail in its filter and search. Flags, important messages, requests, bills, account alerts, reminders and uncertain mail stay in Inbox until you archive them.')+
  '<button id="undoDelivery" hidden>Undo last filter change</button>'+
  (data?.flagging&&typeof mailSettings!=='undefined'?mailSettings.flags():'')+
  (options?heading('Reading')+group(toggle('markOpened','Mark opened mail as read',options.markOpened))+
   caption(globalThis.dayfoldDevice?'Only after you open a message. Read marks stay on this device and leave your original mailbox alone.':
    'Only after you open a message in Dayfold. Changes sync across your devices and leave your original mailbox alone.'):'')+
  heading('Older mail')+group(toggle('clean','Automatic cleanup',preferences.cleanup)+
  '<button class="pref-row" id="history">Review and undo cleanup'+icon('left')+'</button>')+
  caption(globalThis.dayfoldDevice?
   'Automatic cleanup moves eligible read Gmail promotions older than 30 days to Archive on this device. Only recent Inbox messages loaded here are checked. iCloud and other IMAP mail stay out of automatic cleanup. You can archive any message yourself.':
   'When enabled, eligible read promotions over 30 days old move to Archive in Dayfold. Review each change in cleanup history.');
 const selects=[...content.querySelectorAll('[data-delivery]')];
 function update(){
  for(const el of selects){
   el.disabled=!delivery;
   const key=el.dataset.delivery;
   const setting=inboxPolicy.setting(key,delivery);
   if(key.includes('.')){
    const parent=inboxPolicy.setting(key.split('.')[0],delivery);
    el.options[0].textContent='Default · '+(parent?'Filter only':'Inbox');
    el.value=setting===undefined?'default':setting?'filter':'keep';
   }else el.value=setting?'filter':'keep';
  }
  $('undoDelivery').hidden=!delivery?.revision;
  if(typeof mailSettings!=='undefined')mailSettings.impact(delivery);
 }
 async function write(fields){
  const revision=delivery.revision;
  await commit(async()=>{
   const next=await deadline(api('delivery',{revision,...fields}));
   if(!inboxPolicy.valid(next)||next.revision!==revision+1)throw Error();
   delivery=next;
   if(data){
    data.delivery=next;
    lastVersion='';
    render();
   }
  });
  if(live())update();
 }
 update();
 for(const el of selects)el.onchange=()=>write({category:el.dataset.delivery,filterOnly:el.value==='default'?null:el.value==='filter'});
 $('undoDelivery').onclick=()=>write({undo:true});
 if($('autoFlags'))mailSettings.bindFlags(commit,live);
 displayToggle(options,'markOpened',commit,live);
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
 const legacy=!globalThis.dayfoldAI&&!globalThis.dayfoldDevice;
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
   '<div class="pref-row">Provider read status<small>Unchanged</small></div>'+
   '<div class="pref-row">Sending<small>Requires confirmation</small></div>')+
  caption(globalThis.dayfoldDevice?'Account credentials stay in Keychain. Dayfold saves drafts, attached files and your choices on this device. Full messages load on demand. Loading outside pictures can tell the sender you opened a message.':
    'Your server stores previews, drafts, attached files and choices. Full messages load on demand. Loading outside pictures can tell the sender you opened a message.')+
  (legacy||globalThis.dayfoldExternalLinks?group(['Privacy','Support'].map(title=>
   '<a class="pref-row resource-link" href="https://zach-highley.github.io/dayfold-mail/'+title.toLowerCase()+'.html" target="_blank" rel="noreferrer noopener" referrerpolicy="no-referrer">'+title+'<span aria-hidden="true">↗</span></a>').join('')):'');
 if($('serverAI'))serverToggle($('serverAI'),'ai',commit);
 $('ai').onchange=async e=>{
  const el=e.target,value=el.checked,keyboard=el.matches(':focus-visible');
  el.disabled=true;
  await commit(async()=>{
   ++statusQuery;
   nativeAI=await dayfoldAI.enable(value);
   ++statusQuery;
   if(nativeAI.enabled!==value)throw Error();
   if($('suggest'))$('suggest').hidden=!canAssist()||!$('suggest').onclick;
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
  heading('Messages')+list({'Compose':'C','Reply':'R','Reply All':'Shift R','Forward':'Shift F','Flag':'F','Read or unread':'U','Change category':'L','Remind me later':'H','Archive':'E Delete'})+
  caption('Swipe a row right to flag or left for more actions. Change provider flags in your original mailbox.')+
  heading('Search')+caption('Combine filters with spaces. Try is:flagged, is:auto-flagged, is:reply, category:warm, kind:receipts, trip:london, is:archived or after:2026-01-01.');
}
function help(){openSettings('shortcuts')}
function openConnectionsSettings(){openSettings('accounts')}
function showHash(){if(['#connections','#connections-failed'].includes(location.hash))openConnectionsSettings()}
$('settings').onclick=()=>openSettings();
window.addEventListener('hashchange',showHash);
window.addEventListener('DOMContentLoaded',showHash);

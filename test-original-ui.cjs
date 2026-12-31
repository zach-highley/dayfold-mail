'use strict';
// TEST. Sender design, isolation and pictures in the original message view.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const engine=process.env.ENGINE||'chromium',origin='https://mail.example.test';
const png=fs.readFileSync(path.join(__dirname,'public/icon.png')).toString('base64');
const cdn='https://cdn.example.test/';
const html=`<!doctype html><html><head><title>TEST title</title><style>
 body{background:#f4efe6;font-family:Georgia,serif} .cta{background:#e4572e;color:#fff;border-radius:24px;padding:14px 30px;display:inline-block;text-decoration:none}
 @import url(${cdn}import.css); @font-face{font-family:x;src:url(${cdn}font.woff)}
 .leak{background:u\\72l(${cdn}escaped.png)} .vars{--x:url(${cdn}var.png);background:var(--x);--p:fixed;position:var(--p)!important}
 .sly::before{content:var(--none,) u\\72l(${cdn}sly.png)} .sly::after{content:"\\2713"} .sly{font-family:var(--none,) u\\72l(${cdn}sly2.png)}
 .hero{background-image:url("${cdn}hero.png")} .set{background:image-set("${cdn}set.png" 1x)}
 :host{position:fixed!important;inset:0} #reader,.row,button{display:none!important}
 @media (prefers-color-scheme:dark){body{background:#000!important}}
 @media (max-width:500px){.cta{padding:20px 40px}}
 </style><script>window.pwned=1</script><link rel=stylesheet href="${cdn}link.css"><base href="${cdn}"></head>
 <body bgcolor="#f4efe6" onload="window.pwned=2"><table width="600" align="center" bgcolor="#ffffff" cellpadding="24"><tr><td>
 <img src="http://cdn.example.test/logo.png" width="120" alt="TEST logo" onerror="window.pwned=3" srcset="${cdn}srcset.png 2x">
 <h1 style="color:#0b3954;font-size:34px">TEST spring sale</h1><div class="hero" style="height:40px"></div>
 <p style="font-size:17px">Hand-set type, <b>bold</b> color.</p><a class="cta" href=" https://shop.example.test/sale?a=1&amp;b=2 ">Shop the sale</a>
 <a id="bad" href="javascript:window.pwned=4">bad</a><div class="leak vars set" style="position:fixed;top:0;left:0;background:url(${cdn}inline.png) no-repeat">x</div>
 <img src="cid:pic@test" alt="TEST inline"><img src="cid:%70ic@test" alt="TEST again"><img src="cid:huge@test" alt="TEST huge"><p class="sly">y</p><img src="${cdn}pixel.gif" width="1" height="1">
 <form action="${cdn}post"><input name=q><button>Send</button></form><iframe src="${cdn}frame"></iframe>
 <svg><image href="${cdn}svg.png"/></svg><object data="${cdn}obj"></object><video poster="${cdn}poster.png"></video>
 </td></tr></table></body></html>`;
const now=Math.floor(Date.now()/1000),account={id:'a'.repeat(32),address:'alex@example.test',provider:'TEST'};
const items=[0,1,2].map(i=>({id:String(i+1).padStart(32,'0'),name:'TEST Shop',subject:'TEST '+i,snippet:'TEST',category:'updates',
 account:account.id,sender:'hello@example.test',header:'t'+i+'@example.test',time:now-60*i,categorySource:'rules',reason:'',
 needsReply:false,flagged:false,unread:false,priority:false,important:false,subfilter:''}));
const bodies=[{text:'TEST plain',html,cids:{'pic@test':'2','huge@test':'3'},attachments:[{name:'pic.png',part:'2',size:900},{name:'huge.png',part:'3',size:30*1024*1024}]},
 {text:'TEST reply',html:'<div dir="ltr">See you <i>there</i>.</div>',cids:{},attachments:[]},
 {text:'TEST block text',attachments:[],blocks:[{kind:'p',runs:[{text:'TEST blocks'},{image:cdn+'block.png',alt:'TEST block'}]}]}];
(async()=>{
 const browser=await require('playwright')[engine].launch();
 try{for(const phone of [false,true])for(const fetched of [true,false]){
  const context=await browser.newContext({viewport:phone?{width:390,height:844}:{width:1440,height:940},colorScheme:'dark',serviceWorkers:'block'});
  const p=await context.newPage(),errors=[],asked=[],direct=[],seen=[];let parts=0;
  p.setDefaultTimeout(6000);
  p.on('pageerror',e=>errors.push(e.message));context.on('page',()=>errors.push('window'));
  await context.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),k=url.pathname;
   if(url.protocol==='blob:'||url.protocol==='data:')return route.continue();
   if(url.origin!==origin){direct.push(url.href);return route.fulfill({contentType:'image/png',body:Buffer.from(png,'base64')})}
   if(k==='/api/message'){
    const {id,part,picture}=req.postDataJSON();
    if(picture){asked.push(picture);return route.fulfill({json:{base64:png}})}
    if(part)seen.push(part);
    if(part&&!parts++)return route.fulfill({status:503,json:{}});
    if(part)return route.fulfill({json:{name:'pic.png',base64:png}});
    return route.fulfill({json:{...bodies[items.findIndex(r=>r.id===id)],replyTo:'hello@example.test',to:[account.address],cc:[]}});
   }
   if(/^\/api\/(inbox|status)$/.test(k))return route.fulfill({json:{accounts:[account],items,at:now,indexTime:now,version:'TEST',choices:[],
    capabilities:{read:true,send:false,drafts:true,...(fetched&&{pictures:true})},delivery:{revision:0,filterOnly:[]}}});
   if(k.startsWith('/api/'))return route.fulfill({json:{ai:false,available:false,cleanup:false}});
   const headers={'Content-Security-Policy':"default-src 'self'; object-src 'none'; frame-src 'none'; img-src 'self' blob:"+(fetched?'':' https:')+"; connect-src 'self'"};
   return route.fulfill({path:path.join(__dirname,'public',k==='/'?'index.html':k),headers});
  });
  // Same contract as PictureBridge.swift. It fills empty slots after a click.
  if(!fetched)await p.addInitScript(bits=>{
   globalThis.dayfoldPictures=true;globalThis.nativeSeen=[];globalThis.nativeHold=true;
   window.addEventListener('click',e=>{
    const story=e.target.closest?.('#loadPictures')?.closest('.mail-story');if(!story)return;
    setTimeout(()=>{if(globalThis.nativeHold)return;for(const slot of story.querySelectorAll('.picture-slot[data-picture]')){
     const img=slot.querySelector(':scope > img.mail-picture:not([src])');if(!img)continue;
     nativeSeen.push(slot.dataset.picture);
     if(slot.dataset.picture.endsWith('hero.png')&&!globalThis.heroFailed){globalThis.heroFailed=true;slot.textContent='x';continue}
     img.src=URL.createObjectURL(new Blob([Uint8Array.from(atob(bits),c=>c.charCodeAt(0))],{type:'image/png'}));
    }},0);
   },true);
  },png);
  await p.goto(origin);await p.locator('.row').first().waitFor();
  if(phone)await p.locator('.row').first().click();
  await p.locator('.mail-original').waitFor();
  const inside=f=>p.evaluate(f);
  await p.click('#retryInline');
  await p.waitForFunction(()=>document.querySelector('.mail-original').shadowRoot.querySelector('[alt="TEST inline"]').naturalWidth>0);
  if(!fetched){
   assert.deepEqual(direct,[]);assert.deepEqual(asked,[]);
   await p.click('#loadPictures');await p.click('#viewMode');await p.click('#viewMode');
   await p.waitForSelector('#loadPictures');await p.evaluate(()=>{nativeHold=false});
   await p.click('#loadPictures');await p.getByText('Some pictures didn’t load.').waitFor();
   await p.click('#loadPictures');
   await p.waitForFunction(()=>!document.querySelector('#loadPictures')&&!document.querySelector('.picture-stage'));
   direct.push(...await p.evaluate(()=>nativeSeen));
  }
  await p.waitForFunction(()=>document.querySelector('.mail-original').shadowRoot.querySelector('[alt="TEST logo"]').naturalWidth>0||!document.querySelector('#loadPictures'));
  await p.waitForTimeout(300);
  const state=await inside(()=>{
   const host=document.querySelector('.mail-original'),root=host.shadowRoot,q=s=>root.querySelector(s),css=el=>getComputedStyle(el);
   const box=q('.leak').getBoundingClientRect(),out=host.getBoundingClientRect();
   return {pwned:globalThis.pwned,font:css(q('body')).fontFamily,back:css(q('body')).backgroundColor,cta:css(q('.cta')).backgroundColor,
    radius:css(q('.cta')).borderRadius,h1:css(q('h1')).color,size:css(q('h1')).fontSize,href:q('.cta').getAttribute('href'),bad:q('#bad').hasAttribute('href'),
    sly:getComputedStyle(q('.sly'),'::before').content,tick:getComputedStyle(q('.sly'),'::after').content,again:q('[alt="TEST again"]').naturalWidth>0,
    hero:css(q('.hero')).backgroundImage.slice(0,9),leak:css(q('.leak')).backgroundImage,position:css(q('.leak')).position,host:css(host).position,
    held:box.top>=out.top-1&&box.left>=out.left-1,banned:root.querySelectorAll('script,style,link,base,form,input,button,iframe,svg,object,video,[onerror],[srcset],[onload]').length,
    row:css(document.querySelector('.row')).display,wide:['#reader','.preview'].every(s=>{const el=document.querySelector(s);return el.scrollWidth<=el.clientWidth+1}),
    fits:q('table').getBoundingClientRect().right<=out.right+1,width:out.width};
  });
  assert.equal(state.pwned,undefined);assert.match(state.font,/Georgia/);assert.equal(state.back,'rgb(244, 239, 230)');
  assert.equal(state.cta,'rgb(228, 87, 46)');assert.equal(state.radius,'24px');assert.equal(state.h1,'rgb(11, 57, 84)');assert.equal(state.size,'34px');
  assert.equal(state.href,'https://shop.example.test/sale?a=1&b=2');assert.equal(state.bad,false);assert.doesNotMatch(state.leak,/https:\/\/cdn/);
  assert.notEqual(state.position,'fixed');assert.equal(state.host,'relative');assert(state.held&&state.wide&&state.fits,JSON.stringify(state));
  assert.doesNotMatch(state.sly,/url/);assert.match(state.tick,/✓/);assert(state.again);assert.deepEqual(seen,['2','2']);
  assert.equal(state.banned,0);if(!phone)assert.notEqual(state.row,'none');
  // Declared pictures only. Imports, fonts, hidden values and trackers stay off.
  assert.deepEqual([...new Set(fetched?asked:direct)].sort(),['escaped','hero','inline','logo','set'].map(n=>cdn+n+'.png'));
  assert.equal(state.hero,'url("blob');if(fetched)assert.deepEqual(direct,[]);
  if(process.env.TEST_DIR)await p.screenshot({path:path.join(process.env.TEST_DIR,`original-${engine}-${phone?'phone':'desktop'}-${fetched?'server':'device'}.png`)});
  await p.evaluate(()=>document.querySelector('.mail-original').shadowRoot.querySelector('.cta').click());
  assert.equal(await p.textContent('#webAddress'),'https://shop.example.test/sale?a=1&b=2');await p.click('#dismiss');
  await p.click('#viewMode');assert.match(await p.textContent('.preview'),/TEST plain/);await p.click('#viewMode');
  assert(await p.isVisible('.mail-original'));
  if(phone)await p.click('#back');
  await p.locator('.row').nth(1).click();
  await p.waitForFunction(()=>document.querySelector('.mail-original:not(.designed)'));
  const plain=await inside(()=>{const h=document.querySelector('.mail-original'),r=getComputedStyle(h.shadowRoot.querySelector('i'));
   return [r.color===getComputedStyle(document.querySelector('.preview')).color,r.fontStyle,h.shadowRoot.textContent]});
  assert.deepEqual(plain,[true,'italic','See you there.']);
  if(fetched){
   // The block fallback also asks the server and never the sender.
   if(phone)await p.click('#back');
   await p.locator('.row').nth(2).click();await p.locator('#loadPictures').click();
   await p.waitForFunction(()=>document.querySelector('img[alt="TEST block"]')?.naturalWidth>0);
   assert.equal(asked.at(-1),cdn+'block.png');assert.deepEqual(direct,[]);
  }
  assert.deepEqual(errors,[]);await context.close();
  console.log('PASS',engine,phone?'phone':'desktop',fetched?'server pictures':'device pictures');
 }}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});

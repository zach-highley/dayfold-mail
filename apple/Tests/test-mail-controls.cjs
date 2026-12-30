// TEST only. Run the isolated native scripts against the actual mailbox DOM.
// No external requests, account data, or send handlers.
'use strict';
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const engine=require('playwright')[process.env.ENGINE||'webkit'];
const source=readFileSync(join(__dirname,'../Shared/MailControls.swift'),'utf8');
const index=readFileSync(join(__dirname,'../../public/index.html'),'utf8')
  .replace(/<head>[\s\S]*?<\/head>/,'<head></head>').replace(/<script[^>]*><\/script>/g,'')
  .replace(/ src="[^"]*"/g,'');
function script(name){
  const value=source.split('let '+name+' = """\n')[1].split('\n    """')[0];
  return value.replace('\\(availability)',()=>script('availability'));
}
const origin='https://mail.example.test';
(async()=>{
  const browser=await engine.launch();
  try{
    const page=await browser.newPage({serviceWorkers:'block',viewport:{width:1000,height:740}});
    await page.route('**/*',route=>route.request().url()===origin+'/' ?
      route.fulfill({contentType:'text/html',body:index}) : route.abort());
    await page.goto(origin+'/');
    await page.evaluate(({observer,action})=>{
      window.testClicked=[];
      window.webkit={messageHandlers:{dayfoldControls:{postMessage:ids=>{window.testAvailable=ids}}}};
      document.addEventListener('click',e=>{
        testClicked.push(e.target.id);
        e.preventDefault();
      });
      window.testAction=new Function('control','expected',action);
      new Function(observer)();
    },{observer:script('observer'),action:script('action')});
    const activate=async (control,want,expected=origin)=>{
      const result=await page.evaluate(({control,expected})=>{
        testClicked.length=0;
        testAction(control,expected);
        return [...testClicked];
      },{control,expected});
      assert.deepEqual(result,want?[control]:[],control);
    };
    const mailbox=['reply','replyAll','forward','sync','today','compose','commands'];
    for(const control of mailbox)await activate(control,false);
    await activate('settings',true);
    assert.deepEqual(await page.evaluate(()=>testAvailable),['settings']);
    // Stand in for app.js applying a usable snapshot and a complete message.
    await page.evaluate(keys=>{
      for(const key of keys)document.getElementById(key).disabled=false;
    },mailbox);
    for(const control of [...mailbox,'settings'])
      await activate(control,true);
    await activate('sync',false,'https://elsewhere.test');
    await page.evaluate(()=>{
      document.body.classList.add('drawer');
      document.getElementById('replyAll').disabled=true;
      const b=document.createElement('button');b.id='confirm';document.body.append(b);
    });
    assert.equal(await page.evaluate(()=>testAvailable.includes('replyAll')),false);
    await activate('replyAll',false);
    await activate('confirm',false);
    await activate('sync',true);
    assert.equal(await page.evaluate(()=>document.body.classList.contains('drawer')),false);
    await page.evaluate(()=>document.getElementById('dialog').showModal());
    for(const control of ['reply','sync','compose','settings'])await activate(control,false);
    assert.deepEqual(await page.evaluate(()=>testAvailable),[]);
    await page.evaluate(()=>document.getElementById('dialog').close());
    await page.setViewportSize({width:390,height:844});
    await activate('reply',false);
    await activate('sync',true);
    await page.evaluate(()=>document.body.classList.add('reading'));
    await activate('reply',true);
    await page.evaluate(()=>{
      document.body.innerHTML='<form><input type="password"><button id="reply">Sign in</button></form>';
    });
    assert.deepEqual(await page.evaluate(()=>testAvailable),['noMailbox']);
    await activate('reply',false);
    await activate('sync',false);
    console.log('TEST fixed mail commands, disabled controls, editor, mobile and sign-in guards passed');
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});

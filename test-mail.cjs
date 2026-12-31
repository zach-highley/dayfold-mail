'use strict';
// TEST. The HTTP handler runs against in-memory streams and a fake mail transport.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {handler}=require('./http.cjs');
const {mail}=require('./mail.cjs');
const {store}=require('./choices.cjs');

const origin='https://example.test:8443',first='192.0.2.10',second='192.0.2.11';
const id='00000000-0000-4000-8000-000000000001',another='00000000-0000-4000-8000-000000000002';
const body={from:'owner@example.test',to:['person+test@example.test'],cc:['copy@example.test'],
  bcc:['hidden@example.test'],subject:'TEST status',text:'TEST first line\nSecond line 📨'};
const draft={id,rev:0,...body},saved={id,rev:1};
const confirm=token=>({token,confirm:'send-once'});

function fixture(t,{transport={},durable=false,picture}={}){
  const dir=durable?mkdtempSync(join(tmpdir(),'TEST-mail-')):null;
  const file=dir?join(dir,'mail.sqlite'):':memory:';
  const now=Math.floor(Date.now()/1000);
  const account={id:'a'.repeat(32),address:body.from,provider:'TEST'};
  const item={id:'b'.repeat(32),account:account.id,subject:'TEST subject'};
  const data={at:now,indexTime:now,accounts:[account],items:[item]};
  const choices=store(':memory:');
  let app,serve;
  function open(){
    app=mail(file,transport,picture);
    serve=handler({origin,choices,read:()=>data,permitted:p=>[first,second].includes(p),mail:app});
  }
  open();
  t.after(()=>{
    app.close();
    choices.close();
    if(dir)rmSync(dir,{recursive:true,force:true});
  });
  async function call(action,input,peer=first,overrides={}){
    const post=input!==undefined;
    const bytes=post?Buffer.from(JSON.stringify(input)):Buffer.alloc(0);
    // Deliberately split the last Unicode character between chunks where present.
    const cut=bytes.indexOf(Buffer.from('📨'))+2;
    const req=Readable.from(post?[bytes.subarray(0,cut),bytes.subarray(cut)]:[],{objectMode:false});
    Object.assign(req,{url:'/api/'+action,method:post?'POST':'GET',socket:{remoteAddress:peer},
      headers:{host:new URL(origin).host,origin,'x-inbox':'1','content-type':'application/json',...overrides}});
    const res={setHeader(k,v){this[k]=v},writeHead(code){this.status=code},end(s){this.value=s?JSON.parse(s):null}};
    await serve(req,res);
    assert.match(res['Cache-Control'],/no-store/);
    return {status:res.status,value:res.value};
  }
  async function review(input=draft,peer=first){
    const result=await call('save',input,peer);
    assert.equal(result.status,200);
    const checked=await call('review',result.value,peer);
    assert.equal(checked.status,200);
    return checked.value;
  }
  return {call,review,item,data,file,now,reopen(){app.close();open()},
    dispatch:(action,input,at)=>app.dispatch(action,input,data,first,at)};
}

test('TEST drafts sync across devices with revision conflicts and sending disabled',async t=>{
  const {call}=fixture(t);
  assert.deepEqual((await call('inbox')).value.capabilities,{read:false,send:false,drafts:true});
  assert.deepEqual(await call('save',draft),{status:200,value:saved});
  assert.deepEqual((await call('drafts',{},second)).value,[{...draft,...saved,state:'draft'}]);
  assert.equal((await call('save',{...draft,text:'TEST stale'},second)).status,409);
  assert.equal((await call('save',{...draft,rev:1,text:'TEST revision 2'},second)).value.rev,2);
  assert.equal((await call('review',{id,rev:2})).status,403);
  assert.equal((await call('submit',confirm('TEST'))).status,403);
});

test('TEST reviewed envelope requires confirmation on the same device exactly once',async t=>{
  const submitted=[];
  const {call,review}=fixture(t,{transport:{send:async value=>{submitted.push(value);return true}}});
  const checked=await review();
  assert.deepEqual(checked.body,body);
  const claim=confirm(checked.token);
  assert.equal((await call('submit',{token:checked.token})).status,400);
  assert.equal((await call('submit',claim,second)).status,409);
  assert.equal((await call('submit',claim,first,{origin:'https://other.test'})).status,403);
  assert.equal((await call('submit',claim,first,{'x-inbox':''})).status,403);
  assert.deepEqual(submitted,[]);
  assert.deepEqual(await call('submit',claim),{status:200,value:{state:'accepted'}});
  assert.equal((await call('submit',claim)).status,409);
  assert.deepEqual(submitted,[body]);
  assert.deepEqual((await call('drafts',{})).value,[]);
  assert.equal((await call('save',{...draft,rev:1})).status,409);
});

test('TEST expired approval, revised draft or missing sender stops submission',async t=>{
  const send=t.mock.fn(async()=>true);
  const f=fixture(t,{transport:{send}});
  await f.call('save',draft);
  const tokenAt=async at=>(await f.dispatch('review',saved,at)).value.token;
  const expired=await tokenAt(f.now);
  assert.equal((await f.dispatch('submit',confirm(expired),f.now+180)).status,409);
  const old=await tokenAt(f.now+181);
  assert.equal((await f.call('save',{...draft,rev:1,text:'TEST revision 2'},second)).status,200);
  assert.equal((await f.dispatch('submit',confirm(old),f.now+182)).status,409);
  const fresh=await f.call('review',{id,rev:2});
  f.data.accounts=[];
  assert.equal((await f.call('submit',confirm(fresh.value.token))).status,409);
  assert.equal(send.mock.callCount(),0);
});

test('TEST pending claim precedes transport and blocks double click and identical draft',async t=>{
  let finish,started;
  const entered=new Promise(resolve=>{started=resolve});
  const send=t.mock.fn(()=>new Promise(resolve=>{finish=resolve;started()}));
  const {call,review}=fixture(t,{transport:{send}});
  const token=(await review()).token;
  const secondReview=(await call('review',saved,second)).value;
  const duplicate=await review({...draft,id:another});
  const waiting=call('submit',confirm(token));
  await entered;
  try{
    assert.equal((await call('submit',confirm(token))).status,409);
    assert.equal((await call('submit',confirm(secondReview.token),second)).status,409);
    assert.equal((await call('submit',confirm(duplicate.token))).status,409);
    const pending=(await call('drafts',{})).value.find(d=>d.id===id);
    assert.equal(pending.state,'pending');
    assert.equal(send.mock.callCount(),1);
  }finally{finish(true)}
  assert.equal((await waiting).value.state,'accepted');
});

test('TEST uncertain submission is retained once, across restart, with generic errors',async t=>{
  const send=t.mock.fn(async()=>{throw Error('TEST private transport detail')});
  const {call,review,reopen}=fixture(t,{transport:{send},durable:true});
  const {token}=await review();
  assert.deepEqual(await call('submit',confirm(token)),{status:200,value:{state:'unconfirmed'}});
  reopen();
  assert.equal((await call('drafts',{})).value[0].state,'unconfirmed');
  assert.equal((await call('review',saved)).status,409);
  assert.equal((await call('submit',confirm(token))).status,409);
  const copy=await review({...draft,id:another});
  assert.equal((await call('submit',confirm(copy.token))).status,409);
  assert.equal(send.mock.callCount(),1);
});

test('TEST unsent approvals expire on restart and accepted draft content is cleared',async t=>{
  const send=t.mock.fn(async()=>true);
  const {file,call,review,reopen}=fixture(t,{transport:{send},durable:true});
  const pending=await review();
  reopen();
  assert.equal((await call('submit',confirm(pending.token))).status,409);
  const checked=(await call('review',saved)).value;
  assert.equal((await call('submit',confirm(checked.token))).value.state,'accepted');
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    assert.equal(db.prepare('SELECT body FROM drafts WHERE id=?').get(id).body,'');
    assert.equal(db.prepare('SELECT state FROM attempts WHERE id=?').get(id).state,'accepted');
  }finally{db.close()}
  assert.equal(send.mock.callCount(),1);
});

test('TEST partial drafts allowed, incomplete or malformed envelopes cannot proceed',async t=>{
  const send=t.mock.fn(async()=>true);
  const {call}=fixture(t,{transport:{send}});
  for(const change of [{from:'other@example.test'},{subject:'TEST\nBcc: other@example.test'},
    {text:'a'.repeat(100001)},{cc:Array(49).fill('test@example.test')},{rev:-1}]){
    assert.equal((await call('save',{...draft,...change})).status,400);
  }
  let rev=0;
  for(const change of [{subject:''},{text:' '},{to:[],cc:[],bcc:[]},
      {to:['a@example.test,b@example.test']},{to:['COPY@example.test']}]){
    assert.equal((await call('save',{...draft,rev,...change})).status,200);
    assert.equal((await call('review',{id,rev:++rev})).status,400);
  }
  assert.equal(send.mock.callCount(),0);
});

test('TEST message and attachment reads use the selected account and return only requested fields',async t=>{
  const preview={text:'TEST body',replyTo:'recipient@example.test',attachments:[{part:'2.1'}]};
  const file={base64:'VEVTVA==',name:'TEST.txt'};
  const read=t.mock.fn(async()=>({...preview,...file,other:'TEST omitted'}));
  const {item,data,call}=fixture(t,{transport:{read}});
  assert.equal((await call('message',{id:'absent'})).status,404);
  assert.equal((await call('message',{id:item.id,part:'invalid'})).status,400);
  assert.deepEqual((await call('message',{id:item.id})).value,preview);
  assert.deepEqual((await call('message',{id:item.id,part:'2.1'})).value,file);
  assert.deepEqual(read.mock.calls[1].arguments,[data.accounts[0],item,'2.1']);
  data.at-=3601;
  assert.equal((await call('message',{id:item.id})).status,503);
  assert.equal(read.mock.callCount(),2);
});

test('TEST changes to sender identity or permissions invalidate existing approvals',async t=>{
  const send=t.mock.fn(async()=>true);
  const f=fixture(t,{transport:{send}});
  const {token}=await f.review();
  const [a]=f.data.accounts;
  f.data.accounts=[{...a,id:'c'.repeat(32)}];
  assert.equal((await f.call('submit',confirm(token))).status,409);
  f.data.accounts=[a];
  const second=await f.call('review',saved);
  f.data.senders=[];
  assert.equal((await f.call('submit',confirm(second.value.token))).status,409);
  assert.equal((await f.call('review',saved)).status,403);
  f.data.accounts=[];
  assert.deepEqual((await f.call('drafts',{})).value,[]);
  assert.equal(send.mock.callCount(),0);
});

test('TEST visible recipient projection excludes hidden or malformed addresses',async t=>{
  const result={text:'TEST',replyTo:'reply@example.test',to:['person@example.test'],
    cc:['cc@example.test'],bcc:['hidden@example.test']};
  const {call,item}=fixture(t,{transport:{read:async()=>result}});
  const get=async()=>(await call('message',{id:item.id})).value;
  assert.deepEqual(await get(),{text:'TEST',replyTo:result.replyTo,to:result.to,cc:result.cc,attachments:[]});
  result.to.push('not an address');
  assert.deepEqual(await get(),{text:'TEST',replyTo:result.replyTo,attachments:[]});
});

test('TEST sender transport replacement invalidates a review with an identical address',async t=>{
  const send=t.mock.fn(async()=>true);
  const f=fixture(t,{transport:{send}});
  f.data.generation=1;
  const {token}=await f.review();
  f.data.generation++;
  assert.equal((await f.call('submit',confirm(token))).status,409);
  assert.equal(send.mock.callCount(),0);
});
test('TEST sender markup is bounded and pictures need an open message and a fetcher',async t=>{
  let result={text:'TEST',replyTo:'',attachments:[],html:'<p>TEST</p>',cids:{a:'1.2',b:'../x'}};
  const picture=t.mock.fn(async url=>url.endsWith('ok')?'iVBO':undefined),read=async()=>result;
  const {call,item}=fixture(t,{transport:{read},picture});
  assert.equal((await call('inbox')).value.capabilities.pictures,true);
  let body=(await call('message',{id:item.id})).value;
  assert.equal(body.html,'<p>TEST</p>');assert.deepEqual(body.cids,{a:'1.2'});
  result={...result,html:'x'.repeat(1048577)};
  body=(await call('message',{id:item.id})).value;
  assert(!('html' in body)&&!('cids' in body));
  assert.deepEqual((await call('message',{id:item.id,picture:'https://a.example.test/ok'})).value,{base64:'iVBO'});
  assert.equal((await call('message',{id:item.id,picture:'https://a.example.test/no'})).status,404);
  assert.equal((await call('message',{id:'f'.repeat(32),picture:'https://a.example.test/ok'})).status,404);
  assert.equal(picture.mock.callCount(),2);
  const plain=fixture(t,{transport:{read}});
  assert(!('pictures' in (await plain.call('inbox')).value.capabilities));
  assert.equal((await plain.call('message',{id:plain.item.id,picture:'https://a.example.test/ok'})).status,404);
});

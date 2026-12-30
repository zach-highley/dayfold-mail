'use strict';
const {DatabaseSync}=require('node:sqlite');
const {randomUUID}=require('node:crypto');
const {draftFiles}=require('./draft-files.cjs');

const bad={status:400};
const conflict={status:409};
const ok=value=>({status:200,value});
const uuid=s=>typeof s==='string'&&/^[a-f0-9-]{36}$/.test(s);
function validAddress(value){
 if(typeof value!=='string'||value.length>254||value.split('@').length!==2)return false;
 const [local,domain]=value.split('@');
 return local.length<=64&&local.split('.').every(s=>/^[A-Za-z0-9_+'%-]+$/.test(s))
  &&domain.includes('.')&&domain.split('.').every(s=>/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(s));
}
function normalize(draft,accounts,final){
 const {from,to,cc,bcc,subject,text}=draft;
 if(![to,cc,bcc].every(a=>Array.isArray(a)&&a.every(v=>typeof v==='string'&&v.length<=512))
    ||typeof subject!=='string'||subject.length>400||typeof text!=='string'||text.length>100000||
    /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(subject)||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(text)||
    accounts.filter(a=>a.address===from).length!==1)return;
 const recipients=[...to,...cc,...bcc];
 if(recipients.length>50)return;
 if(final&&(!validAddress(from)||!recipients.length||!recipients.every(validAddress)||
   new Set(recipients.map(a=>a.toLowerCase())).size!==recipients.length||
   !text.trim()||!subject.trim()))return;
 return {from,to,cc,bcc,subject,text};
}

// The pending review holds the exact immutable envelope. Commit its claim before
// crossing a process boundary. Unknown outcomes never retry automatically.
function mail(file,transport){
 const db=new DatabaseSync(file);
 db.exec(`PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY,rev INTEGER,updated INTEGER,body TEXT,state TEXT);
 CREATE TABLE IF NOT EXISTS attempts(id TEXT PRIMARY KEY,digest TEXT,at INTEGER,state TEXT);`);
 const pending=new Map();
 const files=draftFiles(db);
 const draft=db.prepare('SELECT * FROM drafts WHERE id=?');
 const save=db.prepare(`INSERT INTO drafts VALUES(?,?,?,?,'draft') ON CONFLICT(id) DO UPDATE SET
 rev=excluded.rev,updated=excluded.updated,body=excluded.body`);
 const claim=db.prepare("UPDATE drafts SET state='pending' WHERE id=? AND rev=? AND state='draft'");
 const recent=db.prepare("SELECT id FROM attempts WHERE digest=? AND at>?");
 const submitted=db.prepare("INSERT INTO attempts VALUES(?,?,?,'pending')");
 const finish=db.prepare("UPDATE attempts SET state=? WHERE id=?");
 const done=db.prepare("UPDATE drafts SET state=?,body=CASE WHEN ?='accepted' THEN '' ELSE body END WHERE id=?");
 const list=db.prepare("SELECT * FROM drafts WHERE state!='accepted' ORDER BY updated DESC");
 const transaction=fn=>{
   db.exec('BEGIN IMMEDIATE');
   try {const r=fn();db.exec('COMMIT');return r}
   catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e}
 };
 let reads=0,sends=0,changing=false;
 function beginChange(){
  if(sends||changing)return false;
  pending.clear();changing=true;
  return true;
 }
 function endChange(){pending.clear();changing=false}
 async function dispatch(action,input,snapshot,peer,now){
  if(!input||typeof input!=='object'||Array.isArray(input))return bad;
  const {id,rev}=input;
  if(action==='message'){
    const item=snapshot.items.find(r=>r.id===id);
    if(!item||!transport.read)return {status:404};
    const account=snapshot.accounts.find(a=>a.id===item.account);
    const part=input.part||'';
    if(!account||typeof part!=='string'||(part&&!/^\d+(\.\d+)*$/.test(part)))return bad;
    if(reads>=4)return {status:429};
    reads++;
    try {
      const result=await transport.read(account,item,part);
      if(part)return ok({base64:result.base64,name:result.name});
      const body={text:result.text,replyTo:result.replyTo,attachments:result.attachments||[]};
      if(Array.isArray(result.blocks)&&result.blocks.length&&result.blocks.length<=2048)body.blocks=result.blocks;
      const complete=[result.to,result.cc].every(list=>Array.isArray(list)&&list.every(validAddress));
      if(complete&&result.to.length+result.cc.length<=49){
        body.to=result.to;
        body.cc=result.cc;
      }
      return ok(body);
    }finally{reads--}
  }
  if(action==='drafts')return ok(list.all().map(r=>({...JSON.parse(r.body),id:r.id,rev:r.rev,state:r.state})).filter(d=>snapshot.accounts.some(a=>a.address===d.from)));
  if(action==='draftFile'){
    if(!uuid(id)||!Number.isSafeInteger(rev)||!uuid(input.file))return bad;
    const r=draft.get(id);
    if(!r||r.rev!==rev||r.state!=='draft')return conflict;
    const stored=JSON.parse(r.body);
    if(!snapshot.accounts.some(a=>a.address===stored.from))return {status:404};
    const file=files.file(id,stored,input.file);
    return file?ok(file):{status:404};
  }
  if(action==='save'){
    const body=normalize(input,snapshot.accounts,false);
    if(!body||!uuid(id)||!Number.isSafeInteger(rev)||rev<0)return bad;
    return transaction(()=>{
      const prior=draft.get(id);
      if((prior?.rev??0)!==rev||(prior&&prior.state!=='draft'))return conflict;
      const result=files.prepare(input,prior?JSON.parse(prior.body):{},body,snapshot);
      if(!result)return bad;
      save.run(id,rev+1,now,JSON.stringify(body));
      return ok({id,rev:rev+1,...result});
    });
  }
  if(!transport.send)return {status:403};
  if(changing)return conflict;
  for(const [token,entry] of pending)if(entry.expires<=now)pending.delete(token);
  if(action==='review'){
    if(!uuid(id)||!Number.isInteger(rev)||pending.size>=64)return bad;
    const r=draft.get(id);
    if(!r||r.rev!==rev||r.state!=='draft')return conflict;
    const stored=JSON.parse(r.body);
    const body=normalize(stored,snapshot.accounts,true);
    if(!body)return bad;
    const proof=files.inspect(id,stored,body,snapshot);
    if(!proof)return conflict;
    const token=randomUUID();
    const sender=snapshot.accounts.find(a=>a.address===body.from).id;
    if(snapshot.senders&&!snapshot.senders.includes(sender))return {status:403};
    pending.set(token,{peer,id,rev,sender,route:snapshot.generation,...proof,expires:now+180});
    return ok({token,body:structuredClone(body)});
  }
  if(action!=='submit'||input.confirm!=='send-once')return bad;
  const entry=pending.get(input.token);
  if(!entry||peer!==entry.peer)return conflict;
  pending.delete(input.token);
  if(entry.route!==snapshot.generation||!normalize(entry.body,snapshot.accounts,true)||!snapshot.accounts.some(a=>a.id===entry.sender&&a.address===entry.body.from)||
    (snapshot.senders&&!snapshot.senders.includes(entry.sender)))return conflict;
  const reserved=transaction(()=>{
    const r=draft.get(entry.id);
    if(!r||r.state!=='draft'||r.rev!==entry.rev)return;
    const wire=files.wire(entry,snapshot);
    if(!wire||recent.get(wire.digest,now-600)||!claim.run(entry.id,entry.rev).changes)return;
    submitted.run(entry.id,wire.digest,now);
    return wire.message;
  });
  if(!reserved)return conflict;
  let state='unconfirmed';
  sends++;
  try{if(await transport.send(reserved,entry.sender)===true)state='accepted'}catch{}
  finally{sends--}
  transaction(()=>{
    finish.run(state,entry.id);
    done.run(state,state,entry.id);
    if(state==='accepted')files.accepted(entry.id);
  });
  return ok({state});
 }
 return {dispatch,beginChange,endChange,invalidate:()=>pending.clear(),close:()=>db.close(),capabilities:{read:!!transport.read,send:!!transport.send,drafts:true}};
}
module.exports={mail,normalize};

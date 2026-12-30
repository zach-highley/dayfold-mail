'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const {connector}=require('./connector.cjs');
const {validate}=require('./snapshot.cjs');
const {store}=require('./choices.cjs');
const {mail}=require('./mail.cjs');
const {assistant}=require('./assistant.cjs');
const {handler}=require('./http.cjs');

function workspace(root) {
  fs.mkdirSync(root,{mode:0o700,recursive:true});
  const stat=fs.lstatSync(root);
  if(!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0)
    throw Error('Choose a private state directory');
  return name=>path.join(root,name);
}

function project(raw){
  const snapshot=validate(raw);
  const accounts=new Set(snapshot.accounts.map(a=>a.id));
  if(!Array.isArray(raw.senders)||!raw.senders.every(id=>accounts.has(id)))throw Error('Invalid permissions');
  return {...snapshot,senders:[...raw.senders]};
}

async function start(link,root,port=8811){
  const file=workspace(root);
  const choices=store(file('choices.sqlite'));
  const client=mail(file('mail.sqlite'),link);
  const agent=assistant(file('settings.sqlite'),choices);
  let current,timer,server,closed=false;
  function close(){
    if(closed)return;
    closed=true;
    clearTimeout(timer);
    server?.close();
    server?.closeAllConnections();
    link.close();agent.close();client.close();choices.close();
  }
  async function refresh(){
    const snapshot=project(await link.sync());
    if(closed)return;
    if(current&&current.accounts.map(a=>a.id).sort().join()!==snapshot.accounts.map(a=>a.id).sort().join())
      throw Error('Account set changed');
    const temp=file('snapshot.new');
    const fd=fs.openSync(temp,fs.constants.O_CREAT|fs.constants.O_TRUNC|fs.constants.O_NOFOLLOW|fs.constants.O_WRONLY,0o600);
    try {fs.writeFileSync(fd,JSON.stringify(snapshot));fs.fsyncSync(fd)}
    finally {fs.closeSync(fd)}
    fs.renameSync(temp,file('inbox.json'));
    current=snapshot;
    agent.tick(snapshot,Math.floor(Date.now()/1000));
  }
  function schedule(){
    if(closed)return;
    timer=setTimeout(async()=>{
      try{await refresh()}
      catch{console.error('Refresh failed. Check your account connections.')}
      schedule();
    },120000);
  }
  try{
    // Connect in the foreground before opening a listener. Never boot from an old cache.
    await refresh();
    let serve;
    server=http.createServer((req,res)=>serve(req,res));
    server.requestTimeout=15000;
    await new Promise((resolve,reject)=>{
      server.once('error',reject);
      server.listen(port,'127.0.0.1',resolve);
    });
    const origin='http://127.0.0.1:'+server.address().port;
    serve=handler({permitted:ip=>ip==='127.0.0.1',origin,read:()=>current,
      choices,mail:client,assistant:agent});
    schedule();
    return {origin,close,refresh};
  }catch(error){close();throw error}
}

if(require.main===module){
  process.umask(0o077);
  const root=path.join(os.homedir(),'.local/state/dayfold-mail');
  const run=async()=>{
    workspace(root);
    const link=connector();
    let service;
    const stop=()=>{if(service)service.close();else link.close();process.exit(0)};
    process.once('SIGINT',stop);process.once('SIGTERM',stop);
    service=await start(link,root);
    console.log('Open '+service.origin+' on this computer. Press Ctrl+C to stop.');
  };
  run().catch(()=>{console.error('Startup failed. Check the foreground terminal, provider setup, private state directory and port 8811.');process.exitCode=1});
}
module.exports={start};

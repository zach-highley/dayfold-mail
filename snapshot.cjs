'use strict';
const fs=require('node:fs');

function requireField(ok) {
  if (!ok) throw Error('Invalid snapshot');
}
function string(value,max=640) {
  requireField(typeof value==='string'&&value.length<=max);
  return value;
}
function id(value) {
  requireField(/^[a-f0-9]{32}$/.test(string(value,32)));
  return value;
}
function timestamp(value) {
  requireField(Number.isSafeInteger(value)&&value>0&&value<1e11);
  return value;
}

// Project the transport schema explicitly. Unknown fields never travel to the browser.
function validate(source) {
  const at=timestamp(source.at),indexTime=timestamp(source.indexTime);
  requireField(Array.isArray(source.accounts)&&source.accounts.length>0&&indexTime<=at+120);
  const accounts=source.accounts.map(a=>({
    id:id(a.id),address:string(a.address),provider:string(a.provider,64)
  }));
  const allowed=new Set(accounts.map(a=>a.id)),seen=new Set();
  requireField(allowed.size===accounts.length&&Array.isArray(source.items));
  const items=source.items.map(r=>{
    requireField(allowed.has(r.account)&&!seen.has(r.id));
    seen.add(r.id);
    const item={id:id(r.id),account:r.account,time:timestamp(r.time),
      name:string(r.name,1280),sender:string(r.sender,1280),subject:string(r.subject,1280),
      snippet:string(r.snippet,1280),reason:string(r.reason,32),header:string(r.header,710)};
    for(const field of ['unread','flagged','important','priority','old','routine']) {
      requireField(typeof r[field]==='boolean');
      item[field]=r[field];
    }
    // Older snapshots and transports without reminder support omit this bit.
    if(Object.hasOwn(r,'protected')) {
      requireField(typeof r.protected==='boolean'&&!(r.protected&&item.routine));
      item.protected=r.protected;
    }
    requireField(!item.header||/^[^\s<>@]+@[^\s<>@]+$/.test(item.header));
    requireField(!item.routine||(item.old&&!item.unread&&!item.priority&&!item.flagged&&!item.important));
    return item;
  });
  return {at,indexTime,accounts,items};
}

// Collectors always replace a complete file. Recheck file identity on every request.
function snapshotReader(file) {
  let key,cached;
  return ()=>{
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try {
      const stat=fs.fstatSync(fd,{bigint:true});
      requireField(stat.isFile()&&stat.uid===BigInt(process.getuid())&&
        !(stat.mode&0o077n)&&stat.size<=64000000n);
      const version=[stat.dev,stat.ino,stat.mtimeNs,stat.size].join(':');
      if(key!==version){
        cached=validate(JSON.parse(fs.readFileSync(fd,'utf8')));
        key=version;
      }
      return cached;
    } finally {fs.closeSync(fd)}
  };
}
module.exports={validate,snapshotReader};

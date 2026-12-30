'use strict';
const {flagReason}=require('./auto-flag.cjs');

const reasons=Object.freeze(['security','payment','deadline','travel']);
const identifier=id=>typeof id==='string'&&/^[0-9a-f]{32}$/.test(id);

function validChange(input){
  return !!input&&typeof input==='object'&&!Array.isArray(input)&&
    Object.keys(input).length===2&&Object.hasOwn(input,'enabled')&&Object.hasOwn(input,'revision')&&
    typeof input.enabled==='boolean'&&Number.isSafeInteger(input.revision)&&input.revision>=0&&
    input.revision<Number.MAX_SAFE_INTEGER;
}

// A provider's Important label alone never creates a flag. Only consider
// previously untouched messages with a unique identity in their own account.
function candidates(snapshot,touched,now){
  if(!Array.isArray(snapshot?.items)||!Array.isArray(snapshot.accounts)||!(touched instanceof Set))return [];
  const accounts=new Set(snapshot.accounts.map(a=>a?.id));
  if(accounts.size!==snapshot.accounts.length||![...accounts].every(identifier))return [];
  const ids=new Set(),seen=new Set(),duplicates=new Set();
  const key=r=>r.account+' '+r.header.trim().toLowerCase();
  for(const r of snapshot.items){
    if(!identifier(r?.id)||ids.has(r.id)||!accounts.has(r.account)||typeof r.header!=='string')return [];
    ids.add(r.id);
    const identity=key(r);
    if(seen.has(identity))duplicates.add(identity);
    seen.add(identity);
  }
  const found=[];
  for(const r of snapshot.items){
    if(touched.has(r.id)||duplicates.has(key(r)))continue;
    const reason=flagReason(r,now);
    if(reasons.includes(reason))found.push({id:r.id,reason,time:r.time});
  }
  return found.sort((a,b)=>b.time-a.time||a.id.localeCompare(b.id)).slice(0,20)
    .map(({id,reason})=>({id,reason}));
}

module.exports={reasons,validChange,candidates};

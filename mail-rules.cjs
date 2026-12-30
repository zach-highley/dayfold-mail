'use strict';
// Pure rules shared by the mail transports. No filesystem or provider access.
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

function validName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 360 &&
    [...name].length <= 180 && !/^[\s.]|[\s.]$|[\\/:\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\ud800-\udfff]/u.test(name);
}
function validType(type) {
  return typeof type === 'string' && /^[a-zA-Z0-9.+_-]{1,64}\/[a-zA-Z0-9.+_-]{1,64}$/.test(type) &&
    !/^(?:multipart|message)\//i.test(type);
}
function replyTarget(snapshot, body) {
  if (typeof body.replyId !== 'string' || !/^[0-9a-f]{32}$/.test(body.replyId)) return;
  const row = snapshot.items.find(r => r.id === body.replyId);
  if (!row?.header || !row.subject || !snapshot.accounts.some(a => a.id === row.account && a.address === body.from)) return;
  if (body.subject !== row.subject && body.subject !== 'Re: ' + row.subject) return;
  return row.header;
}

function validRequest(change,valid,now,undo) {
  if(!change||typeof change!=='object'||Array.isArray(change))return false;
  const fields=undo?['id','rev']:['id','rev','star','later','done'];
  if(!undo&&Object.hasOwn(change,'keep')){
    if(typeof change.keep!=='boolean')return false;
    fields.push('keep');
  }
  if(Object.keys(change).length!==fields.length||!fields.every(k=>Object.hasOwn(change,k)))return false;
  const {id,rev,star,later,done}=change;
  if(typeof id!=='string'||!/^[0-9a-f]{32}$/.test(id)||!valid.has(id)||
     !Number.isSafeInteger(now)||now<0||
     !Number.isSafeInteger(rev)||rev<0||rev===Number.MAX_SAFE_INTEGER)return false;
  // An elapsed reminder still identifies a returning message, and can be restored.
  return undo||(typeof star==='boolean'&&typeof done==='boolean'&&
    Number.isSafeInteger(later)&&later>=0&&later<=now+366*86400&&!(done&&later));
}

module.exports={validAddress,normalize,validName,validType,replyTarget,validRequest};

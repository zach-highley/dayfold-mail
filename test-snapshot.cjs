'use strict';
const {validate,snapshotReader}=require('./snapshot.cjs');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict');
const account='1'.repeat(32);
const item={id:'2'.repeat(32),account,name:'TEST',sender:'test@example.test',subject:'TEST',header:'',
  time:100,snippet:'TEST',reason:'',unread:false,flagged:false,important:false,priority:false,old:true,routine:true};
const snapshot={at:100,indexTime:99,items:[item],accounts:[{id:account,address:'a@example.test',provider:'TEST'}]};
assert.deepEqual(validate({...snapshot,private:'no',items:[{...item,other:'no'}]}),snapshot);
for (const patch of [{unread:true},{priority:true},{important:true},{flagged:true},{old:false},
    {account:'3'.repeat(32)},{id:'invalid'},{header:'A\nB@example.test'},{time:0}]) {
  assert.throws(()=>validate({...snapshot,items:[{...item,...patch}]}));
}
assert.throws(()=>validate({...snapshot,items:[item,item]}));
const root=fs.mkdtempSync(path.join(os.tmpdir(),'test-dayfold-'));
try{
 const file=path.join(root,'test.json'), read=snapshotReader(file);
 fs.writeFileSync(file,JSON.stringify(snapshot),{mode:0o600});
 assert.deepEqual(read(),snapshot);
 fs.chmodSync(file,0o644);
 assert.throws(read);
 fs.writeFileSync(file+'.new',JSON.stringify({...snapshot,items:[]}),{mode:0o600});
 fs.renameSync(file+'.new',file);
 assert.equal(read().items.length,0);
 fs.unlinkSync(file);
 assert.throws(read);
}finally{fs.rmSync(root,{recursive:true,force:true})}
console.log('TEST snapshot projection, privacy, scope, replacement and safeguards passed');

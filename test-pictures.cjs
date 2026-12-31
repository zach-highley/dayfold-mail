'use strict';
// TEST. No network. Address rules and one simulated HTTPS transport.
const test=require('node:test'),assert=require('node:assert/strict');
const dns=require('node:dns'),{EventEmitter}=require('node:events');
const {pictures,target,isPublic,lookup}=require('./pictures.cjs');
const png=Buffer.from('89504e470d0a1a0a00000000','hex');
test('TEST only public addresses pass',()=>{
 for(const a of ['10.0.0.1','100.100.1.1','127.0.0.1','169.254.169.254','192.168.1.1','172.20.0.1','0.0.0.0','224.0.0.1',
  '::1','::ffff:10.0.0.1','::ffff:8.8.8.8','fd7a:115c:a1e0::1','fe80::1','64:ff9b::a00:1','2002:a00:1::','2001:2::1','x',''])assert(!isPublic(a),a);
 for(const a of ['8.8.8.8','2606:4700::1111'])assert(isPublic(a),a);
});
test('TEST only plain HTTPS hosts pass',()=>{
 for(const a of ['http://a.example.com/x','https://a.example.com:8443/x','https://u:p@a.example.com/','https://127.0.0.1/','https://[::1]/',
  'https://0x7f000001/','https://2130706433/','https://linux-brain.tail1.ts.net/','https://router.local/','https://localhost/','file:///etc/passwd',
  'https://a.example.com/a b','x',null,'https://a.example.com/'+'a'.repeat(8200)])assert(!target(a),String(a));
 assert(target('https://a.example.com/x?y=1'));
});
test('TEST one private answer rejects the host',async t=>{
 let found=[{address:'8.8.8.8',family:4},{address:'10.0.0.2',family:4}];
 t.mock.method(dns,'lookup',(host,options,done)=>done(null,found));
 const ask=()=>new Promise(r=>lookup('a.example.com',{all:true},(e,v)=>r(e?'no':v)));
 assert.equal(await ask(),'no');
 found=[found[0]];assert.deepEqual(await ask(),found);
 found=[];assert.equal(await ask(),'no');
});
test('TEST redirects are rechecked and only raster data returns',async()=>{
 const seen=[],answers={
  'https://a.example.com/ok':[200,{},png],'https://a.example.com/hop':[302,{location:'/ok'}],
  'https://a.example.com/in':[302,{location:'https://127.0.0.1/ok'}],'https://a.example.com/down':[302,{location:'http://a.example.com/ok'}],
  'https://a.example.com/loop':[302,{location:'/loop'}],'https://a.example.com/svg':[200,{},Buffer.from('<svg xmlns="x"/>')],
  'https://a.example.com/huge':[200,{'content-length':'99999999'},png],'https://a.example.com/gone':[404,{},png]};
 const request=(url,options,done)=>{
  seen.push(url.href);assert.equal(options.lookup,lookup);
  assert(!Object.keys(options.headers).some(k=>/cookie|referer|authorization/i.test(k)));
  const req=new EventEmitter();
  req.end=()=>{const [statusCode,headers,body]=answers[url.href],res=new EventEmitter();
   Object.assign(res,{statusCode,headers,destroy(){}});done(res);
   setImmediate(()=>{if(body)res.emit('data',body);res.emit('end')})};
  return req;
 };
 const get=pictures(request),at=p=>get('https://a.example.com/'+p);
 assert.equal(await at('ok'),png.toString('base64'));assert.equal(await at('hop'),png.toString('base64'));
 for(const p of ['in','down','loop','svg','huge','gone'])assert.equal(await at(p),undefined,p);
 assert(seen.every(u=>u.startsWith('https://a.example.com/')));
 assert.equal((await Promise.all(Array.from({length:30},()=>at('ok')))).filter(Boolean).length,30);
});

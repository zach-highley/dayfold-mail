'use strict';
// Fetch one sender picture for an open message. The sender sees this server,
// never the reading device. Public HTTPS hosts and raster data only.
const https=require('node:https');
const dns=require('node:dns');
const {BlockList,isIP}=require('node:net');

const LIMIT=6*1024*1024,WAIT=12000,ACTIVE=8,QUEUE=160;
const closed=new BlockList();
for(const [net,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
 ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],
 ['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]])closed.addSubnet(net,bits,'ipv4');
for(const [net,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])closed.addSubnet(net,bits,'ipv6');
const global6=new BlockList();global6.addSubnet('2000::',3,'ipv6');
function isPublic(address){
 const kind=isIP(address);
 if(kind===4)return !closed.check(address,'ipv4');
 return kind===6&&global6.check(address,'ipv6')&&!closed.check(address,'ipv6');
}
function target(value,base){
 if(typeof value!=='string'||value.length>8192||/[\x00-\x20\x7f\\]/.test(value))return;
 let url;
 try{url=new URL(value,base)}catch{return}
 const host=url.hostname.replace(/\.$/,'');
 if(url.protocol!=='https:'||url.port||url.username||url.password||
  !/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.[a-z][a-z0-9-]*[a-z0-9]$/.test(host)||
  /(?:^|\.)(?:localhost|local|home|internal|lan|invalid|onion|ts\.net|arpa)$/.test(host))return;
 return url;
}
// Every address must be public. The socket then uses only that checked list.
function lookup(host,options,done){
 dns.lookup(host,{all:true,verbatim:true},(error,found)=>{
  if(!error&&(!found.length||found.some(a=>!isPublic(a.address))))error=Error('address');
  if(error)return done(error);
  if(options.all)return done(null,found);
  done(null,found[0].address,found[0].family);
 });
}
function raster(data){
 const head=data.subarray(0,12).toString('latin1');
 return head.startsWith('\x89PNG\r\n\x1a\n')||head.startsWith('\xff\xd8\xff')||/^GIF8[79]a/.test(head)||
  /^RIFF[\s\S]{4}WEBP/.test(head);
}
function get(url,signal,request){
 return new Promise((resolve,reject)=>{
  const req=request(url,{lookup,signal,agent:false,headers:{Accept:'image/png,image/jpeg,image/gif,image/webp',
   'Accept-Encoding':'identity','User-Agent':'Mozilla/5.0'}},res=>{
   const next=[301,302,303,307,308].includes(res.statusCode)&&res.headers.location;
   if(next){res.destroy();return resolve({next})}
   if(res.statusCode!==200||Number(res.headers['content-length'])>LIMIT){res.destroy();return reject(Error('response'))}
   const parts=[];let size=0;
   res.on('data',chunk=>{
    size+=chunk.length;
    if(size>LIMIT){res.destroy();return reject(Error('size'))}
    parts.push(chunk);
   });
   res.on('end',()=>resolve({data:Buffer.concat(parts)}));
   res.on('error',reject);
   res.on('aborted',()=>reject(Error('aborted')));
  });
  req.on('error',reject);
  req.end();
 });
}
function pictures(request=https.request){
 let active=0;const waiting=[];
 async function load(address){
  const signal=AbortSignal.timeout(WAIT);
  let url=target(address);
  for(let hop=0;url&&hop<4;hop++){
   const {next,data}=await get(url,signal,request);
   if(data)return raster(data)?data.toString('base64'):undefined;
   url=target(next,url);
  }
 }
 return async address=>{
  if(!target(address))return;
  if(active>=ACTIVE){
   if(waiting.length>=QUEUE)return;
   await new Promise(run=>waiting.push(run));
  }else active++;
  try{return await load(address)}catch{}
  finally{const run=waiting.shift();if(run)run();else active--}
 };
}
module.exports={pictures,target,isPublic,lookup};

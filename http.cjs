'use strict';
const fs=require('node:fs'), path=require('node:path');
const {snapshotReader}=require('./snapshot.cjs');
const fileTypes={'/':'text/html','/search.js':'text/javascript','/app.js':'text/javascript','/client.js':'text/javascript','/compose.js':'text/javascript','/style.css':'text/css',
  '/terminal.css':'text/css','/paper.css':'text/css','/icon.svg':'image/svg+xml','/icon.png':'image/png','/manifest.webmanifest':'application/manifest+json'};
function handler({permitted,read,choices,origin,mail,assistant}) {
  const authority=new URL(origin).host;
  return async(req,res)=>{
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; img-src 'self'; connect-src 'self'");
    const end=(code,body='',type='application/json')=>{
      res.writeHead(code,{'Content-Type':type});res.end(body);
    };
    const current=()=>{
      const snapshot=read(),age=Date.now()/1000-snapshot.at;
      if(!(age>=-60&&age<86400))throw Error('expired');
      return {...snapshot,version:snapshot.at+'-'+choices.version()};
    };
    try {
      if((req.url!=='/'&&req.headers['sec-fetch-site']&&!['same-origin','none'].includes(req.headers['sec-fetch-site']))||
        !permitted(req.socket.remoteAddress)||req.headers.host!==authority||
        (req.headers.origin&&req.headers.origin!==origin))return end(403);
      if(req.method==='GET'&&Object.hasOwn(fileTypes,req.url)){
        const file=req.url==='/'?'index.html':req.url.slice(1);
        return end(200,fs.readFileSync(path.join(__dirname,'public',file)),fileTypes[req.url]);
      }
      if(req.method==='GET'&&req.url==='/api/status'){
        const {items,accounts,at,version}=current();
        return end(200,JSON.stringify({accounts:accounts.length,total:items.length,at,version}));
      }
      if(req.headers['x-inbox']!=='1')return end(403);
      if(req.method==='GET'&&req.url==='/api/inbox'){
        const snapshot=current(),ids=new Set(snapshot.items.map(m=>m.id));
        return end(200,JSON.stringify({...snapshot,capabilities:mail?.capabilities,choices:choices.list(ids)}));
      }
      if(req.method==='POST'){
        const action=req.url.slice(5);
        const agent=assistant&&['preferences','settings','suggest','brief','history'].includes(action);
        const client=mail&&['message','drafts','save','review','submit'].includes(action);
        if(!req.url.startsWith('/api/')||(!agent&&!client&&!['choice','undo'].includes(action)))return end(404);
        if(req.headers.origin!==origin||req.headers['content-type']!=='application/json')return end(403);
        let data='';req.setEncoding?.('utf8');
        for await (const chunk of req){data+=chunk;if(data.length>(action==='save'?1100000:1024))return end(413)}
        const snapshot=current();
        if(Date.now()/1000-snapshot.at>3600)return end(503);
        const ids=new Set(snapshot.items.map(m=>m.id));
        let payload;
        try { payload=JSON.parse(data) } catch { return end(400) }
        if(client||agent){
          const result=await (agent?assistant:mail).dispatch(action,payload,snapshot,req.socket.remoteAddress,Math.floor(Date.now()/1000));
          return end(result.status,JSON.stringify(result.value??{}));
        }
        return end(choices[action==='undo'?'undo':'set'](payload,ids,Math.floor(Date.now()/1000)),'{}');
      }
      end(404);
    }catch{end(503)}
  };
}
module.exports={handler,snapshotReader};

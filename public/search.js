// AND terms and quoted phrases. No regular expressions or user code run on mail.
'use strict';
const categories={warm:'Warm & Fuzzy',support:'Business Support',sponsor:'Sponsorships',
 finance:'Finance',travel:'Travel',updates:'News & Alerts',personal:'Personal',other:'Other'};
function categoryFor(r){return Object.hasOwn(categories,r.category)?r.category:'other'}
function queryTerms(input){
 return input.toLowerCase().match(/(?:[^\s"]+|"[^"]*")+/g)||[];
}
function unreadQuery(input){
 return queryTerms(input).some(term=>['is:unread','-is:read'].includes(term.replaceAll('"','')));
}
function compileQuery(input,context) {
 const terms=queryTerms(input);
 const tests=terms.map(term=>{
  const inverse=term.startsWith('-')&&term.length>1;
  const raw=term.slice(inverse?1:0).replaceAll('"','');
  const i=raw.indexOf(':'),key=i>0?raw.slice(0,i):'',value=raw.slice(i+1);
  let test=row=>row.search.includes(raw);
  if(value){
   switch(key){
    case 'from':test=r=>(r.name+' '+r.sender).toLowerCase().includes(value);break;
    case 'subject':test=r=>r.subject.toLowerCase().includes(value);break;
    case 'trip':test=r=>[r.trip?.place,r.trip?.year].join(' ').toLowerCase().includes(value);break;
    case 'kind':test=r=>r.subfilter===value;break;
    case 'account':test=r=>context.address(r).toLowerCase().includes(value);break;
    case 'category':
    case 'filter':test=r=>categoryFor(r)===value||categories[categoryFor(r)].toLowerCase()===value;break;
    case 'is':{
     const filters={unread:r=>r.unread,read:r=>!r.unread,flagged:context.flagged,pinned:context.flagged,returned:context.due,
       focus:r=>context.inbox(r)&&context.focus(r),inbox:context.inbox,later:context.later,done:r=>r.done,archived:r=>r.done,reply:r=>r.needsReply,
       'auto-flagged':r=>r.star&&!!r.autoFlag,
       important:r=>r.important,old:r=>r.old,routine:context.cleanup||((r)=>r.routine)};
     if(Object.hasOwn(filters,value))test=filters[value];break;
    }
    case 'before':
    case 'after':{
     if(/^\d{4}-\d\d-\d\d$/.test(value)){
      const start=new Date(value+'T00:00:00').getTime()/1000;
      if(Number.isFinite(start))test=key==='before'?r=>r.time<start:r=>r.time>=start;
     }
     break;
    }
   }
  }
  return row=>!!test(row)!==inverse;
 });
 return row=>tests.every(test=>test(row));
}
if(typeof module==='object')module.exports={compileQuery,unreadQuery};

'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {compileQuery,unreadQuery}=require('./public/search.js');
test('TEST quoted filters, account scope, negation, dates, unknown terms',()=>{
 const row={name:'First Last',sender:'one@example.test',subject:'TEST Monday hello',
   search:'first last one@example.test test monday hello',time:+new Date('2025-05-01T12:00:00')/1000,unread:true};
 const check=term=>compileQuery(term,{address:()=> 'Home@Example.test',inbox:()=>true,focus:()=>true})(row);
 for(const q of ['from:"First Last" is:unread','account:HOME -is:read','after:2025-05-01 before:2025-05-02',
    'subject:"monday hello" -from:other','is:focus test','one@example.test']) assert(check(q));
 for(const q of ['is:read','subject:last','from:unknown','account:work','before:2025-05-01','is:constructor'])assert(!check(q));
});
test('TEST named filters, merged flags, previous pin queries, and automatic fallback',()=>{
 const row={category:'warm',flagged:true,search:''};
 const check=q=>compileQuery(q,{flagged:r=>r.flagged||r.star})(row);
 for(const term of ['is:flagged','is:pinned','category:warm','filter:"Warm & Fuzzy" -category:sponsor'])assert(check(term));
 for(const term of ['category:constructor','category:other','category:support','-is:flagged'])assert(!check(term));
 row.flagged=false;row.star=true;row.category='support';
 assert(check('category:"Business Support" is:flagged'));
 delete row.category;
 assert(check('category:other'));
});

test('TEST every unread-only query gets the same automatic read protection',()=>{
 for(const q of ['-is:read','is:UNREAD','category:news -is:"read"','"is:unread"'])assert.equal(unreadQuery(q),true);
 for(const q of ['is:read','is:archived','-is:unread','subject:"is:unread"',''])assert.equal(unreadQuery(q),false);
});

'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {tripFor} = require('./trips.cjs');
const {project, categories} = require('./categories.cjs');
const {keepInInbox} = require('./public/inbox-policy.js');

const base = {id:'a'.repeat(32), account:'b'.repeat(32), sender:'writer@example.test',
  priority:false, important:false, reason:'', flagged:false, star:false, later:0, done:false,
  rev:0, routine:false, time:1767292000};
const categorize = (subject, snippet = '', extra = {}) =>
  project([{...base, subject, snippet, ...extra}], [], [])[0];

test('TEST destinations and years use itinerary evidence, never the arrival time of mail', () => {
 for (const [place, year, subject, snippet = ''] of [
  ['Morocco', 2027, 'Trip to Morocco · 2027'],
  ['Morocco', 2027, 'Reservation confirmed in Morocco - 2027'],
  ['Morocco', 2028, 'Flight from LHR → RAK', 'Check-in: 2028-06-12'],
  ['Morocco', null, 'Hotel reservation in Agadir', 'Booked on August 2, 2024'],
  ['Morocco', null, 'Flight to Morocco number 2027'],
  ['Morocco', 2026, 'Marrakesh itinerary, May 2026'],
  ['London', 2027, 'Flight to London', 'Booked on Dec 30, 2026. Departure January 3, 2027.'],
  ['London', 2027, 'Your flight from New York to London', 'Depart: 13 Mar 2027'],
  ['London', 2028, 'Flight to Heathrow · 2028'],
  ['New York', 2027, 'Your flight LHR to JFK, 2027-06-12'],
  ['Paris', 2027, 'Train ticket: London to Paris on Feb 8 2027'],
  ['Paris', 2027, 'Flight to Paris', 'Purchased on January 1, 2023, depart March 2, 2027'],
  ['Iceland', 2026, 'Trip to Iceland - March 2026'],
  ['', 2027, 'Flight to London and stay in Morocco, May 2027'],
  ['', null, 'Reservation confirmed', 'For your records.'],
  ['London', null, 'Trip to London', 'Departure: 12/31/2026. Arrival: 01/01/2027.'],
 ]) {
  const result=categorize(subject,snippet);
  assert.equal(result.category,'travel',subject);
  assert.deepEqual(result.trip, {place,year}, subject);
  assert.deepEqual(tripFor({subject,snippet}),result.trip);
 }
});

test('TEST clear service and financial events outrank vague hints and suggestions', () => {
 for(const [category,subfilter,subject,snippet,extra] of [
  ['updates','developer','An invitation to test TEST App','View in TestFlight',{reason:'P',name:'Person via TestFlight'}],
  ['updates','developer','You have been invited','', {sender:'testflight@apple.com'}],
  ['updates','developer','Build failed on main'],
  ['updates','service','Password change confirmation'],
  ['updates','offers','Save 20% on your trip to London!','Unsubscribe'],
  ['finance','purchases','Order confirmed'],
  ['finance','refunds','Refund processed'],
  ['finance','bills','Upcoming payment'],
  ['finance','statements','Your monthly statement'],
  ['finance','receipts','Paid invoice'],
  ['personal','','How have you been?', 'Would you mind sharing the picture?'],
  ['warm','','A note of thanks','Your work changed my life.'],
  ['support','','Payment issue','I cannot access my subscription. Can you help?'],
 ]) {
  const result=categorize(subject,snippet,extra);
  assert.deepEqual([result.category,result.subfilter],[category,subfilter],subject);
  assert.ok(!Object.hasOwn(result,'trip'));
 }
 const mail=categorize('View in TestFlight');
 assert.equal(project([mail],[],[{id:base.id,prediction:'sponsor'}])[0].category,'updates');
 assert.equal(project([mail],[],[{id:base.id,manual:'sponsor'}])[0].category,'sponsor');
 assert.notEqual(categorize('A note of thanks','Can you review the proof?').category,'warm');
});

test('TEST critical messages never skip Inbox even if the user files them under other filters',()=>{
 for(const subject of ['Deployment failed','Upcoming payment','Password change confirmation','Gate change',
                        'Your flight to London was cancelled', 'Please confirm the booking']) {
  const result=categorize(subject);
  for(const category of ['updates','personal','travel','finance']){
   const [row]=project([result],[],[{id:base.id,manual:category}]);
   assert.equal(keepInInbox(row,{revision:1,filterOnly:[category]},1767292400),true,subject);
  }
 }
});

test('TEST reply decisions survive restarts, conflict across devices and never store text', t=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'dayfold-TEST-answers.'));
 const file=path.join(folder,'categories.sqlite');
 const a=categories(file), b=categories(file);
 t.after(()=>{a.close();b.close();fs.rmSync(folder,{recursive:true,force:true})});
 const snap={items:[{...base,subject:'Please review the TEST proof by Friday'}],accounts:[]};
 const write=(rev,state,extra)=>a.replyState({id:base.id,rev,state,...extra},snap);
 const get=()=>b.annotate(snap).items[0];
 assert.equal(get().needsReply,true);
 assert.equal(write(0,'cleared'),200);
 assert.equal(get().needsReply,false);
 assert.equal(get().replyRev,1);
 assert.equal(b.replyState({id:base.id,rev:0,state:'open'},snap),409);
 assert.equal(write(1,'open'),200);
 assert.equal(get().needsReply,true);
 assert.equal(write(2,'auto'),200);
 assert.equal(get().replyState,'auto');
 assert.equal(write(3,'clear'),400);
 assert.equal(write(3,'open',{extra:true}),400);
 assert.equal(write(3,'open',{id:'e'.repeat(32)}),404);
 assert.equal(write(-1,'open'),400);
 assert.equal(a.version(),3);
 const c=categories(file);
 try{assert.equal(c.annotate(snap).items[0].replyRev,3)}finally{c.close()}
 const db=new DatabaseSync(file);
 try{
  assert.throws(()=>db.exec("UPDATE reply_history SET state='auto'"),/append-only/);
  assert.throws(()=>db.exec('DELETE FROM reply_history'),/append-only/);
 }finally{db.close()}
 assert.ok(!fs.readFileSync(file).includes(snap.items[0].subject));
});

'use strict';
// TEST. Fictional inbox rows only. Exercise the real transport and projection.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {flagReason}=require('./auto-flag.cjs');
const {project}=require('./sorting.cjs');
const {validate}=require('./snapshot.cjs');
const now=1800000000,day=86400;
const account={id:'a'.repeat(32),address:'recipient@example.test',provider:'TEST'};
const base={id:'b'.repeat(32),account:account.id,name:'TEST',sender:'alerts@example.test',
  header:'test@example.test',time:now-300,subject:'Your account is locked',
  snippet:'We temporarily locked your account after suspicious activity.',
  flagged:false,unread:true,important:false,priority:false,reason:'',old:false,routine:false};
function row(changes={},entries=[],replies=[],provider='TEST'){
  const {items,accounts}=validate({at:now,indexTime:now,accounts:[{...account,provider}],items:[{...base,...changes}]});
  return Object.freeze(project(items,accounts,entries,replies)[0]);
}
function examples(expected,cases){
  for(const [subject,snippet,fields] of cases){
    const item=row({subject,snippet,...fields});
    assert.equal(flagReason(item,now),expected,subject+' / '+snippet);
  }
}

test('TEST the same explicit evidence works across transports with or without priority hints',()=>{
  for(const provider of ['Apple Mail','Google','iCloud','IMAP']){
    for(const priority of [true,false]){
      const item=row({priority,important:priority,reason:priority?'S':''},[],[],provider);
      assert.equal(flagReason(item,now),'security');
      assert.equal(flagReason(item,now),'security');
      assert.equal(item.flagged,false);
    }
  }
});
test('TEST security incidents tied to this account',()=>examples('security',[
  ['Your account is locked','We temporarily locked your account after suspicious activity.'],
  ['Security alert – Your account has been suspended','Contact our administrator to restore access.'],
  ['Card alert','Hi Pat, we detected an unauthorized charge on your card.'],
  ['Activity on your account','We blocked a suspicious sign-in attempt to your account.'],
  ['Activity on your account','We’ve detected unusual activity in your account.'],
  ['Account notice','Suspicious activity detected on your account. Review the recent changes.']
]));
test('TEST concrete billing failures and imminent obligations',()=>examples('payment',[
  ['Payment failed','Please update your payment method to restore service.'],
  ['Your card was declined','Please check the card on file.'],
  ['Billing notice','We couldn’t process your payment for the current month.'],
  ['Your payment failed','Your invoice remains outstanding.'],
  ['Invoice #123 is overdue','An outstanding balance remains on this invoice.'],
  ['Balance reminder','Your bill of $43.75 is due today.'],
  ['Your payment is due tomorrow','Please arrange payment for this invoice.']
]));
test('TEST travel disruptions and schedule changes',()=>examples('travel',[
  ['Flight cancelled','Your flight AB123 to Lisbon has been cancelled.'],
  ['Flight canceled','Flight AB 123 from Chicago to Lisbon. See your options.'],
  ['Itinerary','Details for your trip. Your flight to Lisbon is delayed by 75 minutes.'],
  ['New itinerary','We have rebooked your flight for tomorrow.'],
  ['Flight update','Gate change for flight AB123. Please use gate 8.'],
  ['Train AB42 is rescheduled','See the revised timetable for your trip.'],
  ['Hotel update','Your hotel reservation was cancelled by the property.']
]));
test('TEST a concrete request and deadline in the same clause',()=>examples('deadline',[
  ['Final copy','Please approve the attached proof by tomorrow.',{sender:'writer@example.test'}],
  ['Proof','Hi Pat, could you sign the final release by 5:30 pm today?'],
  ['Please reply before noon tomorrow','The team needs your decision.'],
  ['Draft','We need you to submit the final draft by tonight.'],
  ['Could you confirm the numbers by tomorrow?','Here is the report.']
]));

test('TEST malformed, missing or stale identity never qualifies',()=>{
  const item=row();
  for(const invalid of [null,undefined,{},false,[],42])assert.equal(flagReason(invalid,now),'');
  for(const badTime of [undefined,null,NaN,0,-1,now+.1,now*1000,Infinity,String(now)]){
    assert.equal(flagReason(item,badTime),'');
    assert.equal(flagReason({...item,time:badTime},now),'');
  }
  for(const key of ['account','id','sender','subject','snippet','header','categorySource','categoryRev','replyRev','replyState','old','routine','flagged']){
    assert.equal(flagReason({...item,[key]:undefined},now),'',key);
  }
  for(const invalid of [
    {id:'A'.repeat(32)},{id:'0'.repeat(31)},{account:'not-an-id'},
    {sender:'Name <sender@example.test>'},{sender:'test@'},{sender:'a@x,y@z'},
    {header:'a@@b'},{header:'<a@b>'},{header:'test @b'},{header:'x'.repeat(709)+'@t'},
    {header:'x\x00@b'},{header:''},{snippet:'   '},{subject:'   '},{snippet:'\x00'},{snippet:'…'},
    {subject:'x'.repeat(1281)},{snippet:'x'.repeat(1281)},{time:now+1},{time:now-7*day-1}
  ])assert.equal(flagReason({...item,...invalid},now),'');
  for(const time of [now,now-7*day])assert.equal(flagReason({...item,time},now),'security');
});
test('TEST explicit owner and provider decisions and uncertain classification win',()=>{
  const id=base.id;
  for(const item of [
    row({flagged:true}),row({old:true}),row({old:true,unread:false,routine:true}),
    row({},[{id,manual:'warm',rev:1}]),row({},[{id,manual:null,rev:2}]),
    row({},[],[{id,state:'cleared',rev:1}]),row({},[],[{id,state:'open',rev:1}]),
    row({},[],[{id,state:'auto',rev:2}]),{...row(),categorySource:'ai'},
    row({sender:'news+posts@example.test'}),row({sender:'deals@example.test'}),
    row({sender:'Newsletter@example.test'})
  ])assert.equal(flagReason(item,now),'');
});
test('TEST hints alone, routine notices, authentication codes and sales are insufficient',()=>examples('',[
  ['Important','See this update.',{important:true,priority:true,reason:'S',protected:true}],
  ['New sign-in to your account','A new device signed in.'],
  ['Security alert','Review recent changes to our service.'],
  ['Your password changed','Your security preferences were updated.'],
  ['We detected a new sign-in','Use this verification code to continue.'],
  ['Your account is locked','Your one-time password is 123456.'],
  ['Your account is locked','Your code is 123456.'],
  ['Your account is locked','Click here to verify your identity!'],
  ['URGENT','Your account is locked. Visit our site immediately.'],
  ['Your account is locked','We need a wire transfer to restore access.'],
  ['Security newsletter','Your account is locked. Read more this week.'],
  ['Your account is locked','Manage your preferences to stop these updates.'],
  ['Your flight is cancelled','Save 30% off new fares.'],
  ['Payment failed','Take a look at the new billing screen.'],
  ['Flight cancelled','Airline news from around the world.'],
  ['Flash sale','Please reply by tomorrow.'],
  ['Last chance','Your payment failed. Shop now.']
]));
test('TEST no automatic flags for resolved or contradicted events',()=>examples('',[
  ['Your account is locked','No further action is necessary.'],
  ['Your account is locked','No action on your part is required.'],
  ['Your account is locked','We have restored your access.'],
  ['Your account is locked','You can ignore this notice.'],
  ['Your flight was canceled','Your original booking has been reinstated.'],
  ['Your flight to Lisbon is not delayed','This is your usual trip reminder.'],
  ['Your hotel reservation was cancelled','Per your request we processed the refund.'],
  ['Your payment failed','Your payment was successful on the second try.'],
  ['Your payment failed','We have since received your payment.'],
  ['Your payment failed','Your subscription has been cancelled.'],
  ['Payment successful','Your payment failed on the first attempt.'],
  ['Your bill is due today','Total due $0.00.'],
  ['Your account is locked','The incident is resolved.',{priority:true}],
  ['Payment failed','Please update your payment method. '+'x'.repeat(400)+' No action needed.']
]));
test('TEST no quotes, hypotheticals, detached deadlines or buried text',()=>examples('',[
  ['Re: Your account is locked','Your account is locked.'],
  ['Fwd: Important','Your card was declined.'],
  ['Please review','On Mon, Pat wrote: Your payment failed.'],
  ['Your account is locked','> Your account is locked.'],
  ['“Your payment failed”','A message I received today.'],
  ['What to do if your flight is cancelled','Your flight is cancelled. Here are options.'],
  ['Your account is locked?','Read this help article.'],
  ['Your account is locked if the PIN is entered incorrectly','Review access rules.'],
  ['Your payment failed','If your payment failed, try again.'],
  ['Your account is locked','We run this test in a training environment.'],
  ['Trip update','See the itinerary. See the terms. Your flight AB123 has been cancelled.'],
  ['Required reading','x'.repeat(245)+'. Your account is locked.'],
  ['Deadline tomorrow','Read about grant application requirements.'],
  ['Please approve this','We are leaving by tomorrow.'],
  ['Review','Please review the proof. The editor arrives by tomorrow.'],
  ['Photos','Please review the photo I sent today.'],
  ['Reminder','Please confirm your email by tomorrow.'],
  ['Invitation','Please sign up by tomorrow.'],
  ['Register','Please reply by tomorrow to enter the competition.'],
  ['Reminder','Please reply by tomorrow if you want updates.'],
  ['Meeting','Please confirm the meeting by tomorrow.'],
  ['Please reply by today','Here are the details.',{time:now-day}],
  ['Your payment is due tomorrow','See the invoice.',{time:now-2*day}]
]));

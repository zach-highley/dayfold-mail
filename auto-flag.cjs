'use strict';
// Evidence only. The caller checks duplicate identities and prior user choices.
const {validAddress}=require('./mail-rules.cjs');
const day=86400;
const id=value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
const timestamp=value=>Number.isSafeInteger(value)&&value>0&&value<1e11;
function eligible(row,now){
  return timestamp(now)&&timestamp(row?.time)&&row.time<=now&&now-row.time<=7*day&&
    id(row.id)&&id(row.account)&&validAddress(row.sender)&&
    typeof row.header==='string'&&row.header.length<=710&&/^[^\s<>@\x00-\x1f\x7f]+@[^\s<>@\x00-\x1f\x7f]+$/.test(row.header)&&
    row.old===false&&row.routine===false&&row.flagged===false&&
    row.categorySource==='rules'&&row.categoryRev===0&&row.replyState==='auto'&&row.replyRev===0&&
    !['offers','newsletters','developer'].includes(row.subfilter)&&
    !/^(?:newsletter|news|digest|marketing|deals|sales|offers|promotions?)(?:[+._@-]|$)/i.test(row.sender);
}
function normalize(value){
  if(typeof value!=='string'||value.length>1280||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value))return '';
  return value.normalize('NFKC').replace(/[’‘]/g,"'").replace(/[‐‑–—]/g,'-')
    .replace(/\s+/g,' ').trim().toLowerCase().replace(/\bcanceled\b/g,'cancelled');
}

// A negative signal anywhere in the preview outweighs a matching headline.
const exclude=[
  /(?:^|\s)(?:>|-{2,} ?(?:original|forwarded) message|from:|on .{1,100} wrote:|['"“”])|\b(?:forwarded message|wrote:|subject:)/,
  /\b(?:newsletter|digest|unsubscribe|view (?:this email )?in (?:your )?browser|manage (?:your |email )?preferences|webinar|roundup|sponsored|survey|promo code|coupon|discount|sale|shop now|limited time|last chance|special offer|weekly update|win a prize|giveaway)\b|\d+% off/,
  /\b(?:no (?:further )?(?:action|response|payment|reply|balance)(?: on your part)? (?:is )?(?:required|needed|necessary|due)|nothing (?:else |you need )?to do|you (?:don't|do not) need to|ignore this|disregard|false alarm|resolved|restored|reinstated|no longer|unlocked)\b/,
  /\b(?:verification code|one[- ]time (?:passcode|password|code|pin)|security code|sign[- ]?in code|login code|otp|passcode|2fa code|password reset code|(?:code|pin)(?: is|:)? \d{4,8})\b/,
  /\b(?:urgent|immediately|act now|final warning|last warning|click (?:here|below|the link)|verify (?:your )?(?:identity|account)|call (?:this|the) number|gift cards?|wire transfer|crypto(?:currency)?)\b|[!?]{2,}/,
  /\b(?:for example|example of|how to|what to do|troubleshoot(?:ing)?|tutorial|simulation|training|test mode|sandbox|hypothetical|in case|might|may be|could be|would be|unless|(?:locked|suspended|cancelled|delayed) (?:if|when)|not (?:been )?(?:cancelled|delayed|locked|due|declined|suspended))\b/,
  /\b(?:if|when) (?:your|a|an|the|we|you) (?:account|payment|invoice|flight|train|detect|receive|see|miss)\b/,
  /\b(?:paid in full|already paid|you(?:'ve| have)? paid|received (?:your )?payment|payment (?:was |is |has been |has )?(?:received|processed|successful|completed?|confirmed|succeeded)|(?:thanks|thank you) for your payment|retry automatically|automatically retry|payment went through)\b/,
  /\b(?:(?:subscription|membership|plan) (?:was |has been |is )?cancelled|cancelled your (?:subscription|membership|plan)|you cancelled|you requested|per your request|at your request)\b/,
  /(?:^|\s)(?:[$£€]0(?:[.,]00)?|0(?:[.,]00)? (?:usd|gbp|eur))(?!\d|[.,]\d)/
];
const security=[
  /^(?:your account (?:is |was |has been )?(?:temporarily )?(?:locked|suspended)|we(?:'ve| have)? (?:temporarily )?(?:locked|suspended) your account)\b(?!\?)/,
  /^we(?:'ve| have)? (?:detected|blocked|noticed|prevented) (?:an? )?(?:suspicious|unauthorized|unusual|fraudulent) (?:activity|sign[- ]?in|login|transaction|charge|access)(?: attempt)? (?:on|to|in|using) your (?:account|card|bank account)\b/,
  /^(?:suspicious|unauthorized|unusual) (?:activity|sign[- ]?in|login|transaction|charge) (?:detected )?(?:on|to|in) your (?:account|card)\b/
];
const payment=[
  /^your (?:last |recent |automatic |scheduled )?(?:payment|autopay|card|credit card|debit card|charge) (?:has |was |is |has been )?(?:failed|declined|rejected|unsuccessful)(?=$|[.!,:-]| for | on | - )/,
  /^we (?:couldn't|could not|were unable to|failed to) (?:process|collect) your (?:latest |recent |automatic )?payment\b/,
  /^(?:your (?:invoice|payment|bill|balance)|(?:your )?invoice #?[a-z-]*\d{1,16}) (?:is )?(?:overdue|past due)\b/
];
const travel=[
  /^(?:your (?:flight|train|hotel reservation)|(?:flight|train) [a-z]{1,3} ?\d{1,5})(?: [a-z]{1,3} ?\d{1,5})?(?: to [a-z -]{2,38})? (?:has been |was |is |has )?(?:cancelled|delayed|rescheduled|rebooked|diverted)\b(?!\?)/,
  /^we(?:'ve| have)? (?:cancelled|rescheduled|rebooked) your (?:flight|train|hotel reservation)\b/,
  /^(?:(?:departure (?:time|gate)|gate|schedule) change (?:for|on) (?:your flight|flight [a-z]{1,3} ?\d{1,5})|your (?:flight|train) (?:schedule|departure time|gate) (?:has )?changed)\b/
];

// Couple the deadline to an actual request in the same clause. A date in a
// footer or in a different sentence cannot make an ordinary request urgent.
function deadline(line,age){
  if(/\b(?:meeting|event|offer|rsvp|subscribe|sign up|enter|win|register|your email|your identity|your account|if|when|already|sent|received)\b/.test(line))return false;
  if(!/^(?:please |(?:can|could|would) you (?:please )?|(?:i|we) need you to )?(?:reply|respond|confirm|approve|sign|submit|return|send|provide|review)\b/.test(line))return false;
  const due=line.match(/^[^.!?;:]{1,90}\b(?:by|before) (?:(?:noon|midnight|end of day|eod|\d{1,2}(?::\d{2})? ?[ap]m) )?(today|tonight|tomorrow)\b/);
  return !!due&&age<(due[1]==='tomorrow'?2:1)*day;
}
function flagReason(row,now){
  if(!eligible(row,now))return '';
  const subject=normalize(row.subject),preview=normalize(row.snippet);
  if(!/\p{L}/u.test(subject)||!/\p{L}/u.test(preview)||/^(?:re|fw|fwd)\s*:/.test(subject))return '';
  if(subject.endsWith('?')&&!/^(?:can|could|would) you /.test(subject))return '';
  const text=subject+' '+preview;
  if(exclude.some(rule=>rule.test(text)))return '';
  const lines=[subject,...preview.slice(0,240).split(/(?<=[.!?])\s+/,2)].map(line=>line
    .replace(/^(?:hello|hi|dear) [\p{L} .'-]{1,40},\s*/u,'')
    .replace(/^(?:action required|security alert|fraud alert|important|billing notice|flight update)\s*[:-]\s*/,''));
  for(const [reason,rules] of [['security',security],['payment',payment],['travel',travel]]){
    if(lines.some(line=>rules.some(rule=>rule.test(line))))return reason;
  }
  const early=lines.slice(1).join(' '),age=now-row.time;
  if(/^(?:payment|autopay|card) (?:failed|declined|rejected)\b(?!\?)/.test(lines[0])&&
      /\b(?:update (?:your )?(?:card|payment method|billing details)|retry your payment|pay your invoice)\b/.test(early))return 'payment';
  if(/^flight (?:cancelled|delayed|rescheduled)\b(?!\?)/.test(lines[0])&&
      /\b(?:your flight (?:to |[a-z]{1,3} ?\d)|flight [a-z]{1,3} ?\d{1,5}|rebook your flight)\b/.test(early))return 'travel';
  for(const line of lines){
    const due=line.match(/^your (?:bill|payment|balance|invoice)(?: of [$£€]\d+(?:[.,]\d{2})?)? (?:is )?due (today|tomorrow)\b/);
    if(due&&age<(due[1]==='tomorrow'?2:1)*day)return 'payment';
  }
  return lines.some(line=>deadline(line,age))?'deadline':'';
}
module.exports={flagReason};

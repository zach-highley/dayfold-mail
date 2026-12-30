'use strict';

// Use only the subject, preview and sender. No message fetches or stored state.
function compact(value) {
  if (typeof value !== 'string') return '';
  return value.slice(0, 1280).normalize('NFKC').slice(0, 1280)
    .replace(/[’‘]/g, "'").replace(/[‐‑–—]/g, '-').replace(/\s+/g, ' ').toLowerCase().trim();
}

// The most specific action wins within a field. A paid invoice is a receipt.
// An overdue notice mentioning a prior receipt is still a bill.
const finance = [
  ['refunds',
    /\b(?:refund(?:s|ed)?(?! (?:policy|terms|window))|chargeback|reimbursement|reimbursed)\b/,
    /\b(?:payment reversed|credit (?:issued|processed)|return (?:processed|approved))\b/],
  ['statements',
    /\b(?:monthly|quarterly|annual|year-end|account|bank|card|billing|your) statement\b(?! of work)/,
    /\b(?:statement (?:is |now |is now )?(?:available|ready|for)|tax (?:forms?|documents?|statements?)|1099(?:-[a-z]+)?|w-2)\b/],
  ['bills',
    /\b(?:payment|charge|autopay|card|transaction) (?:is |was |has )?(?:failed|declined|due|overdue|required|rejected|unsuccessful|reminder)\b/,
    /\b(?:(?:past|amount|balance|total) due|overdue|unpaid|action required.{0,30}payment|payment method (?:expired|needed))\b/],
  ['receipts',
    /\b(?<!read )receipts?\b/,
    /\b(?:(?:invoice|order) (?:is |has been )?paid|paid invoice|paid in full)\b/,
    /\bpayment (?:was |has been )?(?:received|processed|confirmed|successful|confirmation|complete)\b/,
    /\bthank(?:s| you) for (?:your )?payment\b/],
  ['bills',
    /\b(?:invoice|bill(?:ing)? (?:notice|reminder|due|statement)|your bill|pay (?:your|this) bill)\b/,
    /\b(?:upcoming (?:payment|charge|renewal)|(?:subscription|plan) (?:will renew|renews|renewal)|autopay scheduled)\b/],
  ['purchases',
    /\border (?:confirmation|confirmed|placed|received|shipped|delivered|update|number)\b/,
    /\b(?:your order|thank(?:s| you) for (?:your |the )?(?:purchase|order|shopping))\b/,
    /\b(?:purchase (?:confirmation|confirmed|of|at|alert)|transaction alert|new (?:purchase|charge|transaction))\b/,
    /\b(?:your (?:purchase|package|shipment)|tracking number|shipment confirmation|out for delivery)\b/]
];

const updates = [
  ['service',
    /\b(?:security (?:alert|notice|update|warning)|suspicious (?:activity|sign-in|login)|new (?:sign[ -]?in|login|device))\b/,
    /\b(?:sign[ -]?in (?:attempt|code)|password (?:changes?|changed|reset)|reset your password|verification code)\b/,
    /\b(?:one[ -]time (?:passcode|password|code)|verify your (?:email|account|identity)|account (?:locked|suspended|activity|alert))\b/,
    /\b(?:service (?:outage|disruption|interruption|notice)|scheduled maintenance|incident (?:report|update))\b/,
    /\b(?:terms (?:of (?:use|service)|update)|privacy policy|changes to (?:your|our) (?:account|terms|privacy|service))\b/],
  ['developer',
    /\b(?:pull request|merge request|code review|build (?:failed|succeeded|ready)|deployment|deploy (?:failed|succeeded))\b/,
    /\b(?:ci (?:failed|pipeline)|workflow run|repository|dependabot|testflight|app store connect)\b/,
    /\b(?:api (?:changes?|deprecation)|release notes|sdk (?:update|release))\b/],
  ['offers',
    /\b(?:\d{1,3}% (?:off|discount)|promo code|discount code|coupon|special offer|limited time|flash sale)\b/,
    /\b(?:on sale|clearance|shop now|exclusive discount|last chance to save)\b|\bsave \d{1,3}%/],
  ['newsletters',
    /\b(?:newsletter|digest|(?:daily|weekly|monthly|morning) (?:news|brief(?:ing)?|roundup|recap|edition|update|highlights|dispatch))\b/,
    /\b(?:week in review|this week in|issue (?:no\.? |#)?\d+|read (?:this |more )?on substack)\b/]
];

function match(rules, text) {
  if (!text) return '';
  for (const rule of rules) {
    for (let i = 1; i < rule.length; ++i) if (rule[i].test(text)) return rule[0];
  }
  return '';
}

const automated = /^(?:(?:do[._-]?)?no[._-]?reply|automated|notifications?|alerts?|mailer-daemon|receipts?|billing|news(?:letter)?|marketing|updates?|offers?|digest|promotions?|surveys?)(?:[+@._-]|$)/;
const ignore = [
  /\b(?:do not reply|don't reply|no (?:reply|response|action) (?:is )?(?:needed|required|necessary))\b/,
  /\b(?:unsubscribe|manage (?:your |email )?preferences|view (?:this email )?in (?:your )?browser)\b/,
  /\b(?:shop now|limited time|promo code|take (?:our|the|a) survey|rate your (?:order|experience|purchase))\b/,
  /\b(?:review your (?:purchase|order|experience)|leave (?:us )?a review|verify your (?:account|identity|email))\b/,
  /\b(?:reset your password|confirm your (?:subscription|email)|check out our|click (?:here|below))\b/
];

// An explicit request can end with a period. A question mark on its own
// is insufficient, especially in automated updates and marketing mail.
const requests = [
  /\b(?:please|kindly|can you|could you|would you|will you|i need you to|i'd like you to) (?:(?:please|kindly|also|just) )?(?:reply|respond|review|confirm|approve|send|share|sign|forward|check|advise|clarify|help|explain|tell me|let (?:me|us) know)\b/,
  /\b(?:please|can you|could you|would you|will you) (?:please )?(?:get back to (?:me|us)|take (?:a|one)(?: last| quick| final)? look|cancel|refund|reschedule|schedule|call|provide|update (?:me|us)|look (?:at|into)|give (?:me|us))\b/,
  /\bwould you mind (?:sending|sharing|reviewing|checking|confirming|taking a look|letting (?:me|us) know)\b/,
  /\b(?:let (?:me|us) know (?:if|when|whether|which|what|your)|any (?:news|updates?) on|request(?:ing)? (?:a |your )?(?:refund|approval|response))\b/,
  /\b(?:i need help (?:with|accessing)|please get in touch|could (?:someone|somebody) help)\b/,
  /\b(?:(?:can|could|should|shall) we (?:meet|schedule|talk|move|reschedule|discuss|set up)|(?:can|could|may) i (?:change|cancel|get|request|move|book))\b[^.!?]{0,100}\?/,
  /\b(?:(?:how|where) (?:can|do) i (?:find|access|log|download|cancel|change)|(?:are you|would you be) (?:free|available|open to))\b[^.!?]{0,100}\?/,
  /\b(?:what (?:do you think|are your (?:rates|fees)|time works)|when (?:can we|are you)|does .{1,32} work for you)\b[^.!?]{0,100}\?/
];

function signals(row) {
  const subject = compact(row?.subject);
  const preview = compact(row?.snippet).split(/(?:\bon .{1,100} wrote:|--- ?(?:original|forwarded) message)/, 1)[0];
  const sender = compact(row?.sender);
  // Prefer the subject over incidental links or offers in the preview.
  const money = match(finance, subject) || match(finance, preview);
  const release = /\btestflight\b/i.test(compact(row?.name)) ||
    /^testflight@(?:[a-z0-9-]+\.)*apple\.com$/.test(sender) ||
    /\b(?:view in testflight|invited you to (?:beta )?test|testflight invitation)\b/.test(subject + ' ' + preview);
  const notice = (release && 'developer') || match(updates, subject) || match(updates, preview) ||
    (/@(?:notifications\.)?(?:github|gitlab)\.com$/.test(sender) ? 'developer' :
      /^(?:news(?:letter)?|digest)[+@]/.test(sender) ? 'newsletters' : '');
  const text = subject + '\n' + preview;
  const needsReply = !automated.test(sender) && !ignore.some(rule => rule.test(text)) &&
    requests.some(rule => rule.test(text));
  const critical = /\b(?:fraud|breach|sign[ -]?in attempt|action required|important notice|due (?:today|tomorrow)|deadline|suspended|failed|declined|overdue|past due|unauthorized|urgent|cancel(?:ed|led)|(?:gate|schedule|flight|departure|platform) (?:has )?(?:change[d]?|update|delay)|delay(?:ed)?|rescheduled|rebooked|boarding pass|check[ -]?in (?:open|now|for))\b/.test(text);
  return {money, notice, release, needsReply, critical};
}

function facets(row, category, hints = signals(row)) {
  const subfilter = category === 'finance' ? hints.money || 'other' :
    category === 'updates' ? hints.notice || 'other' : '';
  return {subfilter, needsReply:hints.needsReply};
}

module.exports = {facets, signals};

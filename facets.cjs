'use strict';

// Use only the subject, preview and sender. No message fetches or stored state.
function compact(value) {
  if (typeof value !== 'string') return '';
  return value.slice(0, 1280).normalize('NFKC').slice(0, 1280)
    .replace(/[’‘]/g, "'").replace(/[‐‑–—]/g, '-').replace(/\s+/g, ' ').toLowerCase().trim();
}

// Check obligations and account events independently from display labels. A
// statement can contain a bill. A newsletter can include an account warning.
const obligations = [
  /\b(?:couldn't|could not|unable to|failed to) (?:process|collect) your (?:latest |recent |automatic )?payment\b/,
  /\b(?:payment|charge|autopay|card|transaction) (?:has been |was )?(?:rejected|unsuccessful)\b/,
  /\b(?:payment|charge|autopay|card|transaction|invoice|bill) (?:is |was |has )?(?:failed|declined|due|overdue|required|rejected|unsuccessful|reminder)\b/,
  /\b(?:(?:past|amount|balance|total) (?:is )?due|overdue|unpaid|action required.{0,30}payment|payment method (?:expired|needed))\b/,
  /\b(?:pay (?:your|this) bill|payment (?:of .{1,24} )?due (?:on|by)|upcoming (?:payment|charge|renewal)|(?:subscription|plan) (?:will renew|renews|renewal)|autopay scheduled)\b/
];
const serviceEvents = [
  /\b(?:account (?:is |was |has been )?temporarily (?:locked|suspended)|(?:temporarily )?(?:locked|suspended) your account)\b/,
  /\b(?:unusual|suspicious|unauthorized|fraudulent) (?:transaction|charge|access)\b/,
  /\b(?:security (?:alert|notice|update|warning)|(?:suspicious|unusual) (?:activity|sign[ -]?in|login)|new (?:sign[ -]?in|login|device))\b/,
  /\b(?:sign[ -]?in (?:attempt|code)|password (?:changes?|changed|reset)|reset your password|verification code)\b/,
  /\b(?:one[ -]time (?:passcode|password|code)|verify your (?:email|account|identity)|account (?:(?:is|was|has been) )?(?:locked|suspended|activity|alert))\b/,
  /\b(?:service (?:outage|disruption|interruption|notice)|scheduled maintenance|incident (?:report|update))\b/
];
function paymentText(text) {
  // A zero-balance line often appears at the end of a paid receipt.
  return text.replace(/\bno (?:payment|balance|amount) (?:is )?(?:due|required)\b|\b(?:amount|balance|total) due:? [$£€]?0(?:[.,]00)?(?!\d|[.,]\d)/g, '');
}

// Protection only. A dated request inside a statement does not turn it into
// a bill, and a changed flight keeps its original destination group.
const amount = /(?:[$£€]|(?:usd|gbp|eur) ) ?(?=[\d.,]{0,15}[1-9])\d{1,9}(?:[.,]\d{1,3}){0,4}/.source;
const month = /(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?/.source;
const date = '(?:' + month + ' \\d{1,2}|\\d{1,2} ' + month +
  '|\\d{1,2}[/-]\\d{1,2}|\\d{4}-\\d{2}-\\d{2}|(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tomorrow)';
const datedPayment = new RegExp('\\b(?:payment of ' + amount + ' (?:is )?due(?: on| by)?|(?:please|you must) pay ' +
  amount + ' (?:by|before|on)) ' + date + '\\b');
const changedFlight = /\bflight(?: (?:[a-z]{1,3} ?)?\d{1,5}[a-z]?)?(?: (?:from|to) [\p{L} '-]{2,64})? (?:has (?:been )?|was )changed(?=$|[\n.,:;!]| -| (?:from|to|and|for|by|its)\b)/u;

const finance = [
  ['refunds',
    /\b(?:refund(?:s|ed)?(?! (?:policy|terms|window))|chargeback|reimbursement|reimbursed)\b/,
    /\b(?:payment reversed|credit (?:issued|processed)|return (?:processed|approved))\b/],
  ['statements',
    /\b(?:monthly|quarterly|annual|year-end|account|bank|card|billing|your) statement\b(?! of work)/,
    /\b(?:statement (?:is |now |is now )?(?:available|ready|for)|tax (?:forms?|documents?|statements?)|1099(?:-[a-z]+)?|w-2)\b/],
  ['bills', ...obligations],
  ['receipts',
    /\b(?<!read )receipts?\b/,
    /\b(?:(?:invoice|order) (?:is |has been )?paid|paid invoice|paid in full)\b/,
    /\bpayment (?:was |has been )?(?:received|processed|confirmed|successful|confirmation|complete)\b/,
    /\bthank(?:s| you) for (?:your )?payment\b/],
  ['bills',
    /\b(?:invoice|bill(?:ing)? (?:notice|reminder|due|statement)|your bill)\b/],
  ['purchases',
    /\border (?:confirmation|confirmed|placed|received|shipped|delivered|update|number)\b/,
    /\b(?:your order|thank(?:s| you) for (?:your |the )?(?:purchase|order|shopping))\b/,
    /\b(?:purchase (?:confirmation|confirmed|of|at|alert)|transaction alert|new (?:purchase|charge|transaction))\b/,
    /\b(?:your (?:purchase|package|shipment)|tracking number|shipment confirmation|out for delivery)\b/]
];

const updates = [
  ['service', ...serviceEvents,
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
const noResponse = /\b(?:do not reply|don't reply|no (?:reply|response|action) (?:is )?(?:needed|required|necessary))\b/;
const ignore = [
  /\b(?:unsubscribe|manage (?:your |email )?preferences|view (?:this email )?in (?:your )?browser)\b/,
  /\b(?:shop now|limited time|promo code|take (?:our|the|a) survey|rate your (?:order|experience|purchase))\b/,
  /\b(?:review your (?:purchase|order|experience)|leave (?:us )?a review|verify your (?:account|identity|email))\b/,
  /\b(?:reset your password|confirm your (?:subscription|email)|check out our|click (?:here|below))\b/
];

// A sender asking to be removed from a list is different from a footer
// offering an unsubscribe link. Only accept direct first-person requests.
const supportRequests = [
  /\b(?:please|kindly|(?:can|could|would|will) you(?: please)?) (?:unsubscribe (?:me|us)|help (?:me|us) unsubscribe|remove (?:me|us|my email address) from (?:your|the|this|all) (?:mailing list|list|newsletter|emails?)|stop (?:emailing (?:me|us)|sending (?:me|us) emails?))\b/,
  /\b(?:i want|i would like|i'd like|i need) to unsubscribe\b/,
  /\b(?:i|we) (?:still )?(?:can't|cannot|can not|couldn't|could not|am unable to|are unable to|haven't been able to) (?:access|log ?in|sign ?in|download|reset (?:my|our) password|cancel (?:my|our) (?:order|plan|subscription))\b/,
  /\b(?:i|we) (?:still )?(?:can't|cannot|can not|couldn't|could not) (?:get into|open|find) (?:my|our|the) (?:account|order|course|purchase|app|download)\b/,
  /\b(?:i|we) (?:still )?(?:haven't|have not) received (?:my|our) (?:order|refund|download|purchase|access code)\b/,
  /\b(?:i(?:'m| am) locked out of my|i(?:'m| am) having trouble (?:logging|signing) in|(?:i was|i've been|we were|we've been) (?:charged|billed) twice|you (?:charged|billed) (?:me|us) twice)\b/,
  /\b(?:i need to|i would like to|i'd like to|please) cancel (?:my|our) (?:subscription|membership|order|plan)\b/,
  /\b(?:i need help (?:accessing|with (?:my|our) (?:account|subscription|membership|purchase|order|course))|please refund (?:my|me|our|us)|i(?:'m| am) requesting a refund)\b/
];

// An explicit request can end with a period. A question mark on its own
// is insufficient, especially in automated updates and marketing mail.
const requests = [
  /\b(?:please|kindly|can you|could you|would you|will you|i need you to|i'd like you to) (?:(?:please|kindly|also|just) )?(?:reply|respond|review|confirm|approve|send|share|sign|forward|check|advise|clarify|help|explain|tell me|let (?:me|us) know)\b/,
  /\b(?:please|can you|could you|would you|will you) (?:please )?(?:get back to (?:me|us)|take (?:a|one)(?: last| quick| final)? look|cancel|refund|reschedule|schedule|call|provide|update (?:me|us)|look (?:at|into)|give (?:me|us))\b/,
  /\bwould you mind (?:sending|sharing|reviewing|checking|confirming|taking a look|letting (?:me|us) know)\b/,
  /\bwould you be interested in (?:a |our )?(?:paid|brand|commercial) (?:partnership|sponsorship|collaboration)\b[^.!?]{0,80}\?/,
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
  const moneySubject = paymentText(subject), moneyPreview = paymentText(preview);
  const money = match(finance, moneySubject) || match(finance, moneyPreview);
  const release = /\btestflight\b/i.test(compact(row?.name)) ||
    /^testflight@(?:[a-z0-9-]+\.)*apple\.com$/.test(sender) ||
    /\b(?:view in testflight|invited you to (?:beta )?test|testflight invitation)\b/.test(subject + ' ' + preview) ||
    (/\b(?:available to test|ready for testing|new beta build)\b/.test(subject) &&
      /\b(?:open testflight to (?:test|install|update)|install (?:in|with|via) testflight)\b/.test(preview));
  const repo = /@(?:notifications\.)?(?:github|gitlab)\.com$/.test(sender);
  const issue = repo && /\bissue #\d+\b/.test(subject);
  const notice = ((release || issue) && 'developer') || match(updates, subject) || match(updates, preview) ||
    (repo ? 'developer' :
      /^(?:news(?:letter)?|digest)[+@]/.test(sender) ? 'newsletters' : '');
  const text = subject + '\n' + preview;
  const human = !automated.test(sender);
  const support = human && supportRequests.some(rule => rule.test(text));
  const needsReply = human && !noResponse.test(text) &&
    (support || (!ignore.some(rule => rule.test(text)) && requests.some(rule => rule.test(text))));
  const critical = /\b(?:fraud|breach|sign[ -]?in attempt|action required|important notice|due (?:today|tomorrow)|deadline|suspended|failed|declined|overdue|past due|unauthorized|urgent|cancel(?:ed|led)|(?:gate|schedule|flight|departure|platform) (?:has )?(?:change[d]?|update|delay)|delay(?:ed)?|diverted|rescheduled|rebooked|boarding pass|check[ -]?in (?:open|now|for))\b/.test(text);
  const shortDeadline = /\b(?:reply|respond|confirm|approve|sign|submit|return|send|provide|review)\b[^.!?\n]{0,90}\b(?:by|before) (?:(?:noon|midnight|end of day|eod|\d{1,2}(?::\d{2})? ?[ap]m) )?(?:today|tonight|tomorrow)\b/;
  const protectedEvent = critical || shortDeadline.test(text) || datedPayment.test(text) || changedFlight.test(text) ||
    obligations.some(rule => rule.test(moneySubject) || rule.test(moneyPreview)) ||
    serviceEvents.some(rule => rule.test(text));
  return {subject, preview, sender, money, notice, release, support, needsReply, critical:protectedEvent};
}

function facets(row, category, hints = signals(row)) {
  const subfilter = category === 'finance' ? hints.money || 'other' :
    category === 'updates' ? hints.notice || 'other' : '';
  return {subfilter, needsReply:hints.needsReply};
}

module.exports = {facets, signals};

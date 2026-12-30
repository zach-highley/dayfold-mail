'use strict';
// Pure classification and projection, independent of where message records are kept.
const {signals, facets} = require('./facets.cjs');
const {itinerary, tripFor} = require('./trips.cjs');

const labels = Object.freeze(['warm', 'support', 'sponsor', 'finance', 'travel', 'updates', 'personal', 'other']);

// One primary view per message. No rule changes Inbox membership, read status,
// sender trust, eligibility for cleanup or the right to send.
function classify(row, account, hints = signals(row)) {
  const {subject, preview, sender} = hints;
  const text = subject + '\n' + preview;
  if (hints.support) return 'support';
  const bulk = /^(?:news(?:letter)?|digest|updates?|offers?|promotions?|marketing)[+@]/.test(sender) ||
    /\b(?:unsubscribe|view (?:this email )?in (?:your )?browser|manage (?:email )?preferences|weekly digest|(?:weekly|monthly|read (?:our|the full)) newsletter|sponsored by|limited time offer)\b/.test(text);
  const automatic = bulk || /^(?:(?:do-?)?no-?reply|notification[s]?|receipts?|billing)[+@]/.test(sender);
  const helpDesk = /^(?:support|help|customerservice|care)[@+]/i.test(account?.address);
  const problem = /\b(?:please (?:cancel (?:my|our)|refund|help me)|request(?:ing)? (?:a )?refund|refund request|charged (?:me )?twice|locked out of my account|trouble (?:logging|signing) in|unable to (?:access|log in)|support (?:request|ticket)|bug report)\b/.test(text);
  if (!automatic && problem) return 'support';

  // Invitations to test software can carry a generic "partnership" signal.
  // Resolve a concrete service event before any broad routing hints.
  if (hints.release || hints.notice === 'service') return 'updates';

  const pitch = /\b(?:sponsorship (?:request|proposal|inquir(?:y|ies)|opportunity|offer)|(?:brand|paid|video|podcast|creator|commercial) (?:partnership|sponsorship|collab(?:oration)?|integration|opportunity)|(?:your|a) (?:rate card|media kit)|sponsor (?:a |your |the )?(?:next )?(?:podcast|video|newsletter|channel|episode)|partnership (?:proposal|opportunity))\b/.test(text);
  if (!bulk && (pitch || row.reason === 'P') && !/\bsponsored (?:by|content)\b/.test(subject)) return 'sponsor';

  const promotion = /\b(?:sale|deals|limited time|discount|promo code|earn points|save (?:up to )?\d+|\d+% off|special offer)\b/.test(subject);
  const localEvent = /\b(?:concert|theat(?:er|re)|cinema|restaurant|table for|dinner reservation|appointment|clinic)\b/.test(text);
  const travelProof = /\b(?:hotel|flight|boarding pass|train ticket|itinerary|car rental|rental car)\b/.test(text);
  const editorial = bulk && /\b(?:newsletter|digest|roundup|travel tips)\b/.test(subject);
  if (!promotion && !editorial && (!localEvent || travelProof) && itinerary(subject, preview)) return 'travel';
  if (promotion || (bulk && ['offers','newsletters'].includes(hints.notice) &&
      !/\b(?:invoice|payment|refund|receipt|statement|order (?:confirmed|shipped))\b/.test(subject))) return 'updates';
  const vague = !automatic && /^thank(?:s| you) for (?:your |the )?(?:order|purchase)[!. ]*$/.test(subject)
    && !row.snippet;
  if ((hints.money && !vague) || (!bulk && row.reason === 'B')) return 'finance';
  if (!automatic && !hints.needsReply && hints.notice === 'newsletters' &&
      /\bthank(?:s| you) for (?:your|the) newsletter\b/.test(text) &&
      /\b(?:inspired me|helped me|changed my life|made a difference)\b/.test(text)) return 'warm';
  if (bulk || hints.notice) return 'updates';
  if (helpDesk && !automatic) return 'support';

  if (!automatic && /\bthank(?:s| you) for (?:the )?(?:dinner|lunch|coffee|having me over|meeting with me)\b/.test(text))
    return 'personal';
  if (!hints.needsReply && !automatic && !/\b(?:order|purchas(?:e|ing)|payment|renewal|discount|signing up|webinar|subscribing|demo|interested in our)\b/.test(text) &&
      /\b(?:thank(?:s| you) (?:so much )?for (?:making|creating|sharing|inspiring|teaching|your (?:videos?|channel|work|podcast|lessons?|content|writing))|(?:you|your (?:videos?|work|channel|lessons?|advice|podcast|content)) (?:really |have |has )?(?:changed my life|inspired me|helped me|made a difference)|(?:a )?note of (?:thanks|appreciation)|i (?:just )?wanted to (?:say thank you|thank you|express my gratitude))\b/.test(text)) return 'warm';
  if (automatic || row.routine) return 'updates';
  if (/\b(?:family (?:dinner|trip|reunion)|catch up (?:over|this|next)|free for (?:lunch|dinner|coffee)|see you (?:tonight|tomorrow)|happy birthday|love, (?:mom|dad)|miss you|great seeing you|how (?:are you|have you been)|come over for (?:dinner|lunch)|want to grab (?:lunch|coffee|dinner)|dinner (?:tonight|tomorrow)|our (?:wedding|anniversary)|thinking of you)\b/.test(text)) return 'personal';
  return 'other';
}

function project(rows, accounts, entries, replyEntries = []) {
  const replies = new Map(replyEntries.map(row => [row.id, row]));
  const byID = new Map(accounts.map(account => [account.id, account]));
  const saved = new Map(entries.map(row => [row.id, row]));
  return rows.map(row => {
    const record = saved.get(row.id);
    const hints = signals(row);
    const rule = classify(row, byID.get(row.account), hints);
    const manual = labels.includes(record?.manual) && record.manual;
    const suggestion = rule === 'other' && labels.includes(record?.prediction) && record.prediction;
    const category = manual || suggestion || rule;
    const reply = replies.get(row.id);
    const replyState = reply?.state || 'auto';
    const {subfilter, needsReply} = facets(row, category, hints);
    // A user can correct the category without removing a safety signal.
    const protectedMail = !!row.protected || hints.critical || hints.money === 'bills' ||
      hints.notice === 'service' || (category === 'updates' && subfilter === 'other' && !row.routine);
    return {...row, category, categoryRev: record?.rev ?? 0, subfilter,
      ...(category === 'travel' ? {trip:tripFor(row)} : {}),
      categorySource: manual ? 'manual' : suggestion ? 'ai' : 'rules',
      protected:protectedMail, replyState, replyRev:reply?.rev ?? 0,
      needsReply: replyState === 'auto' ? needsReply : replyState === 'open'};

  });
}

module.exports={labels, classify, project};

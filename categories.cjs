'use strict';
const {DatabaseSync} = require('node:sqlite');

const labels = Object.freeze(['warm', 'support', 'sponsor', 'finance', 'travel', 'updates', 'personal', 'other']);

// One primary view per message. No rule changes Inbox membership, read status,
// sender trust, eligibility for cleanup or the right to send.
function classify(row, account) {
  const compact = value => String(value || '').slice(0, 1280).normalize('NFKC')
    .replace(/[’‘]/g, "'").replace(/\s+/g, ' ').toLowerCase();
  const subject = compact(row.subject);
  const text = subject + '\n' + compact(row.snippet);
  const sender = compact(row.sender);
  const bulk = /^(?:news(?:letter)?|digest|updates?|offers?|promotions?|marketing)[+@]/.test(sender) ||
    /\b(?:unsubscribe|view (?:this email )?in (?:your )?browser|manage (?:email )?preferences|weekly digest|(?:weekly|monthly|read (?:our|the full)) newsletter|sponsored by|limited time offer)\b/.test(text);
  const automatic = bulk || /^(?:(?:do-?)?no-?reply|notification[s]?|receipts?|billing)[+@]/.test(sender);
  const helpDesk = /^(?:support|help|customerservice|care)[@+]/.test(compact(account?.address));
  const problem = /\b(?:i|we) (?:still )?(?:can(?:not|'t)|could(?:n't| not)|am unable to|haven't been able to|need help (?:to|with))\b.{0,45}\b(?:access|account|order|log ?in|sign ?in|download|subscription|course|membership|cancel|payment|purchase|app|product)\b/.test(text) ||
    /\b(?:please (?:cancel (?:my|our)|refund|help me)|request(?:ing)? (?:a )?refund|refund request|charged (?:me )?twice|locked out of my account|trouble (?:logging|signing) in|unable to (?:access|log in)|support (?:request|ticket)|bug report)\b/.test(text);
  if (!automatic && problem) return 'support';

  const pitch = /\b(?:sponsorship (?:request|proposal|inquir(?:y|ies)|opportunity|offer)|(?:brand|paid|video|podcast|creator|commercial) (?:partnership|sponsorship|collab(?:oration)?|integration|opportunity)|(?:your|a) (?:rate card|media kit)|sponsor (?:a |your |the )?(?:next )?(?:podcast|video|newsletter|channel|episode)|partnership (?:proposal|opportunity))\b/.test(text);
  if (!bulk && (pitch || row.reason === 'P') && !/\bsponsored (?:by|content)\b/.test(subject)) return 'sponsor';

  if (/\b(?:boarding pass|flight (?:confirmation|itinerary|change|to|status)|hotel (?:booking|reservation|confirmation)|check in for your flight|travel itinerary|train ticket|reservation (?:number|confirmed)|gate change)\b/.test(text)) return 'travel';
  if (/\b(?:invoice|receipt for|(?:your|payment|order) receipt|payment (?:received|failed|due|confirmation|of)|card statement|transaction alert|bank statement|tax document|refund (?:issued|processed))\b/.test(text)
      || (!bulk && row.reason === 'B')) return 'finance';
  if (bulk) return 'updates';
  if (helpDesk && !automatic) return 'support';

  if (!automatic && !/\b(?:order|purchas(?:e|ing)|payment|renewal|discount|signing up|webinar|subscribing|demo|interested in our)\b/.test(text) &&
      /\b(?:thank(?:s| you) (?:so much )?for (?:making|creating|sharing|inspiring|teaching|your (?:videos?|channel|work|podcast|lessons?|content|writing))|(?:you|your (?:videos?|work|channel|lessons?|advice|podcast|content)) (?:really |have |has )?(?:changed my life|inspired me|helped me|made a difference)|(?:a )?note of (?:thanks|appreciation)|i (?:just )?wanted to (?:say thank you|thank you|express my gratitude))\b/.test(text)) return 'warm';
  if (automatic || row.routine) return 'updates';
  if (/\b(?:family (?:dinner|trip|reunion)|catch up (?:over|this|next)|free for (?:lunch|dinner|coffee)|see you (?:tonight|tomorrow)|happy birthday|love, (?:mom|dad))\b/.test(text)) return 'personal';
  return 'other';
}

function project(rows, accounts, entries) {
  const byID = new Map(accounts.map(account => [account.id, account]));
  const saved = new Map(entries.map(row => [row.id, row]));
  return rows.map(row => {
    const record = saved.get(row.id);
    const rule = classify(row, byID.get(row.account));
    const manual = labels.includes(record?.manual) && record.manual;
    const suggestion = rule === 'other' && labels.includes(record?.prediction) && record.prediction;
    return {...row, category: manual || suggestion || rule, categoryRev: record?.rev ?? 0,
      categorySource: manual ? 'manual' : suggestion ? 'ai' : 'rules'};
  });
}

function categories(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA synchronous=FULL; PRAGMA busy_timeout=2500; ' +
    'CREATE TABLE IF NOT EXISTS categories(id TEXT PRIMARY KEY, manual TEXT, prediction TEXT, rev INTEGER NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS category_history(id TEXT, rev INTEGER, at INTEGER NOT NULL, manual TEXT, prediction TEXT, PRIMARY KEY(id,rev));');
  const all = db.prepare('SELECT id, manual, prediction, rev FROM categories');
  const current = db.prepare('SELECT manual, prediction, rev FROM categories WHERE id=?');
  const append = db.prepare('INSERT INTO category_history(id,rev,at,manual,prediction) VALUES(?,?,?,?,?)');
  const version = db.prepare('SELECT COALESCE(SUM(rev),0) AS n FROM categories');
  const save = db.prepare('INSERT INTO categories(id,manual,prediction,rev) VALUES(?,?,?,?) ' +
      'ON CONFLICT(id) DO UPDATE SET manual=excluded.manual,prediction=excluded.prediction,rev=excluded.rev');
  let cached, derived;
  function annotate(snapshot) {
    if (cached === snapshot) return derived;
    const items = project(snapshot.items, snapshot.accounts, all.all());
    cached = snapshot;
    derived = {...snapshot, items};
    return derived;
  }

  function change(input, snapshot, ai = false) {
    if (!input || typeof input !== 'object' || Object.keys(input).sort().join() !== 'category,id,rev') return 400;
    const {id, category, rev} = input;
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id) || !Number.isSafeInteger(rev) || rev < 0 ||
        !(labels.includes(category) || (!ai && category === ''))) return 400;
    const row = snapshot.items.find(item => item.id === id);
    if (!row) return 404;
    const primary = classify(row, snapshot.accounts.find(a => a.id === row.account));
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = current.get(id) ?? {manual: null, prediction: null, rev: 0};
      // A prediction is a one-time suggestion for an unclassified row. It
      // cannot compete with explicit corrections, even across two devices.
      if (rev !== previous.rev || (ai && (primary !== 'other' || previous.manual || previous.prediction))) {
        db.exec('ROLLBACK');
        return 409;
      }
      append.run(id, rev + 1, Math.floor(Date.now() / 1000), previous.manual, previous.prediction);
      save.run(id, ai ? null : (category || null), ai ? category : previous.prediction, rev + 1);
      db.exec('COMMIT');
      cached = undefined;
      return 200;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  return {annotate, change, version: () => version.get().n, close: () => db.close()};
}
module.exports = {categories, classify, project, labels};

'use strict';
const {DatabaseSync} = require('node:sqlite');

const {signals, facets} = require('./facets.cjs');
const {itinerary, tripFor} = require('./trips.cjs');

const labels = Object.freeze(['warm', 'support', 'sponsor', 'finance', 'travel', 'updates', 'personal', 'other']);

// One primary view per message. No rule changes Inbox membership, read status,
// sender trust, eligibility for cleanup or the right to send.
function classify(row, account, hints = signals(row)) {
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

  // Invitations to test software can carry a generic "partnership" signal.
  // Resolve a concrete service event before any broad routing hints.
  if (hints.release || hints.notice === 'service') return 'updates';

  const pitch = /\b(?:sponsorship (?:request|proposal|inquir(?:y|ies)|opportunity|offer)|(?:brand|paid|video|podcast|creator|commercial) (?:partnership|sponsorship|collab(?:oration)?|integration|opportunity)|(?:your|a) (?:rate card|media kit)|sponsor (?:a |your |the )?(?:next )?(?:podcast|video|newsletter|channel|episode)|partnership (?:proposal|opportunity))\b/.test(text);
  if (!bulk && (pitch || row.reason === 'P') && !/\bsponsored (?:by|content)\b/.test(subject)) return 'sponsor';

  const promotion = /\b(?:sale|deals|limited time|discount|promo code|earn points|save (?:up to )?\d+|\d+% off|special offer)\b/.test(subject);
  if (!promotion && itinerary(subject, compact(row.snippet))) return 'travel';
  if (promotion || (bulk && ['offers','newsletters'].includes(hints.notice) &&
      !/\b(?:invoice|payment|refund|receipt|statement|order (?:confirmed|shipped))\b/.test(subject))) return 'updates';
  const vague = !automatic && /^thank(?:s| you) for (?:your |the )?(?:order|purchase)[!. ]*$/.test(subject)
    && !row.snippet;
  if ((hints.money && !vague) || (!bulk && row.reason === 'B')) return 'finance';
  if (bulk || hints.notice) return 'updates';
  if (helpDesk && !automatic) return 'support';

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

function categories(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA synchronous=FULL; PRAGMA busy_timeout=2500; ' +
    'CREATE TABLE IF NOT EXISTS categories(id TEXT PRIMARY KEY, manual TEXT, prediction TEXT, rev INTEGER NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS category_history(id TEXT, rev INTEGER, at INTEGER NOT NULL, manual TEXT, prediction TEXT, PRIMARY KEY(id,rev));');
  db.exec(`
    CREATE TABLE IF NOT EXISTS reply_history(
      id TEXT NOT NULL, rev INTEGER NOT NULL CHECK(rev>0),
      state TEXT NOT NULL CHECK(state IN ('auto','open','cleared')),
      at INTEGER NOT NULL, PRIMARY KEY(id,rev));
    CREATE TRIGGER IF NOT EXISTS reply_no_delete BEFORE DELETE ON reply_history
      BEGIN SELECT RAISE(ABORT,'reply history is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS reply_no_update BEFORE UPDATE ON reply_history
      BEGIN SELECT RAISE(ABORT,'reply history is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS reply_next BEFORE INSERT ON reply_history
      WHEN NEW.rev != (SELECT coalesce(max(rev),0)+1 FROM reply_history WHERE id=NEW.id)
      BEGIN SELECT RAISE(ABORT,'reply history is append-only'); END;
  `);
  const decisions = db.prepare('SELECT id, state, rev FROM reply_history JOIN ' +
    '(SELECT id,max(rev) AS rev FROM reply_history GROUP BY id) USING(id,rev)');
  const latest = db.prepare('SELECT coalesce(max(rev),0) AS rev FROM reply_history WHERE id=?');
  const replySave = db.prepare('INSERT INTO reply_history(id,rev,state,at) VALUES(?,?,?,?)');
  const all = db.prepare('SELECT id, manual, prediction, rev FROM categories');
  const current = db.prepare('SELECT manual, prediction, rev FROM categories WHERE id=?');
  const append = db.prepare('INSERT INTO category_history(id,rev,at,manual,prediction) VALUES(?,?,?,?,?)');
  const version = db.prepare('SELECT COALESCE(SUM(rev),0)+(SELECT count(*) FROM reply_history) AS n FROM categories');
  const save = db.prepare('INSERT INTO categories(id,manual,prediction,rev) VALUES(?,?,?,?) ' +
      'ON CONFLICT(id) DO UPDATE SET manual=excluded.manual,prediction=excluded.prediction,rev=excluded.rev');
  let cached, derived, lastVersion;
  function annotate(snapshot) {
    const revision = version.get().n;
    if (cached === snapshot && lastVersion === revision) return derived;
    const items = project(snapshot.items, snapshot.accounts, all.all(), decisions.all());
    cached = snapshot;
    lastVersion = revision;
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

  function replyState(input, snapshot) {
    if (!input || typeof input !== 'object' || Object.keys(input).sort().join() !== 'id,rev,state') return 400;
    const {id, rev, state} = input;
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id) ||
        !Number.isSafeInteger(rev) || rev < 0 || rev >= Number.MAX_SAFE_INTEGER ||
        !['open','cleared','auto'].includes(state)) return 400;
    if (!snapshot.items.some(row => row.id === id)) return 404;
    db.exec('BEGIN IMMEDIATE');
    try {
      if (latest.get(id).rev !== rev) {
        db.exec('ROLLBACK');
        return 409;
      }
      replySave.run(id, rev + 1, state, Math.floor(Date.now()/1000));
      db.exec('COMMIT');
      cached = undefined;
      return 200;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
  return {annotate, change, replyState, version: () => version.get().n, close: () => db.close()};
}
module.exports = {categories, classify, project, labels};

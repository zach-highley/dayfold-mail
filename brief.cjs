'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {homedir} = require('node:os');
const {DatabaseSync} = require('node:sqlite');
const {labels,project} = require('./categories.cjs');
const inboxPolicy = require('./public/inbox-policy.js');

const DAY = 86400;
const reasonNames = new Map([
  ['C', 'timeSensitive'], ['S', 'accountOrService'], ['P', 'partnership'],
  ['B', 'billing'], ['A', 'request'], ['D', 'upcoming'], ['attention', 'alert']
]);

function freshness(snapshot, nowSec) {
  if (![nowSec, snapshot?.at, snapshot?.indexTime].every(t => Number.isSafeInteger(t) && t > 0))
    return {status: 'unavailable'};
  const age = nowSec - snapshot.at, indexAge = nowSec - snapshot.indexTime;
  if (age < -60 || indexAge < -60) return {status: 'unavailable'};
  if (age >= DAY) return {status: 'expired'};
  return {
    status: age >= 360 || indexAge > 3600 ? 'stale' : 'fresh',
    snapshotAgeSec: Math.max(0, age), indexAgeSec: Math.max(0, indexAge),
    expiresInSec: DAY - age
  };
}

function summarize(snapshot, choices, nowSec) {
  const state = freshness(snapshot, nowSec);
  if (!state.expiresInSec) return state;
  const {items, accounts} = snapshot;
  if (![items, accounts, choices].every(Array.isArray)) return {status: 'unavailable'};

  const byId = new Map();
  for (const c of choices) {
    if (!c || typeof c.id !== 'string' || byId.has(c.id) ||
        !Number.isSafeInteger(c.later) || c.later < 0 || (c.done && c.later) ||
        (c.rev !== undefined && (!Number.isSafeInteger(c.rev) || c.rev < 0)) ||
        (c.keep != null && ![0, 1, false, true].includes(c.keep)) ||
        ![0, 1, false, true].includes(c.done) || ![0, 1, false, true].includes(c.star))
      return {status: 'unavailable'};
    byId.set(c.id, c);
  }
  const focusReasons = {returned: 0, pinned: 0, ...Object.fromEntries(
    Array.from(reasonNames.values(), name => [name, 0])), unknown: 0};
  const result = {...state, accounts: accounts.length, total: items.length,
    inbox: 0, focus: 0, other: 0, later: 0, done: 0, pinned: 0, unread: 0,
    old: 0, routine: 0, flagged: 0, archived: 0, filteredOnly: 0, needsReply: 0, focusReasons,
    categories: Object.fromEntries(labels.map(key => [key, 0])),
    subfilters: {
      finance: {bills: 0, purchases: 0, receipts: 0, refunds: 0, statements: 0, other: 0},
      updates: {developer: 0, newsletters: 0, service: 0, offers: 0, other: 0}
    },
    categorySources: {rules: 0, manual: 0, ai: 0}};
  const ids = new Set();
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || ids.has(item.id) || !Number.isSafeInteger(item.time))
      return {status: 'unavailable'};
    ids.add(item.id);
    const c = byId.get(item.id) || {};
    const row = {...item, rev: c.rev ?? 0, keep: !!(c.keep ?? c.rev),
      star: !!c.star, later: c.later ?? 0, done: !!c.done, autoArchive: c.autoArchive === 1 || c.autoArchive === true};
    row.done = inboxPolicy.archived(row);
    // These views overlap and include archived mail. Only fixed labels can
    // become output keys. In particular, never group travel by trip or place.
    const category = labels.includes(row.category) ? row.category : 'other';
    result.categories[category]++;
    const counts = result.subfilters[category];
    if (counts) {
      const key = typeof row.subfilter === 'string' && Object.hasOwn(counts, row.subfilter) ? row.subfilter : 'other';
      counts[key]++;
    }
    const source = ['manual', 'ai', 'rules'].includes(row.categorySource) ? row.categorySource : 'rules';
    result.categorySources[source]++;
    const pinned = row.star || row.flagged;
    if (pinned) result.flagged++;
    if (row.needsReply === true) result.needsReply++;
    if (row.done) result.archived++;
    if (pinned && !row.done) result.pinned++;
    if (row.later > nowSec) result.later++;
    if (!inboxPolicy.keepInInbox(row, snapshot.delivery, nowSec)) {
      if (inboxPolicy.filterOnly(row, snapshot.delivery)) result.filteredOnly++;
      continue;
    }
    result.inbox++;
    if (row.unread) result.unread++;
    if (row.old) result.old++;
    if (row.old && row.routine) result.routine++;

    // One reason per Focus message. Input strings are never output keys.
    if (row.later > 0 && row.later <= nowSec) focusReasons.returned++;
    else if (pinned) focusReasons.pinned++;
    else if (row.needsReply === true) focusReasons.request++;
    else if (row.priority && row.time > nowSec - 7 * DAY)
      focusReasons[reasonNames.get(row.reason) ?? 'unknown']++;
    else { result.other++; continue; }
    result.focus++;
  }
  result.done = result.archived;
  return result;
}

function readDatabase(file, read) {
  const db = new DatabaseSync(file, {readOnly: true});
  try { return read(db); }
  finally { db.close(); }
}

function hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
}

function readChoices(db) {
  if (hasTable(db, 'choice_retention')) {
    const projection = hasTable(db, 'choice_cleanup') ?
      'EXISTS(SELECT 1 FROM choice_cleanup a WHERE a.id=c.id AND a.rev=c.rev AND c.done=1)' : '0';
    return db.prepare('SELECT c.id,star,later,done,c.rev,keep,' + projection + ' AS autoArchive ' +
      'FROM choices c LEFT JOIN choice_retention USING(id,rev)').all();
  }
  // Older stores have neither retention history nor an explicit keep flag.
  const rev = db.prepare('PRAGMA table_info(choices)').all().some(c => c.name === 'rev');
  return db.prepare(rev ? 'SELECT id,star,later,done,rev FROM choices' :
    'SELECT id,star,later,done FROM choices').all();
}

function readCategories(db) {
  db.exec('BEGIN');
  const saved = db.prepare('SELECT id,manual,prediction,rev FROM categories').all();
  const replies = hasTable(db, 'reply_history') ? db.prepare(`
    SELECT id,rev,state FROM reply_history JOIN
      (SELECT id,max(rev) AS rev FROM reply_history GROUP BY id) USING(id,rev)
  `).all() : [];
  db.exec('COMMIT');
  return {saved, replies};
}

function readDelivery(db) {
  const row = db.prepare('SELECT revision,filter_only FROM delivery_history ORDER BY revision DESC LIMIT 1').get();
  if (row) return {revision: row.revision, filterOnly: JSON.parse(row.filter_only)};
}

function readBrief(root = path.join(homedir(), '.local/state/dayfold-mail')) {
  const snapshot = JSON.parse(fs.readFileSync(path.join(root, 'inbox.json'), 'utf8'));
  const nowSec = Math.floor(Date.now() / 1000);
  const state = freshness(snapshot, nowSec);
  if (!state.expiresInSec) return state;

  const choices = readDatabase(path.join(root, 'choices.sqlite'), readChoices);
  const categoriesFile = path.join(root, 'categories.sqlite');
  const deliveryFile = path.join(root, 'delivery.sqlite');
  const {saved, replies} = fs.statSync(categoriesFile, {throwIfNoEntry: false}) ?
    readDatabase(categoriesFile, readCategories) : {saved: [], replies: []};
  const delivery = fs.statSync(deliveryFile, {throwIfNoEntry: false}) ?
    readDatabase(deliveryFile, readDelivery) : undefined;
  const items = project(snapshot.items, snapshot.accounts, saved, replies);
  const displayFile = path.join(root, 'preferences.sqlite');
  if (fs.statSync(displayFile, {throwIfNoEntry: false})) {
    const marks = readDatabase(displayFile, db => hasTable(db, 'mark_history') ?
      db.prepare('SELECT id,state FROM mark_history JOIN ' +
      '(SELECT id,max(rev) AS rev FROM mark_history GROUP BY id) USING(id,rev)').all() : []);
    const overrides = new Map(marks.map(m => [m.id,m.state]));
    for (const item of items) {
      const value = overrides.get(item.id);
      item.providerUnread = item.unread;
      if (value === 'read' || value === 'unread') item.unread = value === 'unread';
    }
  }
  return summarize({...snapshot, items, delivery}, choices, nowSec);
}

if (require.main === module) {
  // Keep Node 22's experimental SQLite warning (and --trace-warnings) off the CLI.
  process.removeAllListeners('warning');
  let result;
  try { result = readBrief(); }
  catch { result = {status: 'unavailable'}; }
  process.exitCode = result.expiresInSec ? 0 : 1;
  process.stdout.write(JSON.stringify(result) + '\n');
}

module.exports = {summarize, readBrief};

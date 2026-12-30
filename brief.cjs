'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {homedir} = require('node:os');
const {labels,project} = require('./categories.cjs');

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
        ![0, 1, false, true].includes(c.done) || ![0, 1, false, true].includes(c.star))
      return {status: 'unavailable'};
    byId.set(c.id, c);
  }
  const focusReasons = {returned: 0, pinned: 0, ...Object.fromEntries(
    Array.from(reasonNames.values(), name => [name, 0])), unknown: 0};
  const result = {...state, accounts: accounts.length, total: items.length,
    inbox: 0, focus: 0, other: 0, later: 0, done: 0, pinned: 0, unread: 0,
    old: 0, routine: 0, flagged: 0, focusReasons,
    categories: Object.fromEntries(labels.map(key => [key, 0])),
    categorySources: {rules: 0, manual: 0, ai: 0}};
  const ids = new Set();
  for (const row of items) {
    if (!row || typeof row.id !== 'string' || ids.has(row.id) || !Number.isSafeInteger(row.time))
      return {status: 'unavailable'};
    ids.add(row.id);
    const choice = byId.get(row.id);
    const pinned = choice?.star || row.flagged;
    if (pinned) result.flagged++;
    if (choice?.done) { result.done++; continue; }
    // Retain legacy counts for clients that excluded Done flags.
    if (pinned) result.pinned++;
    if (choice?.later > nowSec) { result.later++; continue; }

    result.inbox++;
    result.categories[labels.includes(row.category) ? row.category : 'other']++;
    const source = ['manual', 'ai', 'rules'].includes(row.categorySource) ? row.categorySource : 'rules';
    result.categorySources[source]++;
    if (row.unread) result.unread++;
    if (row.old) result.old++;
    if (row.old && row.routine) result.routine++;

    // One reason per Focus message. Input strings are never output keys.
    if (choice?.later > 0) focusReasons.returned++;
    else if (pinned) focusReasons.pinned++;
    else if (row.priority && row.time > nowSec - 7 * DAY)
      focusReasons[reasonNames.get(row.reason) ?? 'unknown']++;
    else { result.other++; continue; }
    result.focus++;
  }
  return result;
}

function readBrief() {
  const root = path.join(homedir(), '.local/state/dayfold-mail');
  const snapshot = JSON.parse(fs.readFileSync(path.join(root, 'inbox.json'), 'utf8'));
  const nowSec = Math.floor(Date.now() / 1000);
  const state = freshness(snapshot, nowSec);
  if (!state.expiresInSec) return state;

  const {DatabaseSync} = require('node:sqlite');
  const db = new DatabaseSync(path.join(root, 'choices.sqlite'), {readOnly: true});
  try {
    const choices = db.prepare('SELECT id, star, later, done FROM choices').all();
    const categoriesFile = path.join(root, 'categories.sqlite');
    let saved = [];
    if (fs.existsSync(categoriesFile)) {
      const index = new DatabaseSync(categoriesFile, {readOnly: true});
      try { saved = index.prepare('SELECT id,manual,prediction,rev FROM categories').all(); }
      finally { index.close(); }
    }
    return summarize({...snapshot, items: project(snapshot.items, snapshot.accounts, saved)}, choices, nowSec);
  } finally {
    db.close();
  }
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

module.exports = {summarize};

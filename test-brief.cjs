'use strict';
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {summarize, readBrief} = require('./brief.cjs');
const policy = require('./public/inbox-policy.js');

const now = 1800000000, week = 7 * 86400;
const marker = 'TEST_PRIVATE@example.invalid';
const snapshot = {
  at: now - 100, indexTime: now - 200, accounts: [{id: marker, address: marker}],
  items: [
    {id: '1', time: now - week, priority: true, reason: 'C', unread: true},
    {id: '2', time: now - week + 1, priority: true, reason: 'A'},
    {id: '3', time: 1, flagged: true, old: true},
    {id: '4', time: 1, old: true, routine: true},
    {id: '5', time: now, priority: true, reason: 'B', flagged: true},
    {id: '6', time: now, flagged: true, unread: true},
    {id: '7', time: now, flagged: true, unread: true},
    {id: '8', time: 1, old: true},
    {id: marker, time: now, priority: true, reason: marker, subject: marker, snippet: marker}
  ]
};
const choices = [
  {id: '5', star: 1, later: now, done: 0},
  {id: '6', star: 0, later: now + 1, done: 0},
  {id: '7', star: 0, later: 0, done: 1},
  {id: '8', star: 1, later: 0, done: 0},
  {id: 'gone', star: 1, later: 0, done: 0}
];
const original = JSON.stringify({snapshot, choices});
assert.deepEqual(summarize(snapshot, choices, now), {
  status: 'fresh', snapshotAgeSec: 100, indexAgeSec: 200, expiresInSec: 86300,
  accounts: 1, total: 9, inbox: 8, focus: 6, other: 2, later: 1, done: 1,
  pinned: 4, unread: 2, old: 3, routine: 1, flagged: 5, archived: 1, filteredOnly: 0, needsReply: 0,
  categories: {warm:0,support:0,sponsor:0,finance:0,travel:0,updates:0,personal:0,other:9},
  subfilters: {
    finance: {bills:0,purchases:0,receipts:0,refunds:0,statements:0,other:0},
    updates: {developer:0,newsletters:0,service:0,offers:0,other:0}
  },
  categorySources: {rules:9,manual:0,ai:0},
  focusReasons: {returned: 1, pinned: 3, timeSensitive: 0, accountOrService: 0,
    partnership: 0, billing: 0, request: 1, upcoming: 0, alert: 0, unknown: 1}
});
assert.equal(JSON.stringify({snapshot, choices}), original);
const check = patch => summarize({...snapshot, ...patch}, choices, now);
assert.equal(check({at: now - 359, indexTime: now - 3600}).status, 'fresh');
assert.equal(check({at: now - 360}).status, 'stale');
assert.equal(check({indexTime: now - 3601}).status, 'stale');
assert.equal(check({at: now - 86399}).expiresInSec, 1);
assert.deepEqual(check({at: now - 86400}), {status: 'expired'});
assert.deepEqual(check({at: now + 61}), {status: 'unavailable'});
assert.deepEqual(check({at: marker}), {status: 'unavailable'});
assert.deepEqual(check({items: [null]}), {status: 'unavailable'});
assert.deepEqual(summarize(snapshot, [{id: marker, done: 1, later: 1, star: 0}], now),
  {status: 'unavailable'});
for (const reason of ['__proto__', 'constructor', marker]) {
  const result = check({items: [{id: marker, time: now, priority: true, reason}]});
  assert.equal(result.focusReasons.unknown, 1);
  assert(!JSON.stringify(result).includes(reason));
}

// Mixed flags, reminders and archives are independent views. Ensure the
// aggregate follows the same policy as the browser for each individual row.
const base = {time: now, category: 'updates', categorySource: 'rules', subfilter: 'newsletters',
  flagged: false, important: false, priority: false, reason: '', needsReply: false, protected: false};
const prefs = {revision: 2, filterOnly: ['updates', 'finance']};
for (const props of [{}, {flagged: true}, {important: true}, {protected: true}, {needsReply: true},
    {categorySource: 'ai'}, {subfilter: 'service'}, {category: 'finance'}, {category: 'travel'}]) {
  for (const change of [{}, {done: 1}, {star: 1}, {later: now + 5}, {later: now - 5}, {rev: 1},
      {rev: 2, keep: false}, {rev: 2, keep: true}]) {
    const row = {...base, ...props, id: marker};
    const c = {id: marker, done: 0, star: 0, later: 0, rev: 0, ...change};
    const merged = {...row, ...c, keep: c.keep ?? !!c.rev};
    const result = summarize({...snapshot, items: [row], delivery: prefs}, [c], now);
    assert.equal(result.inbox, +policy.keepInInbox(merged, prefs, now));
    assert.equal(result.filteredOnly, +policy.filterOnly(merged, prefs));
    assert.equal(result.needsReply, +row.needsReply);
    assert.equal(result.categories[row.category], 1);
    assert.equal(result.archived, c.done);
  }
}

const privateFields = check({items: [marker, 'constructor', '__proto__'].map((key, i) => ({
  ...base, id: key, trip: {place: marker, year: 2099}, category: ['travel', 'finance', 'updates'][i],
  subfilter: key, categorySource: key, sender: marker, snippet: marker
}))});
assert.equal(privateFields.subfilters.finance.other, 1);
assert.equal(privateFields.subfilters.updates.other, 1);
assert.equal(privateFields.categories.travel, 1);
assert.equal(privateFields.categorySources.rules, 3);
for (const text of [marker, '__proto__', 'constructor', '2099']) assert(!JSON.stringify(privateFields).includes(text));

// Run the CLI in a synthetic home, including failure paths that could reveal data.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'TEST-brief-'));
const root = path.join(home, '.local/state/dayfold-mail');
const file = path.join(root, 'inbox.json'), dbFile = path.join(root, 'choices.sqlite');
function run(exitCode) {
  const cli = spawnSync(process.execPath, ['--trace-warnings', path.join(__dirname, 'brief.cjs')],
    {env: {HOME: home}, encoding: 'utf8'});
  assert.equal(cli.status, exitCode);
  assert.equal(cli.stderr, '');
  assert(!cli.stdout.includes(marker) && !cli.stdout.includes(home));
  const result = JSON.parse(cli.stdout);
  assert.equal(cli.stdout, JSON.stringify(result) + '\n');
  return result;
}
function files() {
  return fs.readdirSync(root).sort().map(name => [name, fs.readFileSync(path.join(root, name))]);
}
function fixture(database, sql) {
  const db = new DatabaseSync(path.join(root, database));
  try { db.exec(sql); }
  finally { db.close(); }
}
function checkPreferences() {
  const current = snapshotWithAge(10);
  current.items = ['archive', 'keep', 'release', 'legacy', 'ask', 'clear', 'auto', 'filter'].map(id => ({
    id, account: marker, sender: 'person@example.test', snippet: marker, time: current.at,
    flagged: false, priority: false, important: false, reason: '', unread: true,
    subject: id === 'archive' ? 'Receipt for TEST' :
      ['clear', 'auto'].includes(id) ? 'Could you review the TEST release notes?' : 'Weekly newsletter'
  }));
  fs.writeFileSync(file, JSON.stringify(current));
  fixture('choices.sqlite', `
    ALTER TABLE choices ADD COLUMN rev INTEGER DEFAULT 0;
    INSERT INTO choices VALUES
      ('archive',1,0,1,1),('keep',0,0,0,2),('release',0,0,0,2),('legacy',0,0,0,1);
  `);
  fixture('categories.sqlite', `
    CREATE TABLE categories(id TEXT PRIMARY KEY, manual TEXT, prediction TEXT, rev INTEGER);
    INSERT INTO categories VALUES ('archive','finance',NULL,1);
    INSERT INTO categories SELECT id,'updates',NULL,1 FROM (
      SELECT 'keep' AS id UNION SELECT 'release' UNION SELECT 'legacy' UNION SELECT 'ask'
      UNION SELECT 'clear' UNION SELECT 'auto' UNION SELECT 'filter'
    );
  `);
  fixture('delivery.sqlite', `
    CREATE TABLE delivery_history(revision INTEGER PRIMARY KEY, at INTEGER, undo INTEGER, filter_only TEXT);
    INSERT INTO delivery_history VALUES (1,20,0,'[]'), (2,10,0,'["updates"]');
  `);
  // Legacy choices with revisions but no retention history stay in Inbox.
  const legacy = run(0);
  assert.equal(legacy.archived, 1);
  assert.equal(legacy.categories.finance, 1);
  assert.equal(legacy.categories.updates, 7);
  assert.equal(legacy.categorySources.manual, 8);
  assert(legacy.inbox >= 3 && legacy.filteredOnly >= 1);
  fixture('choices.sqlite', `
    CREATE TABLE choice_retention(id TEXT, rev INTEGER, keep INTEGER, PRIMARY KEY(id,rev));
    INSERT INTO choice_retention VALUES ('keep',1,0),('keep',2,1),('release',1,1),('release',2,0);
  `);
  fixture('categories.sqlite', `
    CREATE TABLE reply_history(id TEXT, rev INTEGER, state TEXT, at INTEGER, PRIMARY KEY(id,rev));
    INSERT INTO reply_history VALUES ('archive',1,'open',1),('ask',1,'cleared',20),('ask',2,'open',10),
      ('clear',1,'open',20),('clear',2,'cleared',10),('auto',1,'cleared',20),('auto',2,'auto',10);
  `);
  const before = files();
  const updated = run(0);
  assert.equal(updated.needsReply, 3); // Explicit, automatic and archived.
  assert.equal(updated.inbox, 4); // Retained, legacy, open and automatic.
  assert.equal(updated.unread, 4);
  assert.equal(updated.filteredOnly, 3); // Released, cleared and untouched.
  assert.equal(updated.archived, 1);
  assert.equal(updated.done, updated.archived);
  assert.equal(updated.flagged, 1);
  assert.equal(updated.subfilters.finance.receipts, 1);
  assert.equal(updated.subfilters.updates.newsletters, 5);
  assert.equal(updated.subfilters.updates.developer, 2);
  assert.equal(readBrief(root).inbox, updated.inbox);
  assert.deepEqual(files(), before);

  fixture('delivery.sqlite', "INSERT INTO delivery_history VALUES (3,1,1,'[]')");
  const undone = run(0);
  assert.equal(undone.inbox, 7);
  assert.equal(undone.filteredOnly, 0);
  assert.deepEqual(undone.categories, updated.categories);
  // Restoring protection changes the view only. A later explicit archive wins.
  fixture('choices.sqlite', "CREATE TABLE choice_cleanup(id TEXT PRIMARY KEY,rev INTEGER); INSERT INTO choice_cleanup VALUES ('archive',1)");
  const protectedBrief = run(0);
  assert.equal(protectedBrief.archived,0);
  assert.equal(protectedBrief.inbox,8);
  assert.equal(protectedBrief.pinned,1);
  fixture('choices.sqlite', "UPDATE choices SET rev=2 WHERE id='archive'");
  assert.equal(run(0).archived,1);
  fs.writeFileSync(path.join(root, 'delivery.sqlite'), marker);
  assert.deepEqual(run(1), {status: 'unavailable'});
}
try {
  assert.deepEqual(run(1), {status: 'unavailable'});
  assert(!fs.existsSync(root));
  fs.mkdirSync(root, {recursive: true, mode: 0o700});
  fs.writeFileSync(file, marker);
  assert.deepEqual(run(1), {status: 'unavailable'});
  fs.writeFileSync(file, JSON.stringify(snapshotWithAge(86410)));
  assert.deepEqual(run(1), {status: 'expired'});
  fs.writeFileSync(file, JSON.stringify(snapshotWithAge(10)));
  assert.deepEqual(run(1), {status: 'unavailable'});
  assert(!fs.existsSync(dbFile));
  const db = new DatabaseSync(dbFile);
  db.exec('CREATE TABLE choices(id TEXT PRIMARY KEY, star INTEGER, later INTEGER, done INTEGER)');
  db.prepare('INSERT INTO choices VALUES (?,0,0,1)').run(marker);
  db.close();
  const before = [fs.readFileSync(file), fs.readFileSync(dbFile), fs.readdirSync(root)];
  const result = run(0);
  assert.equal(result.status, 'fresh');
  assert.equal(result.done, 1);
  assert.equal(result.inbox, 0);
  assert.deepEqual([fs.readFileSync(file), fs.readFileSync(dbFile), fs.readdirSync(root)], before);
  checkPreferences();
  fs.writeFileSync(dbFile, marker);
  assert.deepEqual(run(1), {status: 'unavailable'});
} finally {
  fs.rmSync(home, {recursive: true, force: true});
}
function snapshotWithAge(age) {
  const at = Math.floor(Date.now() / 1000) - age;
  return {...snapshot, at, indexTime: at, items: [{id: marker, time: at, subject: marker}]};
}
console.log('TEST aggregate brief, freshness, expiry, privacy and read-only state passed');

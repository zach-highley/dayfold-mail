'use strict';
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {summarize} = require('./brief.cjs');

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
  accounts: 1, total: 9, inbox: 7, focus: 5, other: 2, later: 1, done: 1,
  pinned: 4, unread: 1, old: 3, routine: 1, flagged: 5,
  categories: {warm:0,support:0,sponsor:0,finance:0,travel:0,updates:0,personal:0,other:7},
  categorySources: {rules:7,manual:0,ai:0},
  focusReasons: {returned: 1, pinned: 2, timeSensitive: 0, accountOrService: 0,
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

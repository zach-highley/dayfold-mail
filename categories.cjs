'use strict';
const {DatabaseSync} = require('node:sqlite');

const {labels, classify, project} = require('./sorting.cjs');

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

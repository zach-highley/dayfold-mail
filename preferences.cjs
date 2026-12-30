'use strict';
const {DatabaseSync} = require('node:sqlite');
const outgoingSender = require('./public/sender.js');

const ok = value => ({status:200, value});
const validTime = n => Number.isSafeInteger(n) && n >= 0;
const revision = n => validTime(n) && n < Number.MAX_SAFE_INTEGER;
const messageID = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
const fields = (input, names) => input && typeof input === 'object' && !Array.isArray(input) &&
  Object.keys(input).length === names.length && names.every(k => Object.hasOwn(input, k));

function preferences(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout=2500;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS preference_history(
      revision INTEGER PRIMARY KEY CHECK(revision > 0), at INTEGER NOT NULL,
      seasonal INTEGER NOT NULL CHECK(seasonal IN (0,1)),
      mark_opened INTEGER NOT NULL CHECK(mark_opened IN (0,1))
    );
    CREATE TABLE IF NOT EXISTS sender_history(
      revision INTEGER PRIMARY KEY CHECK(revision>0), at INTEGER NOT NULL,
      account TEXT NOT NULL CHECK(length(account)<=32 AND account NOT GLOB '*[^a-zA-Z0-9_-]*')
    );
    CREATE TRIGGER IF NOT EXISTS sender_next BEFORE INSERT ON sender_history
      WHEN NEW.revision != (SELECT coalesce(max(revision),0)+1 FROM sender_history)
      BEGIN SELECT RAISE(ABORT,'sender history is append-only'); END;
    CREATE TABLE IF NOT EXISTS mark_history(
      entry INTEGER PRIMARY KEY CHECK(entry > 0),
      id TEXT NOT NULL CHECK(length(id)=32 AND id NOT GLOB '*[^0-9a-f]*'),
      rev INTEGER NOT NULL CHECK(rev > 0), at INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('read','unread','provider')),
      automatic INTEGER NOT NULL CHECK(automatic=0 OR (automatic=1 AND rev=1 AND state='read')),
      UNIQUE(id,rev)
    );
    CREATE TRIGGER IF NOT EXISTS preference_next BEFORE INSERT ON preference_history
      WHEN NEW.revision != (SELECT coalesce(max(revision),0)+1 FROM preference_history)
      BEGIN SELECT RAISE(ABORT,'preference history is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS mark_next BEFORE INSERT ON mark_history
      WHEN NEW.entry != (SELECT coalesce(max(entry),0)+1 FROM mark_history)
        OR NEW.rev != (SELECT coalesce(max(rev),0)+1 FROM mark_history WHERE id=NEW.id)
      BEGIN SELECT RAISE(ABORT,'mark history is append-only'); END;
  `);
  for (const table of ['preference_history','mark_history','sender_history']) {
    for (const action of ['DELETE','UPDATE']) {
      db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_no_${action} BEFORE ${action} ON ${table}
        BEGIN SELECT RAISE(ABORT,'history is append-only'); END;`);
    }
  }

  // Revision counters are independent. The aggregate only invalidates cached snapshots.
  const version = db.prepare(`SELECT (SELECT coalesce(max(revision),0) FROM preference_history)
    + (SELECT coalesce(max(revision),0) FROM sender_history)
    + (SELECT coalesce(max(entry),0) FROM mark_history) AS value`);
  const sender = db.prepare('SELECT revision,account FROM sender_history ORDER BY revision DESC LIMIT 1');
  const saveSender = db.prepare('INSERT INTO sender_history(revision,at,account) VALUES(?,?,?)');
  const latest = db.prepare('SELECT revision,seasonal,mark_opened FROM preference_history ORDER BY revision DESC LIMIT 1');
  const save = db.prepare('INSERT INTO preference_history(revision,at,seasonal,mark_opened) VALUES(?,?,?,?)');
  const prior = db.prepare('SELECT rev,state FROM mark_history WHERE id=? ORDER BY rev DESC LIMIT 1');
  const append = db.prepare(`INSERT INTO mark_history(entry,id,rev,at,state,automatic)
    SELECT coalesce(max(entry),0)+1,?,?,?,?,? FROM mark_history`);
  const current = db.prepare(`SELECT m.id,m.rev,m.state FROM json_each(?) active
    JOIN mark_history m ON m.id=active.value AND m.rev=(
      SELECT max(rev) FROM mark_history WHERE id=active.value
    ) ORDER BY active.key`);

  function read() {
    const row = latest.get();
    return row ? {revision:row.revision, seasonal:!!row.seasonal, markOpened:!!row.mark_opened} :
      {revision:0, seasonal:true, markOpened:true};
  }

  function transaction(write) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = write();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  function change(input, now) {
    if (!fields(input, ['revision','seasonal','markOpened']) || !validTime(now) || !revision(input.revision) ||
        typeof input.seasonal !== 'boolean' || typeof input.markOpened !== 'boolean') return {status:400};
    const {revision:rev, seasonal, markOpened} = input;
    return transaction(() => {
      const before = read();
      if (rev !== before.revision) return {status:409};
      if (before.seasonal === seasonal && before.markOpened === markOpened) return ok(before);
      save.run(rev+1, now, +seasonal, +markOpened);
      return ok({revision:rev+1, seasonal, markOpened});
    });
  }

  function senderPreference() {
    return {...(sender.get() || {revision:0,account:''})};
  }

  function changeSender(input, snapshot, now) {
    if (!validTime(now) || !outgoingSender.valid(input,snapshot)) return {status:400};
    return transaction(() => {
      const before = senderPreference();
      if (before.revision !== input.revision) return {status:409};
      if (before.account !== input.account) saveSender.run(input.revision+1,now,input.account);
      return ok(senderPreference());
    });
  }

  function mark(input, ids, now) {
    const automatic = !!input && Object.hasOwn(input, 'automatic');
    if (!fields(input, automatic ? ['id','rev','state','automatic'] : ['id','rev','state']) ||
        !validTime(now) || !revision(input.rev) || !messageID(input.id) || !(ids instanceof Set) ||
        !ids.has(input.id) || !['read','unread','provider'].includes(input.state) ||
        (automatic && (input.automatic !== true || input.state !== 'read'))) return {status:400};
    const {id, rev, state} = input;
    return transaction(() => {
      const before = prior.get(id);
      if (rev !== (before?.rev ?? 0)) return {status:409};
      // An explicit return to provider status is a durable choice, even at revision zero.
      // Check both eligibility conditions under the same lock as the insert.
      if (automatic && (before || !read().markOpened)) return {status:409};
      if (before?.state === state) return ok({id, rev, state});
      append.run(id, rev+1, now, state, +automatic);
      return ok({id, rev:rev+1, state});
    });
  }

  function marks(ids) {
    if (!(ids instanceof Set) || !ids.size) return [];
    return current.all(JSON.stringify([...ids].filter(messageID))).map(row => ({...row}));
  }

  return {read, change, marks, mark, senderPreference, changeSender,
    version:() => version.get().value, close:() => db.close()};
}

module.exports = {preferences};

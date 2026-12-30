'use strict';
const {DatabaseSync} = require('node:sqlite');
const policy = require('./public/inbox-policy.js');

const eligible = [...policy.parents, ...policy.subfilters];
const valid = n => Number.isSafeInteger(n) && n >= 0;
const ok = value => ({status:200, value});

function validChange(input, now) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !valid(now) ||
      !valid(input.revision) || input.revision === Number.MAX_SAFE_INTEGER) return false;
  const undo = input.undo === true;
  const fields = undo ? ['revision', 'undo'] : ['revision', 'category', 'filterOnly'];
  if (Object.keys(input).length !== fields.length || !fields.every(key => Object.hasOwn(input, key))) return false;
  return undo || (eligible.includes(input.category) && typeof input.filterOnly === 'boolean') ||
    (policy.subfilters.includes(input.category) && input.filterOnly === null);
}

function update(current, category, filterOnly) {
  const selected = new Set(current.filterOnly);
  selected.delete(category);
  selected.delete('!' + category);
  if (filterOnly === true) selected.add(category);
  if (filterOnly === false && policy.subfilters.includes(category)) selected.add('!' + category);
  return eligible.map(key => selected.has('!' + key) ? '!' + key : key).filter(key => selected.has(key));
}

// Each change stores the entire small policy. The latest row is authoritative.
// A previous revision is a primary key lookup even after years of changes.
function delivery(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout=2500;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS delivery_history(
      revision INTEGER PRIMARY KEY CHECK(revision > 0),
      at INTEGER NOT NULL,
      undo INTEGER NOT NULL CHECK(undo IN (0,1)),
      filter_only TEXT NOT NULL CHECK(length(filter_only) <= 256 AND json_valid(filter_only))
    );
    CREATE TRIGGER IF NOT EXISTS delivery_keep_rows BEFORE DELETE ON delivery_history
      BEGIN SELECT RAISE(ABORT,'delivery history is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS delivery_keep_values BEFORE UPDATE ON delivery_history
      BEGIN SELECT RAISE(ABORT,'delivery history is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS delivery_next BEFORE INSERT ON delivery_history
      WHEN NEW.revision != (SELECT coalesce(max(revision),0)+1 FROM delivery_history)
      BEGIN SELECT RAISE(ABORT,'delivery history is append-only'); END;
  `);
  const latest = db.prepare('SELECT revision,filter_only FROM delivery_history ORDER BY revision DESC LIMIT 1');
  const previous = db.prepare('SELECT revision,filter_only FROM delivery_history WHERE revision=?');
  const insert = db.prepare('INSERT INTO delivery_history(revision,at,undo,filter_only) VALUES(?,?,?,?)');

  function parse(row) {
    const revision = row?.revision ?? 0;
    const prefs = {revision, filterOnly:row ? JSON.parse(row.filter_only) : []};
    return policy.valid(prefs) ? prefs : {revision, filterOnly:[]};
  }

  function change(input, now) {
    if (!validChange(input, now)) return {status:400};
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = parse(latest.get());
      const {revision, category, filterOnly, undo} = input;
      if (current.revision !== revision || (undo && !revision)) {
        db.exec('ROLLBACK');
        return {status:409};
      }
      if (!undo && policy.setting(category, current) === (filterOnly ?? undefined)) {
        db.exec('ROLLBACK');
        return ok(current);
      }
      const keys = undo ? parse(previous.get(revision - 1)).filterOnly : update(current, category, filterOnly);
      insert.run(revision + 1, now, undo ? 1 : 0, JSON.stringify(keys));
      db.exec('COMMIT');
      return ok({revision:revision + 1, filterOnly:keys});
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  return {read:() => parse(latest.get()), version:() => latest.get()?.revision ?? 0,
    change, close:() => db.close()};
}

module.exports = {delivery};

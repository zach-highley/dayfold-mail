'use strict';
const {validChange}=require('./flagging.cjs');

// Share the choice database so a preference change and a new flag cannot
// race each other. The existing star and archive fields remain authoritative.
function flagStore(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS flag_preferences(
      revision INTEGER PRIMARY KEY CHECK(revision>0), at INTEGER NOT NULL,
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
    );
    CREATE TABLE IF NOT EXISTS automatic_flags(
      id TEXT PRIMARY KEY, at INTEGER NOT NULL,
      reason TEXT NOT NULL CHECK(reason IN ('security','payment','deadline','travel'))
    ) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS flag_preferences_next BEFORE INSERT ON flag_preferences
      WHEN NEW.revision != (SELECT coalesce(max(revision),0)+1 FROM flag_preferences)
      BEGIN SELECT RAISE(ABORT,'flag preferences are append-only'); END;
  `);
  for(const table of ['flag_preferences','automatic_flags'])for(const action of ['DELETE','UPDATE']){
    db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_no_${action} BEFORE ${action} ON ${table}
      BEGIN SELECT RAISE(ABORT,'automatic flag history is append-only'); END;`);
  }
  const current=db.prepare('SELECT revision,enabled FROM flag_preferences ORDER BY revision DESC LIMIT 1');
  const insert=db.prepare('INSERT INTO flag_preferences(revision,at,enabled) VALUES(?,?,?)');
  const record=db.prepare('INSERT INTO automatic_flags(id,at,reason) VALUES(?,?,?)');
  function read(){
    const row=current.get();
    return row?{revision:row.revision,enabled:!!row.enabled}:{revision:0,enabled:true};
  }
  function change(input,now){
    if(!validChange(input)||!Number.isSafeInteger(now)||now<0)return {status:400};
    db.exec('BEGIN IMMEDIATE');
    try{
      const before=read();
      if(before.revision!==input.revision){
        db.exec('ROLLBACK');
        return {status:409};
      }
      if(input.enabled!==before.enabled)insert.run(before.revision+1,now,+input.enabled);
      const value=read();
      db.exec('COMMIT');
      return {status:200,value};
    }catch(error){
      if(db.isTransaction)db.exec('ROLLBACK');
      throw error;
    }
  }
  return {read,change,record:(id,at,reason)=>record.run(id,at,reason)};
}
module.exports={flagStore};

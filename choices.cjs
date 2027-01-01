'use strict';
const {DatabaseSync}=require('node:sqlite');

const {validRequest}=require('./mail-rules.cjs');
const {flagStore}=require('./flag-store.cjs');
const {reasons}=require('./flagging.cjs');

function store(file) {
  const db=new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout=1500;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS choices(
      id TEXT PRIMARY KEY, star INTEGER DEFAULT 0, later INTEGER DEFAULT 0,
      done INTEGER DEFAULT 0, rev INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS choice_history(
      id TEXT NOT NULL, rev INTEGER NOT NULL, at INTEGER NOT NULL,
      prior_star INTEGER NOT NULL, prior_later INTEGER NOT NULL, prior_done INTEGER NOT NULL,
      PRIMARY KEY(id,rev)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS choice_retention(
      id TEXT NOT NULL, rev INTEGER NOT NULL, keep INTEGER NOT NULL CHECK(keep IN (0,1)), PRIMARY KEY(id,rev)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS choice_cleanup(
      id TEXT PRIMARY KEY, rev INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS choice_history_keep_rows BEFORE DELETE ON choice_history
      BEGIN SELECT RAISE(ABORT,'choice history is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS choice_history_keep_values BEFORE UPDATE ON choice_history
      BEGIN SELECT RAISE(ABORT,'choice history is append-only'); END;
  `);
  const flags=flagStore(db);
  // Archive and reminders preserve provenance. A fresh manual star after
  // clearing an automatic flag belongs to the person who applied it.
  const all=db.prepare(`SELECT c.id,c.star,c.later,c.done,c.rev,keep,f.reason AS autoFlag,
    EXISTS(SELECT 1 FROM choice_cleanup a WHERE a.id=c.id AND a.rev=c.rev AND c.done=1) AS autoArchive
    FROM choices c LEFT JOIN choice_retention USING(id,rev)
    LEFT JOIN automatic_flags f ON f.id=c.id AND c.star=1 AND NOT EXISTS(
      SELECT 1 FROM choice_history h WHERE h.id=c.id AND h.rev>1 AND h.prior_star=0
    )`);
  const retention=db.prepare('SELECT keep FROM choice_retention WHERE id=? AND rev=?');
  const retain=db.prepare('INSERT INTO choice_retention(id,rev,keep) VALUES(?,?,?)');
  const version=db.prepare(`SELECT coalesce(sum(rev),0)+
    (SELECT coalesce(max(revision),0) FROM flag_preferences) AS n FROM choices`);
  const get=db.prepare('SELECT star,later,done,rev FROM choices WHERE id=?');
  const previous=db.prepare(`SELECT prior_star AS star, prior_later AS later, prior_done AS done
    FROM choice_history WHERE id=? AND rev=?`);
  const append=db.prepare(`INSERT INTO choice_history(id,rev,at,prior_star,prior_later,prior_done)
    VALUES(?,?,?,?,?,?)`);
  const mark=db.prepare('INSERT INTO choice_cleanup(id,rev) VALUES(?,?)');
  // Cleanup starts only at revision zero. Preserve its original timestamp if
  // Undo restores that automatic choice after a manual edit.
  const currentCleanup=db.prepare('SELECT 1 FROM choice_cleanup WHERE id=? AND rev=?');
  const restored=db.prepare('UPDATE choice_cleanup SET rev=? WHERE id=? AND rev=?');
  const automated=db.prepare(`SELECT c.id,c.rev,h.at FROM choice_cleanup c
    JOIN choices USING(id,rev) JOIN choice_history h ON h.id=c.id AND h.rev=1
    WHERE choices.done=1 ORDER BY h.at DESC,c.id`);
  const save=db.prepare(`INSERT INTO choices(id,star,later,done,rev) VALUES(?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET star=excluded.star,later=excluded.later,
    done=excluded.done,rev=excluded.rev`);

  function write(change,valid,now,undo,cleanup=false,reason='') {
    if(!validRequest(change,valid,now,undo))return 400;
    if(cleanup&&(change.rev!==0||!change.done||change.star))return 400;
    const {id,rev}=change;
    // Lock before checking the revision so another writer cannot slip between read and save.
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing=get.get(id);
      if(reason&&(existing||!flags.read().enabled)){
        db.exec('ROLLBACK');
        return 409;
      }
      const before=existing??{star:0,later:0,done:0,rev:0};
      // Undo from cleanup history must always restore the original Inbox
      // state, even after a user action and its own Undo.
      const source=undo&&currentCleanup.get(id,rev)?1:rev;
      const next=undo?previous.get(id,source):change;
      if(before.rev!==rev||!next){
        db.exec('ROLLBACK');
        return 409;
      }
      // Save the prior choice under the revision that replaced it, including legacy rows.
      append.run(id,rev+1,now,before.star,before.later,before.done);
      if(cleanup)mark.run(id,rev+1);
      if(undo&&next.done)restored.run(rev+1,id,rev-1);
      if(reason)flags.record(id,now,reason);
      // For older clients, a manual return to Inbox remains visible. New
      // clients distinguish Undo from an explicit decision to keep a row.
      const retained=retention.get(id,undo?source-1:rev);
      if(!undo&&next.keep!==undefined)retain.run(id,rev+1,+next.keep);
      else if(retained)retain.run(id,rev+1,retained.keep);
      save.run(id,+next.star,next.later,+next.done,rev+1);
      db.exec('COMMIT');
      return 200;
    }catch(error){
      if(db.isTransaction)db.exec('ROLLBACK');
      throw error;
    }
  }
  return {
    list:valid=>all.all().filter(c=>valid.has(c.id)).map(({keep,autoFlag,autoArchive,...c})=>({
      ...c,...(keep==null?{}:{keep:!!keep}),...(autoFlag?{autoFlag}:{}),...(autoArchive?{autoArchive:true}:{})
    })),
    version:()=>version.get().n,
    flagging:flags.read,changeFlagging:flags.change,
    flag:(id,valid,now,reason)=>reasons.includes(reason)?
      write({id,rev:0,star:true,later:0,done:false,keep:true},valid,now,false,false,reason):400,
    set:(change,valid,now,options)=>write(change,valid,now,false,options?.cleanup===true),
    cleanupHistory:valid=>automated.all().filter(c=>valid.has(c.id)),
    undo:(change,valid,now)=>write(change,valid,now,true),
    close:()=>db.close()
  };
}

module.exports={store};

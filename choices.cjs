'use strict';
const {DatabaseSync}=require('node:sqlite');

function validRequest(change,valid,now,undo) {
  if(!change||typeof change!=='object'||Array.isArray(change))return false;
  const fields=undo?['id','rev']:['id','rev','star','later','done'];
  if(!undo&&Object.hasOwn(change,'keep')){
    if(typeof change.keep!=='boolean')return false;
    fields.push('keep');
  }
  if(Object.keys(change).length!==fields.length||!fields.every(k=>Object.hasOwn(change,k)))return false;
  const {id,rev,star,later,done}=change;
  if(typeof id!=='string'||!/^[0-9a-f]{32}$/.test(id)||!valid.has(id)||
     !Number.isSafeInteger(now)||now<0||
     !Number.isSafeInteger(rev)||rev<0||rev===Number.MAX_SAFE_INTEGER)return false;
  // An elapsed reminder still identifies a returning message, and can be restored.
  return undo||(typeof star==='boolean'&&typeof done==='boolean'&&
    Number.isSafeInteger(later)&&later>=0&&later<=now+366*86400&&!(done&&later));
}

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
  const all=db.prepare('SELECT id,star,later,done,rev,keep FROM choices LEFT JOIN choice_retention USING(id,rev)');
  const retention=db.prepare('SELECT keep FROM choice_retention WHERE id=? AND rev=?');
  const retain=db.prepare('INSERT INTO choice_retention(id,rev,keep) VALUES(?,?,?)');
  const version=db.prepare('SELECT coalesce(sum(rev),0) AS n FROM choices');
  const get=db.prepare('SELECT star,later,done,rev FROM choices WHERE id=?');
  const previous=db.prepare(`SELECT prior_star AS star, prior_later AS later, prior_done AS done
    FROM choice_history WHERE id=? AND rev=?`);
  const append=db.prepare(`INSERT INTO choice_history(id,rev,at,prior_star,prior_later,prior_done)
    VALUES(?,?,?,?,?,?)`);
  const mark=db.prepare('INSERT INTO choice_cleanup(id,rev) VALUES(?,?)');
  const automated=db.prepare(`SELECT c.id,c.rev,h.at FROM choice_cleanup c
    JOIN choices USING(id,rev) JOIN choice_history h USING(id,rev)
    WHERE choices.done=1 ORDER BY h.at DESC,c.id`);
  const save=db.prepare(`INSERT INTO choices(id,star,later,done,rev) VALUES(?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET star=excluded.star,later=excluded.later,
    done=excluded.done,rev=excluded.rev`);

  function write(change,valid,now,undo,cleanup=false) {
    if(!validRequest(change,valid,now,undo))return 400;
    if(cleanup&&(change.rev!==0||!change.done||change.star))return 400;
    const {id,rev}=change;
    // Lock before checking the revision so another writer cannot slip between read and save.
    db.exec('BEGIN IMMEDIATE');
    try {
      const before=get.get(id)??{star:0,later:0,done:0,rev:0};
      const next=undo?previous.get(id,rev):change;
      if(before.rev!==rev||!next){
        db.exec('ROLLBACK');
        return 409;
      }
      // Save the prior choice under the revision that replaced it, including legacy rows.
      append.run(id,rev+1,now,before.star,before.later,before.done);
      if(cleanup)mark.run(id,rev+1);
      // For older clients, a manual return to Inbox remains visible. New
      // clients distinguish Undo from an explicit decision to keep a row.
      const retained=retention.get(id,undo?rev-1:rev);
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
    list:valid=>all.all().filter(c=>valid.has(c.id)).map(({keep,...c})=>keep==null?c:{...c,keep:!!keep}),
    version:()=>version.get().n,
    set:(change,valid,now,options)=>write(change,valid,now,false,options?.cleanup===true),
    cleanupHistory:valid=>automated.all().filter(c=>valid.has(c.id)),
    undo:(change,valid,now)=>write(change,valid,now,true),
    close:()=>db.close()
  };
}

module.exports={store};

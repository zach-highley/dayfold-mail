'use strict';
const {randomUUID, createHash} = require('node:crypto');

const MAX = 8 * 1024 * 1024;
const hash = content => createHash('sha256').update(content).digest('hex');
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const fields = (v, names) => record(v) && Object.keys(v).sort().join(',') === names;
const rich = (snapshot, from) => snapshot.accounts.some(a => a.address === from &&
  snapshot.richSenders?.includes(a.id) && snapshot.senders?.includes(a.id));
function validName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 360 &&
    [...name].length <= 180 && !/^[\s.]|[\s.]$|[\\/:\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\ud800-\udfff]/u.test(name);
}
function validType(type) {
  return typeof type === 'string' && /^[a-zA-Z0-9.+_-]{1,64}\/[a-zA-Z0-9.+_-]{1,64}$/.test(type) &&
    !/^(?:multipart|message)\//i.test(type);
}
function replyTarget(snapshot, body) {
  if (typeof body.replyId !== 'string' || !/^[0-9a-f]{32}$/.test(body.replyId)) return;
  const row = snapshot.items.find(r => r.id === body.replyId);
  if (!row?.header || !row.subject || !snapshot.accounts.some(a => a.id === row.account && a.address === body.from)) return;
  if (body.subject !== row.subject && body.subject !== 'Re: ' + row.subject) return;
  return row.header;
}

// IDs are scoped to one draft. Bytes live separately so listing drafts and
// issuing an approval never copies their contents back to the browser.
function draftFiles(db) {
  db.exec('CREATE TABLE IF NOT EXISTS draft_files(' +
    'draft TEXT NOT NULL, file TEXT NOT NULL, content BLOB NOT NULL, PRIMARY KEY(draft,file)) WITHOUT ROWID');
  const insert = db.prepare('INSERT INTO draft_files(draft,file,content) VALUES(?,?,?)');
  const read = db.prepare('SELECT content FROM draft_files WHERE draft=? AND file=?');
  const remove = db.prepare('DELETE FROM draft_files WHERE draft=? AND file=?');
  const clear = db.prepare('DELETE FROM draft_files WHERE draft=?');

  function bytes(draft, file) {
    const content = read.get(draft, file.id)?.content;
    if (!content || content.byteLength !== file.size || hash(content) !== file.digest) return;
    return Buffer.from(content);
  }
  function prepare(input, prior, body, snapshot) {
    const {id, attachments, replyId} = input;
    const previous = prior.attachments || [];
    // An older client cannot quietly drop a saved attachment.
    if (attachments === undefined && previous.length) return;
    if (attachments !== undefined && (!Array.isArray(attachments) || attachments.length > 5)) return;
    if (replyId !== undefined && replyId !== '') {
      body.replyId = replyId;
      const unchanged = prior.replyId === replyId && prior.from === body.from && prior.subject === body.subject;
      if (!unchanged && (!rich(snapshot, body.from) || !replyTarget(snapshot, body))) return;
    }
    const next = [], additions = [], names = new Set();
    let remaining = MAX;
    for (const incoming of attachments || []) {
      let f;
      if (fields(incoming, 'id')) {
        f = previous.find(file => file.id === incoming.id);
        if (!f || (!rich(snapshot, body.from) && prior.from !== body.from)) return;
      } else {
        if (!fields(incoming, 'base64,name,type') || !rich(snapshot, body.from)) return;
        const {name, type, base64} = incoming;
        if (!validName(name) || !validType(type) || typeof base64 !== 'string' ||
            base64.length > Math.ceil(remaining / 3) * 4) return;
        const data = Buffer.from(base64, 'base64');
        if (data.length > remaining || data.toString('base64') !== base64) return;
        f = {id: randomUUID(), name, type: type.toLowerCase(), size: data.length, digest: hash(data)};
        additions.push({file: f.id, data});
      }
      remaining -= f.size;
      const key = f.name.toLowerCase();
      if (remaining < 0 || names.has(key)) return;
      names.add(key);
      next.push(f);
    }
    if (next.length) body.attachments = next;
    // Commit only after the whole revision passes validation, in the same
    // SQLite transaction as the draft body and revision.
    for (const f of previous) if (!next.includes(f)) remove.run(id, f.id);
    for (const {file, data} of additions) insert.run(id, file, data);
    return {...(attachments !== undefined && {attachments: next}), ...(body.replyId && {replyId: body.replyId})};
  }

  function inspect(id, stored, body, snapshot) {
    if (!stored.attachments && !stored.replyId) return {body};
    if (!rich(snapshot, body.from)) return;
    let parent;
    if (stored.replyId) {
      body.replyId = stored.replyId;
      parent = replyTarget(snapshot, body);
      if (!parent) return;
    }
    if (stored.attachments) {
      if (!Array.isArray(stored.attachments) || stored.attachments.length > 5) return;
      let size = 0;
      for (const f of stored.attachments) {
        if (!validName(f.name) || !validType(f.type) || (size += f.size) > MAX || !bytes(id, f)) return;
      }
      body.attachments = stored.attachments;
    }
    return {body, parent};
  }

  function wire(entry, snapshot) {
    const {body, id, parent} = entry;
    const message = structuredClone(body);
    if (body.attachments || body.replyId) {
      if (!rich(snapshot, body.from)) return;
      if (body.replyId && (!parent || parent !== replyTarget(snapshot, body))) return;
      if (body.attachments) {
        message.attachments = [];
        for (const f of body.attachments) {
          const data = bytes(id, f);
          if (!data) return;
          message.attachments.push({name: f.name, type: f.type, base64: data.toString('base64')});
        }
      }
    }
    // Distinct drafts use different handles for identical bytes.
    const value = {...body};
    if (body.attachments) value.attachments = body.attachments.map(({name, type, size, digest}) => ({name, type, size, digest}));
    return {message, digest: hash(JSON.stringify(value))};
  }
  function file(id, body, uid) {
    const f = body.attachments?.find(f => f.id === uid);
    if (!f) return;
    const b = bytes(id, f);
    if (b) return {name: f.name, base64: b.toString('base64')};
  }
  return {prepare, inspect, wire, file, accepted: id => clear.run(id)};
}

module.exports = {draftFiles, validName, validType};

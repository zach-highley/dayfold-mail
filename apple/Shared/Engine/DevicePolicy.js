'use strict';
// Private JavaScriptCore entry point. The host supplies the peer and a full
// validated provider snapshot. Neither is taken from an action's payload.
const {validate} = require('./snapshot.cjs');
const {validAddress} = require('./mail-rules.cjs');
const policy = require('./public/inbox-policy.js');
const result = (status, value = {}) => ({status, value});
const now = () => Math.floor(Date.now() / 1000);
const empty = payload => Object.keys(payload).length === 0;

// Mirror the native MIME writer before issuing a one-use approval. Malformed
// header text stays in an editable draft and cannot become an unknown send.
function canEncode(body) {
  const safe = s => !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s.replace(/[\u200c\u200d]/g,''));
  return safe(body.subject) && !/\p{Cs}/u.test(body.text) &&
    body.text.replace(/\u200b/g,'').trim().length > 0 &&
    (!body.attachments || body.attachments.every(file => safe(file.name)));
}

function project(raw) {
  const source = JSON.parse(raw);
  const snapshot = validate(source);
  const {accounts} = snapshot;
  const {generation, senders, richSenders} = source;
  const {draftAccounts = richSenders, offline = false} = source;
  const allowed = new Set(accounts.map(a => a.id));
  const valid = (ids, scope) => Array.isArray(ids) && ids.length <= scope.size &&
    new Set(ids).size === ids.length && ids.every(id => scope.has(id));
  if (!Number.isSafeInteger(generation) || generation < 0 ||
      !accounts.every(a => validAddress(a.address)) ||
      new Set(accounts.map(a => a.address.toLowerCase())).size !== accounts.length ||
      !valid(senders, allowed) || !valid(richSenders, new Set(senders)) || !valid(draftAccounts,allowed) ||
      typeof offline !== 'boolean' || (offline && (snapshot.items.length || senders.length))) throw Error('Invalid snapshot');
  return {...snapshot, generation, senders, richSenders, draftAccounts, offline};
}

function brief(inbox, time) {
  const saved = new Map(inbox.choices.map(c => [c.id, c]));
  const marks = new Map(inbox.marks.map(m => [m.id, m.state]));
  let unread = 0, recent = 0, asks = 0;
  for (const row of inbox.items) {
    const choice = saved.get(row.id) || {rev:0, done:false, later:0, star:false};
    const state = marks.get(row.id);
    if (!policy.keepInInbox({...row, ...choice, markState:state}, inbox.delivery, time)) continue;
    if (state === 'unread' || (state !== 'read' && row.unread)) unread++;
    if (row.time > time - 86400 && row.time <= time + 60) recent++;
    if (row.needsReply) asks++;
  }
  return result(200, {text: recent + ' in the last 24 hours · ' + unread + ' unread in Inbox · ' + asks + ' awaiting a reply'});
}

module.exports = function devicePolicy(transport) {
  const choices = require('./choices.cjs').store('choices');
  const filters = require('./categories.cjs').categories('categories');
  const delivery = require('./delivery.cjs').delivery('delivery');
  const display = require('./preferences.cjs').preferences('preferences');
  const mail = require('./mail.cjs').mail('mail', {...transport,canEncode});
  const assistant = require('./assistant.cjs').assistant('settings', choices, null);
  let snapshot, ids, changing = false, epoch = 0, sequence = 0;

  function beginChange() {
    if (changing || !mail.beginChange()) return false;
    changing = true;
    epoch++;
    return true;
  }
  function endChange() {
    if (!changing) return;
    mail.endChange();
    snapshot = ids = undefined;
    // Drop the annotation cache's references to the previous mailbox.
    filters.annotate({items:[], accounts:[]});
    changing = false;
  }
  function update(raw) {
    if (changing) throw Error('Busy');
    const next = project(raw);
    const routing = s => JSON.stringify([s.generation, s.accounts, s.senders, s.richSenders]);
    if (snapshot && routing(snapshot) !== routing(next)) {
      mail.invalidate();
      epoch++;
    }
    const visible = new Set(next.items.map(r => r.id));
    assistant.tick({...filters.annotate(next), delivery:delivery.read(), marks:display.marks(visible)}, now());
    snapshot = next;
    ids = visible;
    sequence++;
  }
  const fresh = () => !snapshot.offline && now() - snapshot.indexTime < 3600;
  const version = () => [sequence, choices.version(), filters.version(), delivery.version(), display.version(), +fresh()].join('-');
  const capabilities = () => ({...mail.capabilities, send:fresh() && snapshot.senders.length > 0});
  function inbox() {
    const {at, indexTime, accounts, senders, richSenders, draftAccounts, offline} = snapshot;
    return {at, indexTime, accounts, draftAccounts, offline, senders:fresh()?senders:[],
      richSenders:fresh()?richSenders:[], version:version(), capabilities:capabilities(),
      items:filters.annotate(snapshot).items, delivery:delivery.read(), choices:choices.list(ids),
      display:display.read(), marks:display.marks(ids), flagging:choices.flagging(),
      senderPreference:display.senderPreference()};
  }
  async function request(action, body, peer) {
    if (typeof action !== 'string' || !peer || typeof peer !== 'string' || peer.length > 256) return result(400);
    if (body.length > (action === 'save' ? 12400000 : 1024)) return result(413);
    let input;
    try { input = JSON.parse(body); } catch { return result(400); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return result(400);
    if (changing) return result(409);
    if (!snapshot) return result(428);
    const time = now(), age = time - snapshot.at;
    if (action === 'save' || action === 'drafts' || action === 'draftFile') {
      // These actions only read or write the installation's own SQLite
      // store. Keep files editable when the provider check has expired.
      const local = action === 'save' ? {...snapshot,
        richSenders:snapshot.draftAccounts, senders:snapshot.draftAccounts} : snapshot;
      const start = epoch;
      const response = await mail.dispatch(action, input, local, peer, time);
      return start === epoch ? response : result(409);
    }
    if (age < -60 || age >= 86400 || snapshot.indexTime > time + 60) return result(503);
    if (action === 'status' || action === 'inbox') {
      if (!empty(input)) return result(400);
      return result(200, action === 'inbox' ? inbox() : {accounts:snapshot.accounts.length,
        total:snapshot.items.length, at:snapshot.at, version:version()});
    }
    if (age > 3600) return result(503);
    switch (action) {
      case 'choice': return result(choices.set(input, ids, time));
      case 'undo': return result(choices.undo(input, ids, time));
      case 'category':
      case 'prediction': return result(filters.change(input, snapshot, action === 'prediction'));
      case 'replyState': return result(filters.replyState(input, snapshot));
      case 'mark': return display.mark(input, ids, time);
      case 'display': return empty(input) ? result(200, display.read()) : display.change(input, time);
      case 'delivery': return empty(input) ? result(200, delivery.read()) : delivery.change(input, time);
      case 'flagging': return empty(input) ? result(200, choices.flagging()) : choices.changeFlagging(input, time);
      case 'senderPreference': return empty(input) ? result(200, display.senderPreference()) :
        display.changeSender(input, {...snapshot, capabilities:capabilities()}, time);
      case 'brief': return empty(input) ? brief(inbox(), time) : result(400);
      case 'preferences':
      case 'history':
      case 'settings':
      case 'suggest': return assistant.dispatch(action, input, snapshot, peer, time);
      case 'message':
      case 'review':
      case 'submit': {
        if ((action === 'review' || action === 'submit') && !fresh()) return result(503);
        const start = epoch;
        const response = await mail.dispatch(action, input, snapshot, peer, time);
        // A send may already have succeeded. Never conceal its outcome.
        return start === epoch || action === 'submit' ? response : result(409);
      }
      default: return result(404);
    }
  }
  return {update, request, beginChange, endChange};
};

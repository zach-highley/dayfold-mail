'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {validate} = require('./snapshot.cjs');

const operations = new Set(['connections', 'googleClient', 'connectGoogle', 'connectICloud',
  'connectIMAP', 'disconnect', 'syncAccounts', 'cancelGoogle']);
const shape = (value, required, optional = []) => value && typeof value === 'object' &&
  !Array.isArray(value) && required.every(key => Object.hasOwn(value, key)) &&
  Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const id = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const ok = (value = {}) => ({status: 200, value});
const fail = status => ({status});

function workspace(root) {
  fs.mkdirSync(root, {mode: 0o700, recursive: true});
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0 ||
      fs.realpathSync(root) !== root) throw Error('Choose a private state directory');
  return name => path.join(root, name);
}

// Publish a complete owner-only file. First enrollment never replaces a client.
function persist(file, value, createOnly = false) {
  const temp = file + '.' + randomUUID();
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    if (createOnly) fs.linkSync(temp, file);
    else fs.renameSync(temp, file);
  } finally {
    try { fs.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

function googleDocument(input, redirect) {
  if (!shape(input, ['client'])) return;
  const doc = input.client;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !!doc.web === !!doc.installed) return;
  const config = doc.web || doc.installed;
  if (typeof config.client_id !== 'string' || !/^[\w-]{1,200}\.apps\.googleusercontent\.com$/.test(config.client_id)) return;
  const result = {client_id: config.client_id};
  if (doc.web || Object.hasOwn(config, 'client_secret')) {
    if (typeof config.client_secret !== 'string' || !/^[!-~]{1,2048}$/.test(config.client_secret)) return;
    result.client_secret = config.client_secret;
  }
  if (doc.web) {
    if (!Array.isArray(config.redirect_uris) || !config.redirect_uris.includes(redirect)) return;
    return {web: {...result, redirect_uris: [redirect]}};
  }
  if (redirect.startsWith('http://127.0.0.1:')) return {installed: result};
}

function project(raw) {
  const snapshot = validate(raw);
  const ids = new Set(snapshot.accounts.map(a => a.id));
  if (!Array.isArray(raw.senders) || !raw.senders.every(key => ids.has(key))) throw Error('Invalid permissions');
  return {...snapshot, senders: [...new Set(raw.senders)]};
}

// Keep the public API independent of vault implementation and secret fields.
function details(state, extra) {
  const {clientType, googleStatus, redirectUri, vaultReady, googleReady, imapReady} = state;
  const accounts = state.accounts.map(({id, address, provider, connected, allowSend, status}) =>
    ({id, address, provider, connected, allowSend, status}));
  return {managed: true, clientType, googleStatus, redirectUri, vaultReady, googleReady, imapReady, accounts, ...extra};
}

// Only one provider operation changes account enrollment or publishes a new
// snapshot at a time. User interaction never waits on an initial mailbox scan.
function management({link, origin, root, restricted = false, canInstall = () => true,
    onStatus = () => {}, onChange = () => {}, onSnapshot, onFailure = () => {}, mail}) {
  const file = workspace(root);
  const redirect = origin + '/oauth/google/callback';
  let busy = false, current, syncStatus = 'idle', closed = false, login;
  function pending() {
    if (login && Date.now() >= login.expires) login = null;
    return !!login;
  }
  async function inspect() {
    const state = await link.connections();
    if (closed || state.redirectUri !== redirect) throw Error('Invalid server');
    onStatus(state);
    current = state;
    return state;
  }
  async function refresh() {
    if (busy || closed || pending()) return false;
    busy = true;
    syncStatus = 'syncing';
    try {
      const state = await inspect();
      if (!state.vaultReady) throw Error('Locked');
      const saved = state.accounts.filter(a => !['pending', 'locked'].includes(a.status))
        .map(({id, provider, address, allowSend}) => ({id, provider, address, allowSend}));
      if (saved.length) {
        const snapshot = project(await link.sync());
        const accounts = new Map(saved.map(a => [a.id, a]));
        if (closed || accounts.size !== snapshot.accounts.length ||
            snapshot.accounts.some(a => accounts.get(a.id)?.address !== a.address ||
              accounts.get(a.id)?.provider !== a.provider ||
              !!accounts.get(a.id).allowSend !== snapshot.senders.includes(a.id))) throw Error('Unexpected account');
        await inspect();
        const after = current.accounts.filter(a => !['pending', 'locked'].includes(a.status));
        if (closed || !current.vaultReady || after.length !== saved.length ||
            saved.some(a => !after.some(b => b.id === a.id && b.provider === a.provider &&
              b.address === a.address && b.connected && b.status === 'connected' &&
              b.allowSend === a.allowSend))) throw Error('Enrollment changed');
        await onSnapshot(snapshot);
      } else {
        await onSnapshot(null);
      }
      syncStatus = 'idle';
      return true;
    } catch {
      syncStatus = 'failed';
      if (!closed) {
        mail?.invalidate();
        onFailure();
        try { await inspect(); } catch { current = undefined; }
      }
      return false;
    } finally { busy = false; }
  }

  async function dispatch(action, payload, peer) {
    if (closed || !peer) return fail(403);
    const install = canInstall(peer);
    if (action === 'connections') {
      if (!shape(payload, [])) return fail(400);
      if (busy && !current) return fail(503);
      const state = busy ? current : await inspect();
      return ok(details(state, {restricted, canInstall: install, syncStatus, busy,
        googlePending: pending(), canCancel: login?.peer === peer, progress: link.progress?.() || null}));
    }
    if (busy || (pending() && !['cancelGoogle', 'callback'].includes(action))) return fail(409);
    if (action === 'cancelGoogle') {
      if (!shape(payload, []) || !pending() || login.peer !== peer) return fail(403);
      busy = true;
      try { await link.cancel(peer); return ok(); }
      finally { login = null; busy = false; }
    }
    if (action === 'callback') {
      const states = new URL(payload).searchParams.getAll('state');
      if (!pending() || login.peer !== peer || states.length !== 1 || states[0] !== login.state) return fail(403);
    }
    if (action === 'syncAccounts') {
      if (!shape(payload, [])) return fail(400);
      void refresh();
      return ok();
    }
    const mutation = ['disconnect', 'connectICloud', 'connectIMAP', 'callback'].includes(action);
    if (mutation && mail && !mail.beginChange()) return fail(409);
    if (action === 'callback') login = null;
    let changed = false;
    busy = true;
    try {
      if (action === 'googleClient') {
        if (!install) return fail(403);
        const config = googleDocument(payload, redirect);
        if (!config) return fail(400);
        persist(file('google-client.json'), config, true);
        return ok();
      }
      let result;
      const common = ['address', 'allowSend'];
      if (action === 'disconnect') {
        if (!shape(payload, ['id']) || !id(payload.id)) return fail(400);
        if (await link.disconnect(payload) !== true) return fail(503);
        result = payload;
      } else if (action === 'callback') {
        result = await link.callback(payload, peer);
      } else {
        if (typeof payload?.address !== 'string' || payload.address.length > 254 ||
            typeof payload.allowSend !== 'boolean') return fail(400);
        if (action === 'connectGoogle' && shape(payload, common)) {
          const {url} = await link.google(payload, peer);
          const target = new URL(url);
          if (target.origin !== 'https://accounts.google.com' || target.username || target.password ||
              target.pathname !== '/o/oauth2/v2/auth' || target.searchParams.get('redirect_uri') !== redirect)
            return fail(503);
          const state = target.searchParams.get('state');
          if (!state) return fail(503);
          login = {state, peer, expires: Date.now() + 300000};
          return ok({url: target.href});
        }
        if (typeof payload.password !== 'string' || !payload.password || payload.password.length > 1024) return fail(400);
        if (action === 'connectICloud' && shape(payload, [...common, 'password'])) {
          result = await link.icloud(payload);
        } else if (action === 'connectIMAP' && !restricted && origin.startsWith('http://127.0.0.1:') &&
            shape(payload, [...common, 'password', 'imapHost'], ['imapUser', 'smtpHost', 'smtpPort', 'smtpUser'])) {
          result = await link.imap(payload);
        } else return fail(400);
      }
      if (!id(result?.id)) return fail(503);
      changed = true;
      onChange(result.id, action === 'disconnect');
      return ok({id: result.id});
    } catch (error) {
      return fail(error?.code === 'EEXIST' ? 409 : 422);
    } finally {
      busy = false;
      if (mutation) mail?.endChange();
      if (changed && !closed) void refresh();
    }
  }
  return {refresh, dispatch, close() { closed = true; }};
}
module.exports = {management, operations, googleDocument, workspace, persist, project};

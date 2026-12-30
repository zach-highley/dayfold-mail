'use strict';
// One provider process per server. Only call send() after the user has
// confirmed the exact message. An interrupted send has an unknown outcome.
const {spawn} = require('node:child_process');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');

const MAX_RESPONSE = 128 * 1024 * 1024;
const ID = /^[0-9a-f]{32}$/;

function unavailable() {
  return new Error('Mail connection unavailable');
}

// Keep draft metadata, parent headers and unreviewed fields out of the pipe.
// Python resolves the parent and validates canonical file bytes before use.
function validateSend(body) {
  const required = ['from','to','cc','bcc','subject','text'];
  const allowed = [...required,'replyId','attachments'];
  if (!body || typeof body !== 'object' || !required.every(k => Object.hasOwn(body, k)) ||
      !Object.keys(body).every(k => allowed.includes(k)) ||
      !['from','subject','text'].every(k => typeof body[k] === 'string') ||
      !['to','cc','bcc'].every(k => Array.isArray(body[k]) && body[k].every(s => typeof s === 'string')))
    throw unavailable();
  if (Object.hasOwn(body, 'replyId') && (typeof body.replyId !== 'string' ||
      (body.replyId !== '' && !ID.test(body.replyId)))) throw unavailable();
  if (!Object.hasOwn(body, 'attachments')) return;
  if (!Array.isArray(body.attachments) || body.attachments.length > 5) throw unavailable();
  let remaining = 8 * 1024 * 1024;
  for (const file of body.attachments) {
    if (!file || Object.keys(file).length !== 3 ||
        !['name','type','base64'].every(k => typeof file[k] === 'string') ||
        file.base64.length > Math.ceil(remaining / 3) * 4) throw unavailable();
    remaining -= Buffer.byteLength(file.base64, 'base64');
    if (remaining < 0) throw unavailable();
  }
}

// Return only the fields intended for the account UI. Provider responses and
// stored grants never pass through this boundary, including on errors.
function connectionResult(action, data, settings) {
  const callback = settings.origin + '/oauth/google/callback';
  if (action === 'connections') {
    if (!Array.isArray(data?.accounts) || data.redirectUri !== callback ||
        !['missing', 'invalid', 'ready'].includes(data.googleStatus) ||
        !['web', 'desktop'].includes(data.clientType)) throw unavailable();
    const accounts = data.accounts.map(({id, address, provider, connected, status, allowSend}) => {
      if (!ID.test(id) || typeof address !== 'string' || !['IMAP', 'Google', 'iCloud'].includes(provider) ||
          !['pending', 'locked', 'saved', 'connected', 'reconnect'].includes(status)) throw unavailable();
      return {id, address, provider, status, connected: connected === true, allowSend: allowSend === true};
    });
    return {accounts, redirectUri: callback, googleStatus: data.googleStatus, clientType: data.clientType,
      imapReady: data.imapReady === true, vaultReady: data.vaultReady === true, googleReady: data.googleReady === true};
  }
  if (action === 'google') {
    let url;
    try { url = new URL(data.url) } catch { throw unavailable() }
    const allowed = ['client_id', 'redirect_uri', 'response_type', 'scope', 'state', 'access_type',
      'prompt', 'code_challenge', 'code_challenge_method'];
    if (url.origin + url.pathname !== 'https://accounts.google.com/o/oauth2/v2/auth' ||
        url.username || url.password || url.hash || url.searchParams.size !== allowed.length ||
        !allowed.every(key => url.searchParams.get(key)) || url.searchParams.get('redirect_uri') !== callback ||
        url.searchParams.get('code_challenge_method') !== 'S256') throw unavailable();
    return {url: url.href};
  }
  if (['disconnect', 'cancel'].includes(action) && data === true) return true;
  if (['icloud', 'imap', 'callback'].includes(action) && ID.test(data?.id)) return {id:data.id};
  throw unavailable();
}

function connector(options) {
  if (!options && (!process.stdin.isTTY || !process.stdout.isTTY)) {
    throw new Error('Start Dayfold in a foreground terminal to connect accounts');
  }
  const env = {};
  // The system browser needs the user's desktop context. Keep unrelated
  // environment variables out of the provider process.
  for (const key of ['HOME', 'PATH', 'USER', 'LANG', 'LC_ALL', 'TMPDIR', 'DISPLAY',
    'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XDG_CURRENT_DESKTOP', 'DBUS_SESSION_BUS_ADDRESS',
    'XAUTHORITY']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const args = ['-I', '-B', path.join(__dirname, 'connect.py')];
  if (options) args.push('--managed');
  const python = options && process.platform === 'linux' ? '/usr/bin/python3' : 'python3';
  const launch = () => spawn(python, args, {cwd: __dirname, env, stdio: ['pipe', 'pipe', 'ignore']});
  return options ? managed(launch, structuredClone(options)) : bridge(launch());
}

// A broken worker rejects its entire queue. Only a NEW operation may start
// another worker. Reads and sends always need a successful sync in that worker.
function managed(launch, settings) {
  let link, closed = false;
  const api = {
    close() { closed = true; link?.close(); },
    progress: () => link?.progress() ?? null
  };
  for (const action of ['sync','connections','google','cancel','callback','icloud','imap','disconnect','read','send']) {
    api[action] = async (...args) => {
      if (closed) throw unavailable();
      if (!link) {
        if (['callback','read','send'].includes(action)) throw unavailable();
        link = bridge(launch(), {settings, onClose() { link = undefined; }});
      }
      return link[action](...args);
    };
  }
  return api;
}

function bridge(child, {timeout, limit = MAX_RESPONSE, settings, onClose} = {}) {
  let closed = false, pending, chunks = [], bytes = 0;
  let accounts = new Map(), senders = new Set(), owners = new Map();
  let queue = Promise.resolve();
  let progress = null, generation = 0;
  const stop = new AbortController();

  function close() {
    if (closed) return;
    closed = true;
    stop.abort();
    process.removeListener('exit', close);
    chunks = [];
    accounts.clear();
    senders.clear();
    owners.clear();
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(unavailable());
      pending = undefined;
    }
    child.stdin.destroy();
    child.stdout.destroy();
    // Python unwinds the hidden terminal prompt and restores echo on SIGINT.
    if (child.exitCode === null && child.signalCode === null) child.kill(settings ? 'SIGTERM' : 'SIGINT');
    onClose?.();
  }
  process.once('exit', close);
  child.on('error', close);
  child.once('close', close);
  child.stdin.on('error', close);
  child.stdout.on('error', close);
  child.stdout.once('end', close);
  child.stdout.on('data', chunk => {
    bytes += chunk.length;
    if (!pending || bytes > limit) return close();
    const end = chunk.indexOf(10);
    chunks.push(chunk);
    if (end < 0) return;
    // Only one request is in flight, so a second response would desynchronize us.
    if (end !== chunk.length - 1) return close();
    let reply;
    try {
      reply = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
    } catch {
      return close();
    }
    if (typeof reply?.ok !== 'boolean' || (reply.ok && !Object.hasOwn(reply, 'value'))) return close();
    const current = pending;
    pending = undefined;
    chunks = [];
    bytes = 0;
    clearTimeout(current.timer);
    if (reply.ok) current.resolve(reply.value);
    else current.reject(unavailable());
  });

  if (settings) {
    const {root, origin, allowed} = settings;
    const pins = allowed?.map(({id, provider, address}) => ({id, provider, address}));
    child.stdin.write(JSON.stringify({action: 'configure', settings: {root, origin, allowed: pins}}) + '\n');
  }

  function request(payload) {
    if (closed) return Promise.reject(unavailable());
    return new Promise((resolve, reject) => {
      const duration = timeout ?? (payload.action === 'sync' ? (settings ? 240_000 : 30 * 60_000) : 120_000);
      pending = {resolve, reject, timer: setTimeout(close, duration)};
      try {
        child.stdin.write(JSON.stringify(payload) + '\n');
      } catch {
        close();
      }
    });
  }

  function serialize(task) {
    const next = queue.then(async () => {
      if (closed) throw unavailable();
      return task();
    });
    queue = next.catch(() => {});
    return next;
  }

  function step(epoch) {
    return serialize(async () => {
      if (epoch !== generation) throw unavailable();
      if (!settings) {
        accounts.clear();
        senders.clear();
        owners.clear();
      }
      const snapshot = await request({action: 'sync'});
      if (settings && snapshot?.pending === true) {
        const {scanned, waitMs} = snapshot;
        if (!Number.isSafeInteger(scanned) || scanned < 0 ||
            !Number.isInteger(waitMs) || waitMs < 0 || waitMs > 61_000) throw unavailable();
        return {pending: true, scanned, waitMs};
      }
      if (!Array.isArray(snapshot?.accounts) || !snapshot.accounts.length ||
          !Array.isArray(snapshot.senders) || !Array.isArray(snapshot.items)) throw unavailable();
      const next = new Map();
      for (const a of snapshot.accounts) {
        if (!ID.test(a?.id) || typeof a.address !== 'string' || next.has(a.id)) throw unavailable();
        next.set(a.id, Object.freeze({id: a.id, address: a.address}));
      }
      if (snapshot.senders.some(id => !next.has(id))) throw unavailable();
      const parents = new Map();
      for (const row of snapshot.items) {
        if (!ID.test(row?.id) || !next.has(row.account) || parents.has(row.id)) throw unavailable();
        parents.set(row.id, row.account);
      }
      accounts = next;
      senders = new Set(snapshot.senders);
      owners = parents;
      return snapshot;
    });
  }

  async function sync() {
    const epoch = generation;
    if (!settings) return step(epoch);
    if (progress) throw unavailable();
    const deadline = Date.now() + 30 * 60_000;
    progress = {scanned: 0, waiting: false};
    try {
      while (Date.now() < deadline) {
        const value = await step(epoch);
        if (!value.pending) return value;
        progress = {scanned: value.scanned, waiting: value.waitMs > 0};
        // Do not hold the JSON pipe across quota waits. A soft deadline
        // preserves the in-memory scan for the next explicit refresh.
        await delay(Math.max(10, value.waitMs), undefined, {signal: stop.signal})
          .catch(() => { throw unavailable(); });
      }
      throw unavailable();
    } finally { progress = null; }
  }

  function read(account, item, part = '') {
    const id = account?.id, address = account?.address, mid = item?.id, owner = item?.account;
    return serialize(async () => {
      const source = accounts.get(id);
      if (!source || address !== source.address || !ID.test(mid) || (owner && owner !== id) ||
          typeof part !== 'string' || (part && !/^[1-9][0-9]{0,5}$/.test(part))) throw unavailable();
      return request({action: 'read', account: source, item: {id: mid}, part});
    });
  }

  async function send(message, expectedAccountId) {
    // Freeze the caller's intent before queueing. Never retry a provider send.
    let copy;
    try { copy = structuredClone(message); } catch { throw unavailable(); }
    validateSend(copy);
    const epoch = generation;
    return serialize(async () => {
      const matches = [...accounts.values()].filter(a => a.address === copy?.from);
      if (epoch !== generation || matches.length !== 1 || !senders.has(matches[0].id) ||
          (copy.replyId && owners.get(copy.replyId) !== matches[0].id) ||
          (expectedAccountId !== undefined && expectedAccountId !== matches[0].id)) throw unavailable();
      const accepted = await request({action: 'send', account: matches[0], message: copy, confirmed: true});
      if (accepted !== true) throw unavailable();
      return true;
    });
  }

  const result = {sync, read, send, close};
  if (!settings) return result;
  function manage(payload) {
    return serialize(async () => {
      if (payload.action === 'imap' && (settings.allowed != null ||
          !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(settings.origin))) throw unavailable();
      const value = connectionResult(payload.action, await request(payload), settings);
      if (['disconnect', 'icloud', 'imap', 'callback'].includes(payload.action)) {
        generation++;
        const id = payload.action === 'disconnect' ? payload.id : value.id;
        accounts.delete(id);
        senders.delete(id);
      }
      return value;
    });
  }
  return Object.assign(result, {
    progress: () => progress && {...progress},
    cancel: peer => manage({action: 'cancel', peer}),
    connections: () => manage({action: 'connections'}),
    google: ({address, allowSend = false}, peer) => manage({action: 'google', address, allowSend, peer}),
    callback: (callbackUrl, peer) => manage({action: 'callback', callbackUrl, peer}),
    icloud: ({address, password, allowSend = false}) => manage({action: 'icloud', address, password, allowSend}),
    imap: ({address, password, allowSend = false, imapHost, imapUser, smtpHost, smtpPort, smtpUser}) =>
      manage({action: 'imap', address, password, allowSend, imapHost, imapUser, smtpHost, smtpPort, smtpUser}),
    disconnect: ({id}) => manage({action: 'disconnect', id})
  });
}

module.exports = {connector, bridge, managed};

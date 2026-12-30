'use strict';
// One local wizard process per server. Only call send() after the user has
// confirmed the exact message. An interrupted send has an unknown outcome.
const {spawn} = require('node:child_process');
const path = require('node:path');

const MAX_RESPONSE = 128 * 1024 * 1024;
const ID = /^[0-9a-f]{32}$/;

function unavailable() {
  return new Error('Mail connection unavailable');
}

function connector() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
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
  const child = spawn('python3', ['-I', '-B', path.join(__dirname, 'connect.py')], {
    cwd: __dirname, env, stdio: ['pipe', 'pipe', 'ignore']
  });
  return bridge(child);
}

function bridge(child, {timeout, limit = MAX_RESPONSE} = {}) {
  let closed = false, pending, chunks = [], bytes = 0;
  let accounts = new Map(), senders = new Set();
  let queue = Promise.resolve();

  function close() {
    if (closed) return;
    closed = true;
    process.removeListener('exit', close);
    chunks = [];
    accounts.clear();
    senders.clear();
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(unavailable());
      pending = undefined;
    }
    child.stdin.destroy();
    child.stdout.destroy();
    // Python unwinds the hidden terminal prompt and restores echo on SIGINT.
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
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

  function request(payload) {
    if (closed) return Promise.reject(unavailable());
    return new Promise((resolve, reject) => {
      const duration = timeout ?? (payload.action === 'sync' ? 30 * 60_000 : 120_000);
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

  function sync() {
    return serialize(async () => {
      accounts.clear();
      senders.clear();
      const snapshot = await request({action: 'sync'});
      if (!Array.isArray(snapshot?.accounts) || !snapshot.accounts.length ||
          !Array.isArray(snapshot.senders) || !Array.isArray(snapshot.items)) throw unavailable();
      const next = new Map();
      for (const a of snapshot.accounts) {
        if (!ID.test(a?.id) || typeof a.address !== 'string' || next.has(a.id)) throw unavailable();
        next.set(a.id, Object.freeze({id: a.id, address: a.address}));
      }
      if (snapshot.senders.some(id => !next.has(id))) throw unavailable();
      accounts = next;
      senders = new Set(snapshot.senders);
      return snapshot;
    });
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

  async function send(message) {
    // Freeze the caller's intent before queueing. Never retry a provider send.
    const copy = structuredClone(message);
    return serialize(async () => {
      const matches = [...accounts.values()].filter(a => a.address === copy?.from);
      if (matches.length !== 1 || !senders.has(matches[0].id)) throw unavailable();
      const accepted = await request({action: 'send', account: matches[0], message: copy, confirmed: true});
      if (accepted !== true) throw unavailable();
      return true;
    });
  }

  return {sync, read, send, close};
}

module.exports = {connector, bridge};

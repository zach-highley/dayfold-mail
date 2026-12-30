'use strict';
const fs = require('node:fs'), path = require('node:path');
const {snapshotReader} = require('./snapshot.cjs');
const {operations} = require('./connections.cjs');
const fileTypes = {
  '/': 'text/html', '/icon.svg': 'image/svg+xml', '/icon.png': 'image/png',
  '/manifest.webmanifest': 'application/manifest+json'
};
for (const code of ['search', 'inbox-policy', 'refine', 'app', 'mail-list', 'reading', 'seasons', 'reader', 'client', 'compose-files', 'recipients', 'sender', 'compose', 'accounts', 'ondevice', 'mail-settings', 'settings'])
  fileTypes['/' + code + '.js'] = 'text/javascript';
for (const style of ['style', 'terminal', 'paper', 'accounts', 'settings', 'compose', 'filters', 'seasons', 'reader'])
  fileTypes['/' + style + '.css'] = 'text/css';
const assistants = new Set(['preferences', 'settings', 'suggest', 'brief', 'history']);
const clientActions = new Set(['message', 'drafts', 'draftFile', 'save', 'review', 'submit']);

function handler({permitted, read, choices, origin, mail, assistant, filters, delivery, display, management, device = ip => ip}) {
  const authority = new URL(origin).host;
  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; img-src 'self' blob: https:; connect-src 'self'");
    const end = (code, body = '', type = 'application/json') => {
      res.writeHead(code, {'Content-Type': type}); res.end(body);
    };
    const json = (value, code = 200) => end(code, JSON.stringify(value));
    const current = () => {
      const snapshot = read();
      if (!snapshot) throw Error('setup');
      const age = Date.now() / 1000 - snapshot.at;
      if (!(age >= -60 && age < 86400)) throw Error('expired');
      const version = [snapshot.at, snapshot.generation || 0, snapshot.sequence || 0, choices.version(), filters?.version() || 0, delivery?.version() || 0, display?.version() || 0].join('-');
      return {snapshot, version};
    };
    try {
      const ip = req.socket.remoteAddress;
      if (!permitted(ip) || req.headers.host !== authority) return end(403);
      const peer = device(ip);
      if (!peer) return end(403);
      // A callback is the sole cross-site data route. The provider checks the
      // exact redirect, initiating device, single-use state, PKCE and account.
      if (management && req.method === 'GET' && req.url.startsWith('/oauth/google/callback?')) {
        if (req.url.length > 8192 || (req.headers['sec-fetch-mode'] && req.headers['sec-fetch-mode'] !== 'navigate'))
          return end(403);
        let success = false;
        try {
          success = (await management.dispatch('callback', origin + req.url, peer)).status === 200;
        } catch { /* Never reflect the callback or provider errors. */ }
        res.setHeader('Location', success ? '/#connections' : '/#connections-failed');
        return end(303);
      }
      if ((req.url !== '/' && req.headers['sec-fetch-site'] &&
           !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) ||
          (req.headers.origin && req.headers.origin !== origin)) return end(403);
      // A new client can verify the server without requesting mail or
      // machine identifiers. Keep the same host and device checks as GET.
      if (req.url === '/' && ['HEAD', 'GET'].includes(req.method)) {
        res.setHeader('X-Dayfold-Protocol', '1');
        if (req.method === 'HEAD') return end(200, '', fileTypes['/']);
      }
      if (req.method === 'GET' && Object.hasOwn(fileTypes, req.url)) {
        const file = req.url === '/' ? 'index.html' : req.url.slice(1);
        return end(200, fs.readFileSync(path.join(__dirname, 'public', file)), fileTypes[req.url]);
      }
      if (req.method === 'GET' && req.url === '/api/status') {
        const {snapshot:{items, accounts, at}, version} = current();
        return json({accounts: accounts.length, total: items.length, at, version});
      }
      if (req.headers['x-inbox'] !== '1') return end(403);
      if (req.method === 'GET' && req.url === '/api/inbox') {
        const {snapshot, version} = current(), ids = new Set(snapshot.items.map(m => m.id));
        // Project only client-visible fields. Omit routing hints and server state.
        const {at, indexTime, accounts, senders, richSenders} = snapshot;
        const items = (filters ? filters.annotate(snapshot) : snapshot).items;
        return json({items, at, indexTime, accounts, version, senders, richSenders,
          display: display?.read(), marks:display?.marks(ids),
          flagging: choices.flagging?.(), senderPreference: display?.senderPreference?.(),
          delivery: delivery?.read(), capabilities: mail?.capabilities, choices: choices.list(ids)});
      }
      if (req.method !== 'POST' || !req.url.startsWith('/api/')) return end(404);
      const action = req.url.slice(5);
      const agent = assistant && assistants.has(action);
      const client = mail && clientActions.has(action);
      const view = display && ['display','mark'].includes(action);
      const placement = delivery && action === 'delivery';
      const preference = (action === 'flagging' && choices.flagging) ||
        (action === 'senderPreference' && display?.senderPreference);
      const filter = filters && ['category', 'prediction', 'replyState'].includes(action);
      if (!agent && !client && !filter && !view && !placement && !preference && !operations.has(action) && !['choice', 'undo'].includes(action))
        return end(404);
      if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return end(403);
      const limit = action === 'save' ? 12400000 : action === 'googleClient' ? 32768 : operations.has(action) ? 4096 : 1024;
      let data = '';
      req.setEncoding?.('utf8');
      for await (const chunk of req) { data += chunk; if (data.length > limit) return end(413); }
      let payload;
      try { payload = JSON.parse(data); } catch { return end(400); }
      if (operations.has(action)) {
        if (!management) return action === 'connections' ? json({managed: false}) : end(404);
        const result = await management.dispatch(action, payload, peer);
        return json(result.value ?? {}, result.status);
      }
      const {snapshot} = current();
      if (Date.now() / 1000 - snapshot.at > 3600) return end(503);
      if (preference) {
        if (payload && typeof payload === 'object' && !Array.isArray(payload) && !Object.keys(payload).length)
          return json(preference());
        const now = Math.floor(Date.now()/1000);
        const result = action === 'flagging' ? choices.changeFlagging(payload,now) :
          display.changeSender(payload,{...snapshot,capabilities:mail?.capabilities},now);
        return json(result.value ?? {}, result.status);
      }
      if (view) {
        if (action === 'display' && payload && !Array.isArray(payload) &&
            typeof payload === 'object' && !Object.keys(payload).length) return json(display.read());
        const now = Math.floor(Date.now()/1000);
        const result = action === 'display' ? display.change(payload, now) :
          display.mark(payload, new Set(snapshot.items.map(m=>m.id)), now);
        return json(result.value ?? {}, result.status);
      }
      if (placement) {
        if (payload && !Array.isArray(payload) && typeof payload === 'object' && !Object.keys(payload).length) {
          return json(delivery.read());
        }
        const result = delivery.change(payload, Math.floor(Date.now() / 1000));
        return json(result.value ?? {}, result.status);
      }
      if (filter && action === 'replyState') return json({}, filters.replyState(payload, snapshot));
      if (filter) return json({}, filters.change(payload, snapshot, action === 'prediction'));
      const now = Math.floor(Date.now() / 1000);
      if (client || agent) {
        const source = action === 'brief'
          ? {...(filters ? filters.annotate(snapshot) : snapshot), delivery:delivery?.read()}
          : snapshot;
        const result = await (agent ? assistant : mail).dispatch(action, payload, source, peer, now);
        return json(result.value ?? {}, result.status);
      }
      const ids = new Set(snapshot.items.map(m => m.id));
      return json({}, choices[action === 'undo' ? 'undo' : 'set'](payload, ids, now));
    } catch (error) { end(management && error?.message === 'setup' ? 428 : 503); }
  };
}
module.exports = {handler, snapshotReader};

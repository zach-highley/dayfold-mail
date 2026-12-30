'use strict';
// The native client installs this reply bridge on its trusted main document.
// Plain browsers retain all server-side categories and manual controls.
(() => {
  const bridge = globalThis.webkit?.messageHandlers?.dayfoldAI;
  if (!bridge?.postMessage) return;
  const send = (action, value = {}) => bridge.postMessage({action, ...value});
  const status = () => send('status');
  const clip = (text, n) => text.slice(0, n).replace(/[\uD800-\uDBFF]$/, '');
  const previews = (rows, brief = false) => rows.filter(r => r.subject.trim() || r.snippet.trim())
    .slice(0, brief ? 12 : 1).map(r => ({
    name: clip(r.name, 60), subject: clip(r.subject, brief ? 100 : 180),
    preview: clip(r.snippet, brief ? 180 : 540)
  }));
  globalThis.dayfoldAppearance = Object.freeze({
    get: async () => (await send('appearance')).value,
    set: value => send('appearance', {value}),
    ...(!globalThis.dayfoldDevice && {openServerSettings: () => send('serverSettings')})
  });

  let epoch = 0, running = false, interaction = 0, lastAttempt = 0, foreground = 0;
  const deferred = new Map();
  async function enable(next) {
    epoch++;
    lastAttempt = 0;
    return send(next === true ? 'enable' : 'disable');
  }
  async function request(action, rows) {
    const stamp = epoch;
    const input = previews(rows, action === 'brief');
    if (action === 'brief' && !input.length) return {text: 'No recent inbox previews.'};
    if (!input.length) throw Error('Missing preview');
    foreground++;
    interaction++;
    try {
      const result = await send(action, {rows: input});
      if (stamp !== epoch || typeof result?.text !== 'string' || !result.text.trim()) throw Error('Unavailable');
      return {text: result.text};
    } finally { interaction--; }
  }

  // Only fill gaps. Process a bounded batch per foreground sync. Successful
  // predictions persist until a person changes them. A refusal changes nothing.
  async function onSync() {
    const stamp = epoch, started = Date.now(), snapshot = data, serial = foreground;
    const valid = () => stamp === epoch && !document.hidden && !interaction && serial === foreground &&
      snapshot && snapshot === data && now() - data.at <= 360 && now() - data.at >= -60 &&
      now() - data.indexTime <= 3600 && now() - data.indexTime >= -60;
    if (running || !valid() || (lastAttempt && started - lastAttempt < 60000)) return;
    running = true;
    try {
      const {available, enabled} = await status();
      if (!valid() || !available || !enabled) return;
      lastAttempt = started;
      for (const [id, expires] of deferred) if (expires < started) deferred.delete(id);
      const fresh = all.filter(r => r.categorySource === 'rules' && r.category === 'other' &&
        !r.done && !r.later && !r.old && r.time <= now() + 60 && r.time > now() - 30 * 86400 &&
        (r.subject.trim() || r.snippet.trim()) && !deferred.has(r.id))
        .sort((a, b) => b.time - a.time).slice(0, 8);
      for (const row of fresh) {
        if (!valid() || Date.now() - started > 30000) break;
        let result;
        try { result = await send('classify', {rows: previews([row])}); }
        catch {
          if (!valid()) break;
          // Avoid repeatedly asking the model about refused content.
          deferred.set(row.id, started + 6 * 60 * 60 * 1000);
          continue;
        }
        const category = result?.category;
        if (!valid() || typeof category !== 'string' || !Object.hasOwn(categories, category)) break;
        // Persist only the choice and revision with the rest of this inbox.
        try { await api('prediction', {id: row.id, category, rev: row.categoryRev}); }
        catch (error) { if (error.message !== '409') break; }
      }
    } finally { running = false; }
  }
  globalThis.dayfoldAI = Object.freeze({status, enable, onSync,
    suggest: row => request('suggest', [row]), brief: rows => request('brief', rows)});
})();

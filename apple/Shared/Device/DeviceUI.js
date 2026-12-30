// Installed at document start for the bundled main document only.
// A missing or broken native handler must never fall back to the network.
(() => {
  'use strict';
  const allowed = new Set([
    'status','inbox','refresh','manage','digest','export','choice','undo','category','replyState','prediction',
    'preferences','settings','history','brief','display','mark','flagging','delivery','senderPreference',
    'message','drafts','draftFile','save','review','submit'
  ]);
  async function request(action, payload = {}) {
    if (!allowed.has(action) || !payload || typeof payload !== 'object' || Array.isArray(payload)) throw Error('400');
    let reply;
    try {
      const raw = await window.webkit.messageHandlers.dayfoldDevice.postMessage({action,payload});
      reply = JSON.parse(raw);
      if (!Number.isInteger(reply.status) || reply.status < 200 || reply.status > 599 ||
          !Object.hasOwn(reply,'value')) throw Error();
    } catch { throw Error('503'); }
    return {status:reply.status, ok:reply.status === 200, json:async () => reply.value};
  }
  async function exportFile(name, base64) {
    if (typeof name !== 'string' || typeof base64 !== 'string' || base64.length % 4 ||
        base64.length / 4 * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0) > 25 * 1024 * 1024)
      throw Error('413');
    const response = await request('export', {name, base64});
    if (!response.ok) throw Error(response.status);
  }
  function uuid() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, x => x.toString(16).padStart(2,'0')).join('');
    return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
  }
  function changed() { document.dispatchEvent(new Event('dayfold-device-changed')); }
  Object.defineProperty(globalThis,'dayfoldDevice',{value:Object.freeze({request,uuid,exportFile,changed})});
})();

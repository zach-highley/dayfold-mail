// Called once by DeviceEngine in a private JavaScriptCore VM. All factories
// are signed resources chosen at build time. There is no dynamic file loader.
(function (factories, sql, uuid, digest, size, perform, complete) {
  'use strict';
  const clone = value => JSON.parse(JSON.stringify(value));
  const unavailable = '{"status":503,"value":{}}';
  class Bytes {
    constructor(encoded) {
      const count = size(encoded);
      this.base64 = count < 0 ? '' : encoded;
      this.length = this.byteLength = Math.max(count, 0);
    }
    toString(encoding) {
      if (encoding !== 'base64') throw Error('Invalid encoding');
      return this.base64;
    }
  }
  const Buffer = {from(data, encoding) {
    if (data instanceof Bytes) return data;
    if (encoding !== 'base64' || typeof data !== 'string') throw Error('Invalid bytes');
    return new Bytes(data);
  }};
  function createHash(name) {
    if (name !== 'sha256') throw Error('Invalid digest');
    return {update(data) {
      const binary = data instanceof Bytes;
      const hash = digest(binary ? data.base64 : data, binary);
      if (!/^[0-9a-f]{64}$/.test(hash)) throw Error('Digest unavailable');
      return {digest(format) {
        if (format !== 'hex') throw Error('Invalid format');
        return hash;
      }};
    }};
  }
  function query(file, operation, text = '', args = []) {
    const values = args.map(v => v instanceof Bytes ? {base64:v.base64} : v);
    const response = sql(file, operation, text, values);
    if (response?.ok !== true) throw Error('Storage unavailable');
    return response.value;
  }
  class DatabaseSync {
    constructor(file) {
      query(file, 'open');
      this.file = file;
    }
    get isTransaction() { return query(this.file, 'transaction'); }
    exec(text) { query(this.file, 'exec', text); }
    close() { query(this.file, 'close'); }
    prepare(text) {
      return {
        run:(...args) => ({changes:query(this.file, 'run', text, args)}),
        all:(...args) => query(this.file, 'all', text, args),
        get:(...args) => {
          const [row] = query(this.file, 'get', text, args);
          if (row?.content?.base64 !== undefined) row.content = new Bytes(row.content.base64);
          return row;
        }
      };
    }
  }
  const cache = new Map([
    ['node:sqlite', {DatabaseSync}], ['node:crypto', {createHash, randomUUID:uuid}],
    ['node:fs', Object.freeze({})], ['node:http', Object.freeze({})]
  ]);
  function require(key) {
    if (cache.has(key)) return cache.get(key);
    if (!Object.hasOwn(factories, key)) throw Error('Unavailable module');
    const module = {exports:{}};
    factories[key](module, require, Buffer, clone);
    cache.set(key, module.exports);
    return module.exports;
  }

  // Only the mail module calls the transport. A rejected read becomes 503,
  // and a rejected send becomes the mail module's durable unconfirmed state.
  const pending = new Map();
  function transport(operation, id, data) {
    return new Promise((resolve, reject) => {
      const key = uuid();
      pending.set(key, {resolve, reject});
      perform(key, operation, id, data);
    });
  }
  const policy = require('./DevicePolicy.js')({
    read:(_, item, part) => transport('read', item.id, part),
    send:(message, account) => transport('send', account, JSON.stringify(message))
  });
  return {
    update(raw) { policy.update(raw); return true; },
    beginChange:policy.beginChange,
    endChange() { policy.endChange(); return true; },
    answer(key, json) {
      const handler = pending.get(key);
      if (!handler) return false;
      pending.delete(key);
      try { handler.resolve(JSON.parse(json)); } catch { handler.reject(Error('Unavailable')); }
      return true;
    },
    request(key, action, body, peer) {
      policy.request(action, body, peer).then(({status, value}) => {
        complete(key, JSON.stringify({status, value:value ?? {}}));
      }).catch(() => complete(key, unavailable));
      return true;
    }
  };
})

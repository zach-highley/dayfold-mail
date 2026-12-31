'use strict';
const os = require('node:os'), path = require('node:path'), http = require('node:http');
const {connector} = require('./connector.cjs');
const {store} = require('./choices.cjs');
const {categories} = require('./categories.cjs');
const {mail} = require('./mail.cjs');
const {assistant} = require('./assistant.cjs');
const {handler} = require('./http.cjs');
const {management, project, persist, workspace} = require('./connections.cjs');

async function start(link, root, port = 8811, {managed = false} = {}) {
  const file = workspace(root);
  const choices = store(file('choices.sqlite'));
  const filters = categories(file('categories.sqlite'));
  const delivery = require('./delivery.cjs').delivery(file('delivery.sqlite'));
  const display = require('./preferences.cjs').preferences(file('preferences.sqlite'));
  const client = mail(file('mail.sqlite'), link, require('./pictures.cjs').pictures());
  const agent = assistant(file('settings.sqlite'), choices, null);
  let current, timer, server, manager, closed = false, generation = 0;
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    server?.close();
    server?.closeAllConnections();
    manager?.close();
    link.close(); agent.close(); client.close(); choices.close(); filters.close(); delivery.close(); display.close();
  }
  function publish(snapshot) {
    if (closed) return;
    if (!managed && current && current.accounts.map(a => a.id).sort().join() !==
        snapshot.accounts.map(a => a.id).sort().join()) throw Error('Account set changed');
    persist(file('inbox.json'), snapshot || {at: 0, indexTime: 0, accounts: [], items: []});
    current = snapshot && {...snapshot, generation, richSenders: snapshot.senders};
    if (current) agent.tick({...filters.annotate(current), delivery:delivery.read(), marks:display.marks(new Set(current.items.map(r=>r.id)))}, Math.floor(Date.now() / 1000));
  }
  async function refresh() {
    if (manager) return manager.refresh();
    publish(project(await link.sync()));
  }
  function schedule() {
    if (closed) return;
    timer = setTimeout(async () => {
      try { await refresh(); }
      catch { console.error('Refresh failed. Check your account connections.'); }
      schedule();
    }, 120000);
  }
  try {
    // The foreground wizard verifies accounts before listening. Managed mode
    // must expose the account panel first. Neither can serve a previous cache.
    if (!managed) await refresh();
    let serve;
    server = http.createServer((req, res) => serve(req, res));
    server.requestTimeout = 15000;
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    if (managed) {
      manager = management({link, origin, mail: client, root: file('direct'), onSnapshot: publish,
        onChange() {
          generation++;
          current = null;
          publish(null);
        },
        onFailure() { if (current) current = {...current, generation: ++generation, senders: [], richSenders: []}; }
      });
    }
    serve = handler({permitted: ip => ip === '127.0.0.1', origin, read: () => current,
      choices, mail: client, assistant: agent, filters, delivery, display, management: manager});
    if (manager) void refresh();
    schedule();
    return {origin, close, refresh};
  } catch (error) { close(); throw error; }
}

if (require.main === module) {
  process.umask(0o077);
  const root = path.join(os.homedir(), '.local/state/dayfold-mail');
  const run = async () => {
    const file = workspace(root);
    const managed = process.argv[2] === '--accounts';
    if (process.argv.length !== (managed ? 3 : 2)) throw Error('Unknown option');
    if (managed) workspace(file('direct'));
    const link = managed ? connector({root: file('direct'), origin: 'http://127.0.0.1:8811'}) : connector();
    let service;
    const stop = () => { if (service) service.close(); else link.close(); process.exit(0); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    service = await start(link, root, 8811, {managed});
    console.log('Open ' + service.origin + (managed ? '/#connections' : '') + ' on this computer. Press Ctrl+C to stop.');
  };
  run().catch(() => {
    console.error('Startup failed. Check the foreground terminal, provider setup, private state directory and port 8811.');
    process.exitCode = 1;
  });
}
module.exports = {start};

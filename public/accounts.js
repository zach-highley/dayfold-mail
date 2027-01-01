'use strict';
// Account sign-in, credentials and provider configuration stay in the native
// sheet. The page learns only the identities and permissions in the snapshot.
function bindDeviceManager(container){
 const button=container.querySelector('[data-manage]');
 const status=container.querySelector('[role=status]');
 button.onclick=async()=>{
  button.disabled=true;status.textContent='';
  try{
   await api('manage');
   if(button.isConnected)button.closest('dialog[open]')?.close();
  }catch{status.textContent='Couldn’t open Mail accounts. Try again.'}
  finally{button.disabled=false}
 };
}
function deviceWelcome(setup){
 if($('connectAccount')&&$('connectAccount').dataset.setup===String(setup))return;
 const host=$('rows');
 host.innerHTML='<section class="welcome"><img width="72" height="72" src="/icon.svg" alt="">'+
  (setup?'<h2>Connect your mail</h2><p>Add a mail account on this device or try checking for mail again.</p>':
   '<h2>Couldn’t load mail</h2><p>Check your connection or open Mail accounts to reconnect.</p>')+
  '<button id="connectAccount" data-manage data-setup="'+setup+'" class="primary">Manage accounts</button>'+
  '<button id="retryMail">Try again</button><p role="status"></p></section>';
 bindDeviceManager(host);
 $('retryMail').onclick=getMail;
}
function deviceAccounts(panel){
 const accounts=data?.accounts||[];
 panel.innerHTML=heading('On this device')+group(accounts.map(a=>{
  const warning=data.reconnectAccounts?.includes(a.id)?' · Sign in again':
    data.partialAccounts?.includes(a.id)?' · Some mail couldn’t load':
    data.failedAccounts?.includes(a.id)||refreshFailed&&!data.failedAccounts?.length?' · Couldn’t refresh':'';
  return '<div class="pref-row"><span class="identity"><b>'+esc(a.address)+'</b><small>'+
    esc(a.provider)+warning+'</small></span></div>';
 }).join('')+'<button class="pref-row" data-manage>Manage accounts'+icon('left')+'</button>')+
 '<p role="status" id="accountFeedback"></p>'+
 caption('Dayfold checks the latest Inbox messages in each account, up to 50 for Gmail and 200 for iCloud or other IMAP accounts.')+
 caption('Drafts, attached files, flags and filter choices stay on this device. Add or reconnect an account in Manage accounts.');
 bindDeviceManager(panel);
}

// Mounted inside Settings. Keep secrets out of URLs, history and page storage.
async function openConnections(container) {
  const panel = document.createElement('section');
  panel.className = 'connectionPanel';
  container.replaceChildren(panel);
  if(globalThis.dayfoldDevice||globalThis.location?.protocol==='dayfold-inbox:')return deviceAccounts(panel);
  const active = () => panel.isConnected && !!panel.closest('dialog[open]');
  const native = !!globalThis.webkit?.messageHandlers?.dayfoldAI;
  const browser = '<a class="pref-row external" href="/#connections" target="_blank" rel="noopener noreferrer">Open account setup in your browser' + icon('open') + '</a>';
  const part = text => '<p class="pref-caption">' + esc(text) + '</p>';
  const title = text => '<h3 class="pref-heading">' + esc(text) + '</h3>';
  const block = html => '<div class="pref-group">' + html + '</div>';
  const button = (action, label, tail = '') => '<button type="button" class="pref-row" data-action="' + action + '">' + label + tail + '</button>';
  const input = (key, label, type = 'text', value = '', fixed = false) =>
    '<label class="pref-row form-field">' + label + '<input name="' + key + '" type="' + type + '" required autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" value="' +
    esc(value) + '"' + (fixed ? ' readonly' : '') + '></label>';
  const el = id => panel.querySelector('#' + id);
  const fallback = () => block((data?.accounts || []).map(a =>
    '<div class="pref-row"><span>' + esc(a.address) + '</span><small>' + esc(a.provider) + '</small></div>'
  ).join('')) + part('These accounts are connected through the server’s foreground session.');
  const isolated = () => state?.managed === false && state.isolated === true;
  const checkSignIn = button('status', 'Check sign-in status', icon('refresh'));
  const handoff = block(browser + checkSignIn) + part('Finish Google sign-in in your system browser. Return here to check the connection.');
  let state, working = false, page = 0, stopWatching, returningId;
  function show(html, announcement = '') {
    stopWatching?.();
    page++;
    panel.innerHTML = html + '<p id="accountFeedback" class="pref-caption" role="status" aria-atomic="true"></p>';
    el('accountFeedback').textContent = announcement;
    const scroll = panel.closest('.pref-scroll');
    if (scroll) scroll.scrollTop = 0;
  }
  // Observe only a browser handoff or a pending sign-in. Never refresh an editable form.
  function watchReturn() {
    const controller = new AbortController(), options = {signal: controller.signal};
    const observer = new MutationObserver(() => { if (!active()) stopWatching?.(); });
    observer.observe(panel.closest('dialog'), {childList: true, subtree: true, attributes: true, attributeFilter: ['open']});
    stopWatching = () => { observer.disconnect(); controller.abort(); stopWatching = undefined; };
    let away = document.hidden || !document.hasFocus();
    const left = () => { away = true; };
    const returned = () => {
      if (!away || document.hidden || working || !active()) return;
      checkStatus();
    };
    panel.querySelector('.external')?.addEventListener('click', left, options);
    window.addEventListener('blur', left, options);
    window.addEventListener('focus', returned, options);
    document.addEventListener('visibilitychange', () => document.hidden ? left() : returned(), options);
  }
  function checkStatus() {
    stopWatching?.();
    return run(async () => {
      await refresh('Account status updated.');
      if (!active()) return;
      const index = returningId ? state.accounts?.findIndex(a => a.id === returningId) : -1;
      const status = panel.querySelector('[data-action="status"]');
      const account = panel.querySelector('[data-action="account-' + index + '"]:enabled');
      (account || status || panel.querySelector('button:enabled'))?.focus();
      if (!status) returningId = undefined;
    });
  }
  function detail(html) {
    show(button('back', icon('left') + ' All accounts') + html);
    if (panel.querySelector('.external')) watchReturn();
    const first = panel.querySelector('input:not([readonly]), .external') || panel.querySelector('[data-action="back"]');
    first?.focus({preventScroll: true});
  }
  function label(account) {
    const source = state.restricted ? 'Apple Mail' : 'Ready to connect';
    return ({locked: 'Vault locked', pending: source, connected: account.allowSend ? 'Direct · Read and send' : 'Direct · Read only',
      saved: 'Saved · Waiting to sync', reconnect: 'Reconnect required'})[account.status] || 'Check connection';
  }
  function showIsolated() {
    const accounts = (data?.accounts || []).filter(a => a.provider === 'Dayfold TEST' && a.address);
    const list = accounts.length ? '<ul class="pref-group test-addresses" role="list" aria-label="Allowed TEST addresses">' +
      accounts.map(a => '<li class="pref-row identity">' + esc(a.address) + '</li>').join('') + '</ul>' :
      part('No TEST addresses are available yet.') + block(button('status', 'Check again', icon('refresh')));
    show(title('Dayfold TEST') + part('This local mailbox can send and receive TEST mail only between the addresses listed here.') +
      list + block(button('logout', 'Sign out')));
  }
  function showAccounts(message) {
    if (isolated()) return showIsolated();
    const pair = data?.canPair === true && !data.isolated && !state.isolated && location.protocol === 'https:'
      ? block('<a class="pref-row external" href="/connect" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Connect another device' + icon('open') + '</a>') : '';
    if (!state.managed) return show(fallback() + pair);
    let content = '';
    if (state.googlePending) {
      content += part('Finish Google sign-in in the browser where you started. The request expires after five minutes.') +
        block(checkSignIn + (state.canCancel ? button('cancel', 'Cancel sign-in') : ''));
    }
    if (!state.vaultReady) content += part('Unlock the server’s Keychain or Secret Service to manage direct connections.');
    if (state.syncStatus === 'failed' && state.vaultReady)
      content += part('The last sync failed. Check your connection and reconnect any accounts marked below.');
    if (state.busy) {
      const count = state.progress?.scanned;
      content += part(Number.isSafeInteger(count) ? 'Syncing accounts · ' + count.toLocaleString() + ' checked' : 'Syncing accounts…');
    }
    const blocked = state.busy || state.googlePending || !state.vaultReady;
    if (state.accounts.length) {
      content += block(state.accounts.map((a, i) => button('account-' + i,
        '<span class="identity"><b>' + esc(a.address) + '</b><small>' + esc(a.provider) + ' · ' + esc(label(a)) + '</small></span>',
        icon('left'))).join(''));
      content += part(state.restricted
        ? 'These accounts share flags, drafts and filters. Each can use its existing Apple Mail connection or connect directly.'
        : 'Your accounts share one inbox. Select an account to change its connection.');
    }
    if (!state.restricted) {
      content += title('Add an account') + block(['Google', 'iCloud', ...(state.imapReady ? ['IMAP'] : [])].map(provider =>
        button('add-' + provider, provider === 'IMAP' ? 'Other mail account' : provider, icon('left'))).join(''));
    }
    if (!state.googleReady) {
      content += title('Google sign-in') + block(button('client', state.googleStatus === 'invalid'
        ? 'Check Google client settings' : 'Set up Google sign-in', icon('left')));
    }
    if (blocked && !state.googlePending) {
      content += block(button('status', state.busy ? 'Check progress' : 'Check vault status', icon('refresh')));
    } else if (!blocked && (state.accounts.length || state.syncStatus === 'failed')) {
      content += block(button('sync', 'Sync accounts', icon('refresh')));
    }
    show(content + pair, message);
    if (blocked) panel.querySelectorAll('[data-action^="add-"],[data-action^="account-"],[data-action="sync"]').forEach(b => b.disabled = true);
    if (state.googlePending) watchReturn();
  }

  async function refresh(message = '') {
    const epoch = page;
    try {
      const info = await api('connections');
      if (!active() || epoch !== page) return;
      state = info;
      showAccounts(message);
    } catch {
      if (!active() || epoch !== page) return;
      show(block(button('status', 'Try again', icon('refresh'))), 'Account settings are unavailable. Check the server connection.');
    }
  }
  function googleSetup() {
    let content = title('Google sign-in');
    if (native) return detail(content + handoff);
    const web = state.clientType === 'web';
    content += part('In Google Cloud, enable the Gmail API for a dedicated project. Configure the audience and include your addresses as test users if needed.');
    content += part(web ? 'Create a Web application client with this exact authorized redirect URI.' :
      'Create a Desktop app client for this computer. A Web application client must use this exact redirect URI.');
    content += block('<div class="pref-row"><code id="redirect">' + esc(state.redirectUri) +
      '</code><button class="pref-action" data-action="copy">Copy</button></div>');
    if (state.canInstall && state.googleStatus === 'missing') {
      content += title('Client details') + block('<label class="pref-row form-field">Downloaded JSON<input id="googleJSON" type="file" accept=".json,application/json"></label>' +
        button('import', 'Import Google client', icon('forward')));
      content += part('Only import the JSON from your own project. The server stores the client privately. You’ll approve each account separately.');
    } else {
      content += part(state.canInstall ? 'Ask the server owner to check the existing client. Import will never replace a saved client.' :
        'Use the server owner’s approved device to import the client.');
    }
    detail(content);
  }
  function form(provider, account) {
    const google = provider === 'Google', imap = provider === 'IMAP';
    const connected = account && ['connected', 'saved', 'reconnect'].includes(account.status);
    const name = imap ? 'Other mail account' : provider;
    let content = title(name);
    if (google && native) {
      returningId = account?.id;
      if (account) content += part(account.address);
      content += handoff;
    } else if (google && !state.googleReady) {
      content += block(button('client', 'Set up Google sign-in', icon('left')));
    } else {
      const address = input('address', 'Email address', 'email', account?.address || '', !!account);
      const password = google ? '' : input('password', imap ? 'App password' : 'App-specific password', 'password');
      const allow = '<label class="pref-row">Allow sending<input type="checkbox" name="allowSend" role="switch"' +
        (account?.allowSend ? ' checked' : '') + '></label>';
      content += '<form id="accountForm" autocomplete="off">' + block(address + password + allow) +
        part(google ? 'Dayfold requests Gmail read access. Turn on sending to also request Gmail send access.' :
          imap ? 'Use the app password issued by your provider. Incoming mail requires IMAP over TLS on port 993.' :
          'At account.apple.com, open Sign-In and Security and create an app-specific password for Dayfold. Use your primary iCloud Mail address.');
      if (imap) {
        content += title('Incoming mail') + block(input('imapHost', 'IMAP server') +
           input('imapUser', 'Username').replace(' required', ' placeholder="Email address"'));
        content += '<fieldset id="smtpSettings" hidden disabled><legend>Outgoing mail</legend>' +
          block(input('smtpHost', 'SMTP server') + input('smtpUser', 'Username').replace(' required', ' placeholder="Email address"') +
          '<label class="pref-row">Security<select name="smtpPort"><option value="587">STARTTLS · 587</option><option value="465">TLS · 465</option></select></label>') + '</fieldset>';
      }
      content += part('Sending always requires your review. The server keeps credentials in its OS credential store.') +
        '<button class="primary" id="accountSubmit" type="submit">' + (google ? 'Continue with Google' : 'Connect ' + esc(name)) + '</button></form>';
    }
    if (connected) content += block(button('remove', 'Disconnect direct access'));
    detail(content);
    const form = el('accountForm');
    if (form) {
      if (imap) {
        const toggle = () => { el('smtpSettings').hidden = el('smtpSettings').disabled = !form.elements.allowSend.checked; };
        form.elements.allowSend.onchange = toggle;
        toggle();
      }
      form.onsubmit = e => {
        e.preventDefault();
        if (working || !form.reportValidity()) return;
        const values = Object.fromEntries(new FormData(form));
        values.address = values.address.trim();
        values.allowSend = form.elements.allowSend.checked;
        if (!google) form.elements.password.value = '';
        if (imap) {
          if (values.smtpPort) values.smtpPort = Number(values.smtpPort);
          for (const key of ['smtpUser', 'imapUser']) if (!values[key]) delete values[key];
        }
        run(async () => {
          const result = await api(google ? 'connectGoogle' : imap ? 'connectIMAP' : 'connectICloud', values);
          if (google && active()) {
            const target = new URL(result.url);
            if (target.origin !== 'https://accounts.google.com' || target.pathname !== '/o/oauth2/v2/auth') throw Error();
            location.assign(target.href);
          } else if (!google) {
            if (!/^[a-f0-9]{32}$/.test(result?.id) || (account && account.id !== result.id)) throw Error();
            await refresh('Account saved. Check sync status here.');
            await load(true);
          }
        }, google ? 'Couldn’t start sign-in. Check the address and Google client.' :
          'Couldn’t connect. Check the address and app password, then try again.');
      };
    }
    const remove = panel.querySelector('[data-action="remove"]');
    if (remove) remove.onclick = () => {
      detail(title('Disconnect ' + account.address + '?') + part(state.restricted
        ? 'Direct access will be removed from this server. Reading and sending will return to Apple Mail for this account.'
        : 'This removes the direct connection from this server. Your mail stays with your provider.') +
        part('You can revoke access separately with your provider.') + block(button('disconnect', 'Disconnect direct access')));
      panel.querySelector('[data-action="disconnect"]').onclick = () => run(async () => {
        await api('disconnect', {id: account.id});
        await refresh('Direct access disconnected.');
        await load(true);
      });
    };
  }
  async function run(work, failure = 'Couldn’t save the connection. Check the server and try again.') {
    if (working) return;
    working = true;
    const feedback = el('accountFeedback');
    const controls = [...panel.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')];
    for (const control of controls) control.disabled = true;
    feedback.textContent = 'Checking…';
    try { await work(); }
    catch (err) {
      if (active()) feedback.textContent = err.message === '409' ?
        'A sync or sign-in is in progress. Return to accounts to check its status.' : failure;
      if (active()) feedback.scrollIntoView({block:'nearest'});
    } finally {
      working = false;
      for (const control of controls) control.disabled = false;
    }
  }
  panel.onclick = event => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!action || working || !active()) return;
    if (action === 'status') return checkStatus();
    if (action === 'logout' && isolated()) return run(async () => {
      await api('logout', {});
      history.replaceState(null, '', '/');
      location.reload();
    }, 'Couldn’t sign out. Try again.');
    if (action === 'back') {
      returningId = undefined;
      return refresh();
    }
    if (action === 'client') return googleSetup();
    if (action === 'copy') return run(async () => {
      await navigator.clipboard.writeText(state.redirectUri);
      el('accountFeedback').textContent = 'Copied redirect URI.';
    }, 'Select and copy the address manually.');
    if (action === 'import') return run(async () => {
      const picker = el('googleJSON'), file = picker.files[0]; picker.value = '';
      if (!file || file.size > 32768) throw Error();
      const client = JSON.parse(await file.text());
      await api('googleClient', {client});
      await refresh('Google sign-in is ready. Select an account to continue.');
    }, 'Choose a valid Google client JSON with the correct redirect URI.');
    if (action === 'cancel' || action === 'sync') return run(async () => {
      await api(action === 'sync' ? 'syncAccounts' : 'cancelGoogle');
      await refresh();
      await load(true);
    });
    if (action.startsWith('account-')) {
      const account = state.accounts[Number(action.slice(8))];
      return form(account.provider, account);
    }
    if (action.startsWith('add-')) return form(action.slice(4));
  };
  const failed = location.hash === '#connections-failed';
  if (failed) history.replaceState(null, '', '/#connections');
  show(part('Checking accounts…'));
  await refresh(failed ? 'Google sign-in wasn’t completed. Try again with the same address and device.' : '');
}

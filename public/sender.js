'use strict';

// Defaults apply only to new messages. Replies, forwards and saved drafts
// keep their original From field. Sending is always checked again on review.
const outgoingSender = (() => {
  const accounts = data => Array.isArray(data?.accounts) ? data.accounts : [];
  const identifier = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(id);

  function identity(list, id) {
    if (!identifier(id)) return '';
    const matches = list.filter(a => a?.id === id);
    const address = matches[0]?.address;
    if (matches.length !== 1 || typeof address !== 'string' || !address) return '';
    // The editor uses the address as its option value. Ambiguous addresses
    // cannot safely identify the account that was selected.
    const same = a => typeof a?.address === 'string' && a.address.toLowerCase() === address.toLowerCase();
    return list.filter(same).length === 1 ? address : '';
  }

  function options(data) {
    if (data?.capabilities?.send !== true) return [];
    const list = accounts(data), allowed = data.senders;
    // Legacy snapshots omit the per-account list. An empty list denies all.
    if (allowed !== undefined && !Array.isArray(allowed)) return [];
    return list.filter(a => (allowed === undefined || allowed.includes(a?.id)) && identity(list, a?.id));
  }

  function address(data, view) {
    const list = accounts(data);
    // A refreshed snapshot can remove the mailbox while its view is open.
    // Canonical mailbox IDs remain distinguishable from Inbox and filter views.
    if (typeof view === 'string' && view && (/^[a-f0-9]{32}$/.test(view) || list.some(a => a?.id === view)))
      return identity(list, view);
    const preferred = data?.senderPreference;
    // A saved choice can become read-only. Preserve it for the editor's
    // warning. If the account disappeared, require a new manual choice.
    if (preferred != null && preferred.account !== '') return identity(list, preferred.account);
    // Automatic mode still allows drafts when none of the accounts can send.
    return options(data)[0]?.address ?? identity(list, list[0]?.id);
  }

  function valid(input, snapshot) {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Reflect.ownKeys(input).length !== 2 || !Object.hasOwn(input, 'revision') ||
        !Object.hasOwn(input, 'account')) return false;
    const {revision, account} = input;
    if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) return false;
    // Validation is stricter than reading a saved choice. The storage layer
    // compares the supplied revision with the current one before writing.
    return account === '' || (identifier(account) && options(snapshot).some(a => a.id === account));
  }

  return Object.freeze({address, options, valid});
})();
if (typeof module === 'object' && module?.exports) module.exports = outgoingSender;
else globalThis.outgoingSender = outgoingSender;

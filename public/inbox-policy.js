'use strict';

// Only Inbox membership depends on delivery preferences. Flagged, category
// views, search and Archive can still read the original message and choices.
const inboxPolicy = (() => {
  const parents = Object.freeze(['warm', 'support', 'sponsor', 'finance', 'travel', 'updates', 'personal']);
  const subfilters = Object.freeze(['finance.purchases', 'finance.receipts', 'finance.refunds',
    'finance.statements', 'updates.developer', 'updates.newsletters', 'updates.offers']);
  // Both signs of a subfilter occupy the same slot. Reject the entire policy
  // on an unknown key, a duplicate or contradictory instructions.
  const slots = new Map([...parents, ...subfilters].map((key, i) => [key, 1 << i]));
  for (const key of subfilters) slots.set('!' + key, slots.get(key));
  const off = value => value === false || value === 0;

  function valid(prefs) {
    if (!Number.isSafeInteger(prefs?.revision) || prefs.revision < 0) return false;
    const keys = prefs.filterOnly;
    if (!Array.isArray(keys) || keys.length > parents.length + subfilters.length) return false;
    let used = 0;
    for (let i = 0; i < keys.length; ++i) {
      if (typeof keys[i] !== 'string' || keys[i].length > 32) return false;
      const bit = slots.get(keys[i]);
      if (!bit || (used & bit)) return false;
      used |= bit;
    }
    return true;
  }

  function setting(key, prefs) {
    if (!valid(prefs)) return undefined;
    if (parents.includes(key)) return prefs.filterOnly.includes(key);
    if (!subfilters.includes(key)) return undefined;
    if (prefs.filterOnly.includes(key)) return true;
    if (prefs.filterOnly.includes('!' + key)) return false;
    return undefined;
  }

  function selected(category, prefs, subfilter) {
    if (!parents.includes(category) || !valid(prefs)) return false;
    if (subfilter === undefined || subfilter === '') return prefs.filterOnly.includes(category);
    if (typeof subfilter !== 'string' || subfilter.length > 16) return false;
    const key = category + '.' + subfilter;
    if (!subfilters.includes(key) || prefs.filterOnly.includes('!' + key)) return false;
    return prefs.filterOnly.includes(key) || prefs.filterOnly.includes(category);
  }

  function filterOnly(row, prefs) {
    // Existing clients only recorded revisions. Without an explicit retention
    // choice, treat a previous user interaction as a request to stay in Inbox.
    if (!row || !Number.isSafeInteger(row.rev) || row.rev < 0 ||
        (row.keep === undefined ? row.rev !== 0 : row.keep !== false) || !off(row.done) || row.later !== 0 ||
        !off(row.star) || row.flagged !== false || row.important !== false ||
        row.priority !== false || row.reason !== '') return false;
    if (row.categorySource !== 'manual' && row.categorySource !== 'rules') return false;
    if ((row.protected !== undefined && row.protected !== false) ||
        (row.needsReply !== undefined && row.needsReply !== false)) return false;
    if (row.category === 'updates' && row.subfilter === 'other' && row.routine === true)
      return selected(row.category, prefs);
    return selected(row.category, prefs, row.subfilter);
  }

  // Only the exact revision written by cleanup may yield to new evidence.
  // Project this on read. A stale preview must never write over user choices.
  function archived(row) {
    if (row?.autoArchive !== true) return row?.done === true || row?.done === 1;
    return off(row.star) && row.flagged === false && row.important === false &&
      row.priority === false && !row.protected && !row.needsReply && !row.reason &&
      row.unread === false && row.providerUnread !== true && row.markState !== 'unread';
  }

  function keepInInbox(row, prefs, now) {
    if (archived(row)) return false;
    if (off(row?.star) && row.flagged === false && Number.isSafeInteger(now) && now >= 0 &&
        Number.isSafeInteger(row.later) && row.later > now) return false;
    return !filterOnly(row, prefs);
  }

  function eligible(r,now) {
    if(!r||!Number.isSafeInteger(now)||now<=0)return false;
    // A broad provider hint cannot turn a bill, a support thread or a manually
    // filed message into a promotion. Older collectors omit the category fields.
    if(r.category!==undefined&&(r.category!=='updates'||!['offers','other'].includes(r.subfilter)))return false;
    return r.routine===true&&(r.categorySource===undefined||r.categorySource==='rules')&&
      !r.needsReply&&r.subfilter!=='service'&&r.subfilter!=='bills'&&r.old===true&&r.unread===false&&r.flagged===false&&
      r.important===false&&r.priority===false&&!r.protected&&!r.reason&&
      Number.isSafeInteger(r.time)&&r.time>0&&r.time<now-30*86400&&
      typeof r.header==='string'&&/^[^\s<>@]+@[^\s<>@]+$/.test(r.header);
  }
  function cleanup(row,prefs,now) {
    if(!row||(row.rev??0)!==0||row.keep||row.done||row.star||(row.later??0)!==0||row.markState==='unread')return false;
    if(prefs&&!valid(prefs))return false;
    if(row.subfilter&&setting(row.category+'.'+row.subfilter,prefs)===false)return false;
    return row.providerUnread!==true&&eligible(row,now);
  }

  return Object.freeze({archived, eligible, cleanup, filterOnly, keepInInbox, setting, selected, valid, parents, subfilters});
})();
if (typeof module === 'object' && module?.exports) module.exports = inboxPolicy;

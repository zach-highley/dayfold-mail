'use strict';
// Shared by the local and closed-domain delivery stores.
const policy = require('./public/inbox-policy.js');
const DAY=86400;
const options = [...policy.parents, ...policy.subfilters];
const valid = n => Number.isSafeInteger(n) && n >= 0;

function validChange(input, now) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !valid(now) ||
      !valid(input.revision) || input.revision === Number.MAX_SAFE_INTEGER) return false;
  const undo = input.undo === true;
  const fields = undo ? ['revision', 'undo'] : ['revision', 'category', 'filterOnly'];
  if (Object.keys(input).length !== fields.length || !fields.every(key => Object.hasOwn(input, key))) return false;
  return undo || (options.includes(input.category) && typeof input.filterOnly === 'boolean') ||
    (policy.subfilters.includes(input.category) && input.filterOnly === null);
}

function update(current, category, filterOnly) {
  const selected = new Set(current.filterOnly);
  selected.delete(category);
  selected.delete('!' + category);
  if (filterOnly === true) selected.add(category);
  if (filterOnly === false && policy.subfilters.includes(category)) selected.add('!' + category);
  return options.map(key => selected.has('!' + key) ? '!' + key : key).filter(key => selected.has(key));
}

function eligible(r,now) {
  // A broad provider hint cannot turn a bill, a support thread or a manually
  // filed message into a promotion. Older collectors omit the category fields.
  if(r.category!==undefined&&(r.category!=='updates'||!['offers','other'].includes(r.subfilter)))return false;
  return r.routine===true&&(r.categorySource===undefined||r.categorySource==='rules')&&
    !r.needsReply&&r.subfilter!=='service'&&r.subfilter!=='bills'&&r.old===true&&r.unread===false&&r.flagged===false&&
    r.important===false&&r.priority===false&&!r.protected&&!r.reason&&
    Number.isSafeInteger(r.time)&&r.time>0&&r.time<now-30*DAY&&
    typeof r.header==='string'&&/^[^\s<>@]+@[^\s<>@]+$/.test(r.header);
}

module.exports={validChange,update,eligible};

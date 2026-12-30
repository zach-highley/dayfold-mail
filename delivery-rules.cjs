'use strict';
// Shared by the local and closed-domain delivery stores.
const policy = require('./public/inbox-policy.js');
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

module.exports={validChange,update,eligible:policy.eligible};

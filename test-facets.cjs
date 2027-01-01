'use strict';
// TEST. Every address and preview is synthetic.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {facets} = require('./facets.cjs');
const {project} = require('./sorting.cjs');
const inboxPolicy = require('./public/inbox-policy.js');

const base = Object.freeze({sender:'person@example.test', categorySource:'rules', rev:0, later:0,
  star:false, done:false, priority:false, flagged:false, important:false, reason:''});
const classify = (category, subject, snippet = '', sender = base.sender) =>
  facets(Object.freeze({...base, sender, subject, snippet}), category);

test('TEST Finance distinguishes action needed, money received, purchases and statements', () => {
  for (const [expected, subject, snippet] of [
    ['bills', 'Invoice #TEST-44', 'Please confirm the attached amount.'],
    ['bills', 'Payment failed', 'Your last payment receipt is attached.'],
    ['bills', 'Your subscription renews next week'],
    ['bills', 'Bill reminder'],
    ['purchases', 'Your order has shipped', 'Download a copy of your invoice.'],
    ['purchases', 'Thanks for your purchase'],
    ['purchases', 'Transaction alert'],
    ['receipts', 'Receipt for your order', 'View our refund policy.'],
    ['receipts', 'Your invoice has been paid'],
    ['receipts', 'TEST', 'Payment received.'],
    ['refunds', 'Order refunded', 'Your card has been credited.'],
    ['refunds', 'Refund processed for your order'],
    ['statements', 'Your monthly statement', 'Review the amount due.'],
    ['statements', 'Tax documents are ready'],
    ['other', 'Statement of work'],
    ['other', 'Read receipt requested'],
    ['other', 'Review the refund policy'],
    ['other', 'Thank you for your help'],
  ]) assert.equal(classify('finance', subject, snippet).subfilter, expected, subject);
});

test('TEST Updates prefer the subject to incidental promotions and identify service notices', () => {
  for (const [expected, subject, snippet, sender] of [
    ['developer', 'Pull request ready for code review'],
    ['developer', 'Deployment succeeded', 'View the latest campaigns.'],
    ['developer', 'TEST repository comment', '', 'notifications@github.com'],
    ['developer', 'A comment', '', 'notifications@github.com'],
    ['developer', 'Issue #42 updated', 'Review requested on a pull request.', 'notifications@github.com'],
    ['newsletters', 'Issue #42', 'In our latest issue', 'editor@example.test'],
    ['newsletters', 'Weekly digest', 'Save 20% this weekend'],
    ['newsletters', 'The morning edition'],
    ['newsletters', 'A note from the editor', '', 'newsletter@example.test'],
    ['service', 'New sign-in to your account', 'View our latest newsletter.'],
    ['service', 'Security alert', '', 'notifications@github.com'],
    ['service', 'Scheduled maintenance'],
    ['service', 'TEST notice', 'Your verification code is ready.'],
    ['offers', 'Flash sale in the shop', 'Read the newsletter'],
    ['offers', '20% off this weekend'],
    ['offers', 'Your promo code'],
    ['other', 'Notes from a friend'],
    ['other', 'An issue came up', '', 'person@notgithub.com']
  ]) assert.equal(classify('updates', subject, snippet, sender).subfilter, expected, subject);
});

test('TEST personal, support and commercial requests work across primary categories', () => {
  for (const [subject, snippet] of [
    ['Cover proofs', 'Could you take one last look before Thursday?'],
    ['Quick question', 'Can you please send the latest invoice?'],
    ['Please confirm your availability'],
    ['I need help with my account'],
    ['I cannot log in to my account'],
    ['I can’t get into my account.'],
    ['I still have not received my refund.'],
    ['We were charged twice'],
    ['Can you remove me from your newsletter?'],
    ['Can you help me unsubscribe?'],
    ['Please remove my email address from your list.'],
    ['I would like to unsubscribe'],
    ['Please unsubscribe me from your emails'],
    ['Would you be interested in a paid partnership?'],
    ['Should we meet by the station?'],
    ['Are you free for coffee on Friday?'],
    ['Can I change the shipping address before the book goes out?'],
    ['Quick question', 'Would you be open to a print partnership?'],
    ['Could you review this?'],
    ['Would you mind reviewing the proof?'],
    ['Any update on the TEST contract?'],
    ['Let me know which version you prefer.']
  ]) {
    for (const category of ['support', 'warm', 'personal', 'sponsor', 'other', 'travel']) {
      assert.deepEqual(classify(category, subject, snippet), {subfilter:'', needsReply:true}, subject);
    }
  }
});

test('TEST promotional questions, automated mail, quotations and ambiguous previews stay out of requests', () => {
  for (const [subject, snippet, sender] of [
    ['Can you believe this?'],
    ['Ready for a better morning?'],
    ['Would you be interested in our new plan?'],
    ['Please review your purchase'],
    ['Please confirm your subscription'],
    ['Please check out our new collection'],
    ['To unsubscribe, please click here'],
    ['Flash sale', 'To request a refund, click here. Unsubscribe.'],
    ['I cannot wait for the new course'],
    ['I was charged twice', 'No response needed.'],
    ['Can you remove me from your newsletter?', '', 'notifications@example.test'],
    ['I was charged twice', '', 'billing@example.test'],
    ['Can you review this deal?', 'Click below to unsubscribe.'],
    ['All set', 'Thanks. On Tuesday, TEST wrote: I cannot access my course.'],
    ['Could you please share your feedback?', 'Take our survey.'],
    ['Can you review this deal?', 'Unsubscribe'],
    ['Please confirm', '', 'no-reply@example.test'],
    ['Please review a pull request', '', 'notifications@github.com'],
    ['Please confirm', 'No response is required.'],
    ['All set', 'Thanks. On Tuesday, TEST wrote: Could you review the plan?'],
    ['For your records', '--- Original message --- Please respond by Friday.'],
    ['I can send it tomorrow.'],
    ['What a lovely day!'],
    ['Thank you for your help.'],
    ['TEST', 'x'.repeat(200000) + ' Please reply.']
  ]) assert.equal(classify('updates', subject, snippet, sender).needsReply, false, subject);
  assert.deepEqual(facets(null, ''), {subfilter:'', needsReply:false});
});

test('TEST enabling Filter only retains human requests and service notices in Inbox', () => {
  for (const [category, subject, expected] of [
    ['finance', 'Receipt for your order', false],
    ['finance', 'Could you review the invoice?', true],
    ['updates', 'A monthly newsletter', false],
    ['updates', 'Your verification code', true],
    ['personal', 'Are you available this weekend?', true],
  ]) {
    const row = {...base, category, subject, ...classify(category, subject)};
    const prefs = {revision:1, filterOnly:[category]};
    assert.equal(inboxPolicy.keepInInbox(row, prefs, 1800000000), expected, subject);
    assert.equal(inboxPolicy.keepInInbox({...row, done:true, rev:1}, prefs, 1800000000), false, subject);
  }
});

test('TEST dated payments and changed flights stay in Inbox without relabeling or requesting a reply', () => {
  const id = 'a'.repeat(32), now = 1800000000;
  const prefs = {revision:1, filterOnly:['finance.statements', 'travel', 'personal']};
  for (const [subject, snippet, place] of [
    ['Your statement is ready', 'Your minimum payment of $45 is due January 12, 2027.'],
    ['Your monthly statement', 'Please pay $128.56 by January 15, 2027.'],
    ['Your card statement', 'Please pay £1,240.90 before 12 Feb 2027.'],
    ['Your bank statement', 'Payment of €0,75 is due 2027-01-18.'],
    ['Your statement. Please pay USD 90 by Friday', 'Download the statement.'],
    ['Your flight to London has changed', 'Your flight now departs at 7:15 AM on January 15, 2027.', 'London'],
    ['Your flight AB123 has changed', 'Your flight to Lisbon now departs January 16, 2027.', 'Lisbon'],
    ['Your itinerary', 'Your flight AB 123 to São Paulo has been changed. See the new itinerary.', 'São Paulo'],
    ['Your flight from Boston to New York was changed', 'Review the new itinerary.', 'New York']
  ]) {
    for (const priority of [false, true]) {
      const input = Object.freeze({...base, id, subject, snippet, priority});
      const [automatic] = project([input], [], []);
      assert.equal(automatic.category, place ? 'travel' : 'finance', subject);
      if (place) assert.equal(automatic.trip.place, place, subject);
      else assert.equal(automatic.subfilter, 'statements', subject);
      const [filed] = project([input], [], [{id, manual:'personal', rev:1}], [{id, state:'cleared', rev:1}]);
      assert.equal(filed.category, 'personal');
      for (const result of [automatic, filed]) {
        assert.equal(result.protected, true, snippet);
        assert.equal(result.needsReply, false, snippet);
        assert.equal(inboxPolicy.keepInInbox(result, prefs, now), true, snippet);
        assert.equal(inboxPolicy.keepInInbox({...result, done:true}, prefs, now), false, snippet);
      }
    }
  }
});

test('TEST ordinary statements and travel remain eligible for Filter only', () => {
  const prefs = {revision:1, filterOnly:['finance.statements', 'travel']};
  for (const [subject, snippet] of [
    ['Your statement is ready', 'Your minimum payment of $0.00 is due January 12, 2027.'],
    ['Your monthly statement', 'Your payment of $45 was received on January 12, 2027.'],
    ['Your bank statement', 'Please pay $25 by card at the counter.'],
    ['Your bank statement', 'On Wednesday, TEST wrote: Please pay $45 by Friday.'],
    ['Your flight AB123 to London', 'Your flight AB123 has not changed.'],
    ['Your flight to London', 'The weather has changed.'],
    ['Your flight to Lisbon', 'Your flight to Lisbon has changed my life.'],
    ['Your flight to Boston', 'How to change your flight AB123.']
  ]) {
    const [result] = project([{...base, subject, snippet}], [], []);
    assert.equal(result.protected, false, snippet);
    assert.equal(inboxPolicy.keepInInbox(result, prefs, 1800000000), false, snippet);
  }
});

test('TEST critical events survive Filter only with automatic flags off and after a category edit', () => {
  const id = 'b'.repeat(32), prefs = {revision:2, filterOnly:['travel','finance','updates','personal']};
  for (const [subject,snippet] of [
    ['Your flight to Lisbon', 'Your flight has been diverted.'],
    ['Your monthly statement', "We couldn’t process your payment."],
    ['Your monthly statement', 'We were unable to collect your latest payment.'],
    ['Your account is temporarily locked', 'Your monthly statement is available.'],
    ['Your statement is ready', 'We have temporarily suspended your account.'],
    ['Your statement is ready', 'Your debit card has been rejected.'],
    ['Your monthly statement', 'Please submit the form by tomorrow.'],
  ]) {
    for (const saved of [[],[{id,manual:'personal',rev:1}]]) {
      const [row] = project([{...base,id,subject,snippet}],[],saved);
      assert.equal(row.protected,true,subject+' '+snippet);
      assert.equal(inboxPolicy.keepInInbox(row,prefs,1800000000),true,subject);
      assert.equal(inboxPolicy.cleanup({...row,old:true,routine:true},prefs,1800000000),false,subject);
    }
  }
});

test('TEST TestFlight actions outrank a partnership hint without capturing real sponsorship requests', () => {
  for (const snippet of ['Open TestFlight to install the new build.', 'Install with TestFlight.']) {
    const [row] = project([{...base,reason:'P',subject:'TEST is now available to test',snippet}],[],[]);
    assert.deepEqual([row.category,row.subfilter],['updates','developer']);
  }
  const [pitch] = project([{...base,subject:'Paid partnership opportunity',snippet:'We build apps with TestFlight.'}],[],[]);
  assert.equal(pitch.category,'sponsor');
  const [other] = project([{...base,subject:'Paid partnership opportunity',
    snippet:'Our new app is available to install with TestFlight.'}],[],[]);
  assert.equal(other.category,'sponsor');
  const [terms] = project([{...base,subject:'Changes to your account',snippet:'Open TestFlight to update.'}],[],[]);
  assert.equal(terms.subfilter,'service');
  assert.equal(terms.protected,true);
});

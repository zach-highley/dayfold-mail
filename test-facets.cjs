'use strict';
// TEST. Every address and preview is synthetic.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {facets} = require('./facets.cjs');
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

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { confirmSeqFloor } = require('../backup');

// Только для синтетических сценариев, в которых нет письменных обращений.
module.exports = function confirmEmptyWithdrawalReview(dir, seq, journal = path.join(dir, 'account-deletions.jsonl')) {
  const { withdrawalReviewId } = JSON.parse(fs.readFileSync(path.join(dir, 'registration-paused.flag')));
  assert.ok(withdrawalReviewId);
  const review = path.join(path.dirname(dir), 'synthetic-review-' + path.basename(dir) + '.json');
  const register = review + '.register';
  fs.writeFileSync(register, JSON.stringify({
    restoreId: withdrawalReviewId, checkedAt: Date.now(), entries: [],
  }), { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(review, JSON.stringify({
    restoreId: withdrawalReviewId, reviewedAt: Date.now(), linksChecked: true, entries: [],
  }), { mode: 0o600, flag: 'wx' });
  try {
    assert.equal(confirmSeqFloor(dir, seq, {
      withdrawalReview: review, withdrawalRegister: register, withdrawalCount: 0, outDeletionJournalFile: journal,
    }).flagRemoved, true);
  } finally {
    fs.unlinkSync(review);
    fs.unlinkSync(register);
  }
};

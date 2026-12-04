import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoTerm, groupLeadsByStage, leadActions, LEAD_STAGE_ORDER } from './leads.js';

test('stages come in funnel order, every one present even when empty', () => {
  const groups = groupLeadsByStage([
    { _id: '1', stage: 'contacted' },
    { _id: '2', stage: 'new' },
    { _id: '3', stage: 'contacted' },
  ]);
  assert.deepEqual(
    groups.map((g) => g.stage),
    LEAD_STAGE_ORDER
  );
  assert.deepEqual(
    groups.map((g) => g.leads.length),
    [1, 2, 0, 0, 0, 0]
  );
});

test('no leads still gives the six empty stages', () => {
  assert.equal(groupLeadsByStage([]).length, 6);
  assert.equal(groupLeadsByStage(undefined).length, 6);
});

test('the actions offered follow the stage rules', () => {
  assert.deepEqual(leadActions('new'), ['contacted', 'demo', 'admit', 'lost']);
  assert.deepEqual(leadActions('contacted'), ['demo', 'admit', 'lost']);
  assert.deepEqual(leadActions('demo_scheduled'), ['demoDone', 'demo', 'admit', 'lost']);
  assert.deepEqual(leadActions('demo_done'), ['admit', 'lost']);
  assert.deepEqual(leadActions('admitted'), []);
  assert.deepEqual(leadActions('lost'), ['reopen']);
});

test('a coaching center says Demo, a tuition center says Trial', () => {
  assert.equal(demoTerm('coaching'), 'demo');
  assert.equal(demoTerm('tuition'), 'trial');
  assert.equal(demoTerm(null), 'demo');
});

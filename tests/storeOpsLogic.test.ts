// Characterization tests for Loop's store-ops outcome engine.
// These record CURRENT behavior of the extracted pure module so future
// refactors cannot silently change outcomes. They double as executable
// versions of the domain invariants from docs/IMPLEMENTATION-LOG.md.

import { describe, test, expect } from 'bun:test';
import {
  evaluateChecklistRun,
  runChecklistLabel,
  runShortLabel,
  isItemResponseUnfavorable,
  getOperationalDateInTimezone,
  recentRunsCutoff,
  RECENT_RUN_DAYS,
  nextRunId,
  withOpenRun,
  rowsForStores,
  entriesForStores,
  issueSyncPatch,
  freshIssueSyncPatch,
  RESOLVED_ISSUE_PROTECTED_FIELDS,
  type ChecklistItem,
} from '../src/lib/storeOpsLogic';

const item = (over: Partial<ChecklistItem> = {}): ChecklistItem => ({
  id: 'i1',
  title: 'Count the drawer',
  response_type: 'yes_no',
  required: true,
  blocking: false,
  allow_na: true,
  ...over,
});

const section = (items: ChecklistItem[]) => ({ title: 'Register', items });

const run = (over = {}) => ({
  id: 'run-1',
  type: 'closing',
  store_id: 'store-a',
  template_snapshot: { sections: [section([item()])] },
  responses: {},
  ...over,
});

const yes = (over = {}) => ({ answered: true, value: 'yes', ...over });
const no = (over = {}) => ({ answered: true, value: 'no', ...over });

describe('isItemResponseUnfavorable', () => {
  test('unanswered is never unfavorable', () => {
    expect(isItemResponseUnfavorable(item(), {})).toBe(false);
    expect(isItemResponseUnfavorable(item(), null)).toBe(false);
  });

  test('na is never unfavorable', () => {
    expect(isItemResponseUnfavorable(item(), { answered: true, value: 'na' })).toBe(false);
  });

  test('yes_no: "no" is unfavorable, "yes" is not', () => {
    expect(isItemResponseUnfavorable(item(), no())).toBe(true);
    expect(isItemResponseUnfavorable(item(), yes())).toBe(false);
  });

  test('number: respects min_acceptable and max_acceptable bounds', () => {
    const num = item({ response_type: 'number', min_acceptable: 100, max_acceptable: 500 });
    expect(isItemResponseUnfavorable(num, { answered: true, value: 50 })).toBe(true);
    expect(isItemResponseUnfavorable(num, { answered: true, value: 600 })).toBe(true);
    expect(isItemResponseUnfavorable(num, { answered: true, value: 250 })).toBe(false);
    expect(isItemResponseUnfavorable(num, { answered: true, value: 'abc' })).toBe(false);
  });

  test('unknown response types are never unfavorable', () => {
    expect(isItemResponseUnfavorable(item({ response_type: 'text' }), { answered: true, value: 'fine' })).toBe(false);
  });
});

describe('invariant 1+2: template vs run (snapshot isolation)', () => {
  test('evaluation reads only the run snapshot, not a live template', () => {
    // The run's template_snapshot is the evaluated truth; a template edit
    // after run start cannot change this evaluation.
    const r = run({ template_snapshot: { sections: [section([item({ title: 'Snapshot version' })])] } });
    const result = evaluateChecklistRun(r, []);
    expect(result.totalItems).toBe(1);
    expect(result.missingRequired).toHaveLength(1);
  });
});

describe('invariant 4+6: distinct concepts (required / answered / waived / blocking)', () => {
  test('waived required item counts as answered and does not block submission', () => {
    const r = run({ responses: { i1: { answered: false, waived: true, waiver_reason: 'Printer broken', waiver_by: 'mgr-1' } } });
    const result = evaluateChecklistRun(r, []);
    expect(result.answeredItems).toBe(1);
    expect(result.canSubmit).toBe(true);
    expect(result.waivedItems).toHaveLength(1);
  });

  // L10b: a waiver excuses a missing answer, never a bad one.
  const waiver = { waived: true, waiver_reason: 'Printer broken', waiver_actor: 'mgr-1' };

  test('L10b: a waived item answered favorably no longer counts as waived', () => {
    for (const [type, code, label] of [
      ['opening', 'ready_to_open', 'Ready to open'],
      ['closing', 'closing_complete', 'Checklist complete'],
    ]) {
      const result = evaluateChecklistRun(run({ type, responses: { i1: yes(waiver) } }), []);
      expect(result.waivedItems).toHaveLength(0);
      expect(result.answeredItems).toBe(1);
      expect(result.outcomeCode).toBe(code);
      expect(result.outcomeLabel).toBe(label);
    }
  });

  test('L10b: "no" on a waived blocking opening item is still Not ready', () => {
    const result = evaluateChecklistRun(run({
      type: 'opening',
      template_snapshot: { sections: [section([item({ blocking: true })])] },
      responses: { i1: no(waiver) },
    }), []);
    expect(result.outcomeLabel).toBe('Not ready');
    expect(result.unresolvedBlocking).toHaveLength(1);
  });

  test('L10b: clearing the answer returns the item to waived and still submittable', () => {
    const cleared = { ...yes(waiver), answered: false, value: undefined };
    const result = evaluateChecklistRun(run({ type: 'opening', responses: { i1: cleared } }), []);
    expect(result.waivedItems).toHaveLength(1);
    expect(result.canSubmit).toBe(true);
    expect(result.outcomeLabel).toBe('Ready with issues');
  });

  test('missing required unanswered item prevents submission', () => {
    const result = evaluateChecklistRun(run(), []);
    expect(result.canSubmit).toBe(false);
    expect(result.missingRequired).toHaveLength(1);
  });
});

describe('invariant 7: blocking unresolved prevents positive opening outcome', () => {
  test('blocking "no" answer makes opening not_ready even when everything else is clean', () => {
    const opening = run({
      type: 'opening',
      template_snapshot: { sections: [section([item({ blocking: true })])] },
      responses: { i1: no() },
    });
    const result = evaluateChecklistRun(opening, []);
    expect(result.outcomeCode).toBe('not_ready');
    expect(result.outcomeTone).toBe('danger');
    expect(result.unresolvedBlocking).toHaveLength(1);
  });

  test('non-blocking "no" answer yields ready_with_issues, not ready_to_open', () => {
    const opening = run({
      type: 'opening',
      responses: { i1: no() },
    });
    const result = evaluateChecklistRun(opening, []);
    expect(result.outcomeCode).toBe('ready_with_issues');
    expect(result.outcomeTone).toBe('warning');
  });

  test('clean opening is ready_to_open', () => {
    const opening = run({ type: 'opening', responses: { i1: yes() } });
    expect(evaluateChecklistRun(opening, []).outcomeCode).toBe('ready_to_open');
  });
});

describe('invariant 9: resolving an issue changes current state, not historical outcome', () => {
  const closingWithIssue = run({
    responses: { i1: { ...no(), issue_title: 'Receipt printer failing', workaround: 'Use register 2' } },
  });

  const storeIssue = {
    id: 'iss-1',
    store_id: 'store-a',
    title: 'Receipt printer failing',
    status: 'unresolved',
    blocking: false,
    source_run_id: 'run-1',
    source_item_id: 'i1',
  };

  test('unresolved issue before submission uses pre-submit copy; submitted run uses past-tense copy', () => {
    const preSubmit = evaluateChecklistRun(closingWithIssue, [storeIssue]);
    expect(preSubmit.outcomeCode).toBe('submitted_with_issues');
    expect(preSubmit.outcomeLabel).toBe('Ready with issues');
    expect(preSubmit.outcomeReason).toBe('Ready to submit with 1 unresolved issue for handoff.');
    expect(preSubmit.outcomeReason.toLowerCase()).not.toContain('submitted');
    expect(preSubmit.nonBlockingIssues).toHaveLength(1);

    const multipleIssues = evaluateChecklistRun(
      run({
        template_snapshot: {
          sections: [section([item({ id: 'i1' }), item({ id: 'i2', title: 'Lock back door' })])],
        },
        responses: { i1: no(), i2: no() },
      }),
      []
    );
    expect(multipleIssues.outcomeReason).toBe('Ready to submit with 2 unresolved issues for handoff.');

    const postSubmit = evaluateChecklistRun(
      { ...closingWithIssue, status: 'submitted' },
      [storeIssue]
    );
    expect(postSubmit.outcomeCode).toBe('submitted_with_issues');
    expect(postSubmit.outcomeLabel).toBe('Submitted with issues');
    expect(postSubmit.outcomeReason).toBe(
      'Closing checklist submitted with 1 unresolved issue for handoff.'
    );
  });

  test('same run re-evaluated AFTER resolution reflects current state (history kept by submission snapshot)', () => {
    const resolvedIssue = { ...storeIssue, status: 'resolved' };
    const result = evaluateChecklistRun(closingWithIssue, [resolvedIssue]);
    // The engine evaluates LIVE issue state. Historical stability comes from a
    // separate mechanism: submission persists an immutable `outcome` snapshot
    // (status_at_submission per issue) and the UI shows the stored outcome for
    // submitted runs. Live re-evaluation after resolution reflects CURRENT state:
    expect(result.outcomeCode).toBe('closing_complete');
    expect(result.nonBlockingIssues).toHaveLength(0);
    // ...and the same run BEFORE resolution shows the issue live:
    expect(evaluateChecklistRun(closingWithIssue, [storeIssue]).outcomeCode).toBe(
      'submitted_with_issues'
    );
  });

  test('linked resolved issue no longer blocks a NEW opening', () => {
    const opening = run({
      type: 'opening',
      responses: { i1: { answered: true, value: 'yes', linked_issue_id: 'iss-1' } },
    });
    expect(evaluateChecklistRun(opening, [{ ...storeIssue, status: 'resolved' }]).outcomeCode).toBe('ready_to_open');
    expect(evaluateChecklistRun(opening, [storeIssue]).outcomeCode).toBe('ready_with_issues');
  });
});

describe('opening carries unresolved blocking store issues even when unlinked', () => {
  test('blocking carried-over issue blocks opening with no row response at all', () => {
    const opening = run({ type: 'opening', responses: { i1: yes() } });
    const carriedIssue = {
      id: 'iss-2',
      store_id: 'store-a',
      title: 'Register 1 drawer variance',
      description: 'Drawer was $20 short at close.',
      status: 'unresolved',
      blocking: true,
      source_run_id: 'run-closing-1',
      source_item_id: 'i1',
    };
    const result = evaluateChecklistRun(opening, [carriedIssue]);
    expect(result.outcomeCode).toBe('not_ready');
    expect(result.unresolvedBlocking).toHaveLength(1);
  });

  test('carried-over issues from other stores or resolved issues do not block', () => {
    const opening = run({ type: 'opening', responses: { i1: yes() } });
    const otherStoreIssue = { id: 'iss-3', store_id: 'store-b', status: 'unresolved', blocking: true, source_run_id: 'x', source_item_id: 'x' };
    expect(evaluateChecklistRun(opening, [otherStoreIssue]).outcomeCode).toBe('ready_to_open');
  });
});

describe('invariant 12: closing outcomes never claim safe/secure/compliant', () => {
  test('closing outcome reasons avoid premises-safety language', () => {
    const clean = evaluateChecklistRun(run({ responses: { i1: yes() } }), []);
    expect(clean.outcomeCode).toBe('closing_complete');
    for (const banned of ['safe', 'secure', 'compliant']) {
      expect(clean.outcomeReason.toLowerCase()).not.toContain(banned);
    }
    const withIssue = evaluateChecklistRun(run({ responses: { i1: no() } }), []);
    expect(withIssue.outcomeCode).toBe('submitted_with_issues');
    expect(withIssue.outcomeReason.toLowerCase()).not.toContain('safe');
  });
});

describe('store operational date (timezone-aware)', () => {
  test('late-UTC evening is the previous operational day in America/New_York', () => {
    // 2026-11-16 02:30 UTC == 2026-11-15 21:30 EST
    const dt = new Date('2026-11-16T02:30:00Z');
    expect(getOperationalDateInTimezone('America/New_York', dt)).toBe('2026-11-15');
  });

  test('same instant is the next day in Asia/Tokyo', () => {
    const dt = new Date('2026-11-16T02:30:00Z');
    expect(getOperationalDateInTimezone('Asia/Tokyo', dt)).toBe('2026-11-16');
  });

  test('invalid timezone falls back without throwing', () => {
    expect(getOperationalDateInTimezone('Not/AZone')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('custom checklists (Batch B2)', () => {
  const it = test;
  const customRun = (responses = {}, status = 'in_progress') => ({
    type: 'custom',
    status,
    template_snapshot: {
      title: 'Mid-day check',
      sections: [{ title: 'Floor', items: [
        { id: 'c1', title: 'Restrooms stocked?', response_type: 'yes_no', required: true, blocking: false },
      ] }],
    },
    responses,
  });

  it('uses neutral checklist wording instead of closing wording', () => {
    const incomplete = evaluateChecklistRun(customRun(), []);
    expect(incomplete.outcomeReason).toBe('1 required checklist item remains unanswered.');
    const done = evaluateChecklistRun(customRun({ c1: { answered: true, value: 'yes' } }), []);
    expect(done.outcomeReason).toBe('All required checklist checks have been recorded.');
    expect(done.canSubmit).toBe(true);
  });

  it('labels runs by template title; opening/closing labels unchanged', () => {
    expect(runChecklistLabel(customRun())).toBe('Mid-day check');
    expect(runShortLabel(customRun())).toBe('Mid-day check');
    expect(runChecklistLabel({ type: 'closing' })).toBe('Store Closing');
    expect(runShortLabel({ type: 'opening' })).toBe('Opening');
    expect(runChecklistLabel({ type: 'custom' })).toBe('Checklist');
  });

  it('closing copy is byte-identical to before', () => {
    const closing = { ...customRun(), type: 'closing' };
    expect(evaluateChecklistRun(closing, []).outcomeReason).toBe('1 required closing item remains unanswered.');
  });
});

describe('issueSyncPatch (L3: resolved issue record is locked)', () => {
  const patch = {
    title: 'Bags (Count: 2)', description: 'Bags', owner_name: 'Sam', assignee_name: 'Sam',
    linked_run_ids: ['r1'], workaround: 'use backups', blocking: true,
  };
  test('an active issue receives the full sync patch', () => {
    expect(issueSyncPatch('open', patch)).toEqual(patch);
    expect(issueSyncPatch('in_progress', patch)).toEqual(patch);
  });
  test('a resolved issue never receives protected fields from a run response', () => {
    const out = issueSyncPatch('resolved', patch);
    for (const key of RESOLVED_ISSUE_PROTECTED_FIELDS) expect(out).not.toHaveProperty(key);
    expect(out).toEqual({ linked_run_ids: ['r1'], workaround: 'use backups', blocking: true });
  });
});

describe('freshIssueSyncPatch (L3: stale cache must not drop the answer)', () => {
  const patch = { title: 'Bags (Count: 2)', owner_name: 'Sam', linked_run_ids: ['r1'], blocking: true };
  test('server status wins over a stale cached status', async () => {
    const out = await freshIssueSyncPatch('open', async () => 'resolved', patch);
    expect(out).toEqual({ linked_run_ids: ['r1'], blocking: true });
  });
  test('falls back to the cached status when the server read fails', async () => {
    const out = await freshIssueSyncPatch('resolved', async () => { throw new Error('offline'); }, patch);
    expect(out).toEqual({ linked_run_ids: ['r1'], blocking: true });
    expect(await freshIssueSyncPatch('open', async () => undefined, patch)).toEqual(patch);
  });
});

describe('recentRunsCutoff (L9: load only recent runs)', () => {
  test('default window is 14 days plus one day of timezone slack', () => {
    expect(RECENT_RUN_DAYS).toBe(14);
    expect(recentRunsCutoff('2026-12-21')).toBe('2026-12-06');
  });
  test('crosses month and year boundaries', () => {
    expect(recentRunsCutoff('2026-03-01')).toBe('2026-02-14');
    expect(recentRunsCutoff('2027-01-05')).toBe('2026-12-21');
    expect(recentRunsCutoff('2028-03-01', 1)).toBe('2028-02-28');
  });
  test('cutoff compares correctly as a YYYY-MM-DD string', () => {
    const cutoff = recentRunsCutoff('2026-12-21');
    expect('2026-12-06' >= cutoff).toBe(true);
    expect('2026-12-05' >= cutoff).toBe(false);
  });
});

describe('withOpenRun (L42: the run on screen stays loaded)', () => {
  const synced = [{ id: 'a', status: 'submitted' }];
  const open = { id: 'old', status: 'submitted' };
  test('adds the open run when the synced runs no longer include it', () => {
    expect(withOpenRun(synced, open, 'old')).toEqual([...synced, open]);
  });
  test('the synced copy wins, with no duplicate', () => {
    expect(withOpenRun(synced, { id: 'a', status: 'in_progress' }, 'a')).toBe(synced);
  });
  test('a run that is no longer on screen is not kept', () => {
    expect(withOpenRun(synced, open, 'a')).toBe(synced);
    expect(withOpenRun(synced, open, null)).toBe(synced);
    expect(withOpenRun(synced, null, 'old')).toBe(synced);
  });
});

describe('losing access to a store (L10a)', () => {
  const kept = new Set(['b']);
  test('drops rows of the lost store and keeps the other store', () => {
    const rows = [{ id: '1', store_id: 'a' }, { id: '2', store_id: 'b' }];
    expect(rowsForStores(rows, kept, (r) => r.store_id)).toEqual([rows[1]]);
    expect(rowsForStores(rows, new Set(), (r) => r.store_id)).toEqual([]);
  });
  test('drops state keyed by the lost store', () => {
    expect(entriesForStores({ a: [1], b: [2] }, kept)).toEqual({ b: [2] });
    expect(entriesForStores({ a: [1] }, new Set())).toEqual({});
  });
});

describe('nextRunId (L8)', () => {
  const closing = { store_id: 's1', operational_date: '2026-12-12', type: 'closing', template_id: 'closing' };
  const base = 's1_2026-12-12_closing';
  test('is the same for everyone starting the same checklist', () => {
    expect(nextRunId(closing)).toBe(base);
    expect(nextRunId({ ...closing, template_id: 'tpl-store-closing-v1' })).toBe(base);
  });
  test('separates stores, dates, types and custom checklists', () => {
    const ids = [
      closing,
      { ...closing, store_id: 's2' },
      { ...closing, operational_date: '2026-12-13' },
      { ...closing, type: 'opening' },
      { ...closing, type: 'custom', template_id: 'custom-a' },
      { ...closing, type: 'custom', template_id: 'custom-b' },
    ].map((r) => nextRunId(r));
    expect(new Set(ids).size).toBe(6);
  });
  test('numbers extra shifts past the runs the user saw, and ignores older random IDs', () => {
    expect(nextRunId(closing, [base])).toBe(`${base}_2`);
    expect(nextRunId(closing, [base, `${base}_2`])).toBe(`${base}_3`);
    expect(nextRunId(closing, ['Xk29random'])).toBe(base);
  });
  test('stops after nine runs', () => {
    const all = [base, ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${base}_${n}`)];
    expect(nextRunId(closing, all)).toBeNull();
  });
});

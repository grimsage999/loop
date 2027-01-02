// Loop — pure store-operations logic.
// Extracted verbatim from src/App.tsx (characterization-first: behavior is pinned
// by tests/storeOpsLogic.test.ts before any tuning). No Firebase imports here.

export interface ChecklistItem {
  id: string;
  title: string;
  response_type?: 'yes_no' | 'number' | 'text' | string;
  required?: boolean;
  blocking?: boolean;
  min_acceptable?: number;
  max_acceptable?: number;
  [key: string]: unknown;
}

export interface ChecklistSection {
  title: string;
  items?: ChecklistItem[];
}

export interface RunResponse {
  answered?: boolean;
  value?: string | number;
  waived?: boolean;
  issue_note?: string;
  issue_title?: string;
  report_problem_open?: boolean;
  linked_issue_id?: string | null;
  blocks_opening?: boolean;
  [key: string]: unknown;
}

export interface StoreIssue {
  id: string;
  store_id?: string;
  status?: 'open' | 'acknowledged' | 'resolved' | 'reopened' | string;
  blocking?: boolean;
  title?: string;
  description?: string;
  workaround?: string;
  source_run_id?: string;
  source_item_id?: string;
  [key: string]: unknown;
}

export interface ChecklistRun {
  id?: string;
  type?: 'opening' | 'closing' | 'custom' | string;
  status?: 'active' | 'in_progress' | 'submitted' | string;
  store_id?: string;
  template_snapshot?: { sections?: ChecklistSection[] };
  responses?: Record<string, RunResponse>;
  [key: string]: unknown;
}

export interface OutcomeEntry {
  item: ChecklistItem;
  resp?: RunResponse;
  effectiveIssue?: StoreIssue | null;
  sectionTitle: string;
}

export interface RunEvaluation {
  totalItems: number;
  answeredItems: number;
  missingRequired: OutcomeEntry[];
  unresolvedBlocking: OutcomeEntry[];
  nonBlockingIssues: OutcomeEntry[];
  waivedItems: { item: ChecklistItem; resp: RunResponse; sectionTitle: string }[];
  canSubmit: boolean;
  outcomeCode: string;
  outcomeLabel: string;
  outcomeTone: 'positive' | 'warning' | 'danger' | 'neutral';
  outcomeReason: string;
}

// ---------------------------------------------------------------------------
// Operational date (store timezone aware)
// ---------------------------------------------------------------------------

export function getTodayLocalYYYYMMDD(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getOperationalDateInTimezone(
  timezone: string = 'America/New_York',
  dateObj: Date = new Date()
): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(dateObj);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fall through to local-date fallback for unknown timezones.
  }
  return getTodayLocalYYYYMMDD();
}

export const RECENT_RUN_DAYS = 14;

/**
 * Oldest operational_date (YYYY-MM-DD) the app loads runs for. One extra day
 * of slack covers stores whose timezone is behind the device's.
 */
export function recentRunsCutoff(today: string, days: number = RECENT_RUN_DAYS): string {
  const [y, m, d] = today.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - (days + 1));
  return dt.toISOString().slice(0, 10);
}

/**
 * Runs the app shows: the synced recent/open runs, plus the run on screen if it
 * has dropped out of them (e.g. a run older than the cutoff was just submitted).
 */
export function withOpenRun<T extends { id: string }>(
  syncedRuns: T[],
  openRun: T | null,
  activeRunId: string | null
): T[] {
  if (!openRun || openRun.id !== activeRunId) return syncedRuns;
  if (syncedRuns.some((r) => r.id === openRun.id)) return syncedRuns;
  return [...syncedRuns, openRun];
}

/** Keeps only rows belonging to stores the user is still a member of (L10a). */
export function rowsForStores<T>(rows: T[], storeIds: Set<string>, storeIdOf: (row: T) => string): T[] {
  return rows.filter((row) => storeIds.has(storeIdOf(row)));
}

/** Same as rowsForStores, for state keyed by store id. */
export function entriesForStores<T>(byStore: Record<string, T>, storeIds: Set<string>): Record<string, T> {
  return Object.fromEntries(Object.entries(byStore).filter(([id]) => storeIds.has(id)));
}

export function formatOperationalDateDisplay(yyyyMmDd?: string | null): string {
  if (!yyyyMmDd) return '';
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

// ---------------------------------------------------------------------------
// Response evaluation
// ---------------------------------------------------------------------------

/** Whether a single item's response is unfavorable (a "no" or out-of-range number). */
export function isItemResponseUnfavorable(
  item: Pick<ChecklistItem, 'response_type' | 'min_acceptable' | 'max_acceptable'>,
  resp?: RunResponse | null
): boolean {
  if (!resp || !resp.answered) return false;
  if (resp.value === 'na') return false;
  if (item.response_type === 'yes_no') {
    return resp.value === 'no';
  }
  if (item.response_type === 'number') {
    const num = Number(resp.value);
    if (Number.isNaN(num)) return false;
    if (typeof item.min_acceptable === 'number' && num < item.min_acceptable) return true;
    if (typeof item.max_acceptable === 'number' && num > item.max_acceptable) return true;
  }
  return false;
}

/**
 * Evaluates a checklist run's completion counts, blockers, waivers, and explicit outcome.
 *
 * Invariants encoded here (tested in tests/storeOpsLogic.test.ts):
 * - A template and a run are distinct: evaluation reads only the run's template_snapshot.
 * - Required, blocking, answered, waived, and acceptable are independent concepts.
 * - A blocking unresolved condition prevents a positive opening outcome.
 * - A resolved linked issue no longer blocks, but the historical run outcome is never rewritten
 *   by the issue's current state alone — the run must be re-evaluated/reopened to change.
 * - Closing outcomes never claim "safe / secure / compliant".
 */
export function evaluateChecklistRun(
  run: ChecklistRun | null | undefined,
  storeIssues: StoreIssue[] = []
): RunEvaluation {
  const sections = run?.template_snapshot?.sections || [];
  const responses = run?.responses || {};
  const isOpening = run?.type === 'opening';

  let totalItems = 0;
  let answeredItems = 0;
  const missingRequired: OutcomeEntry[] = [];
  const unresolvedBlocking: OutcomeEntry[] = [];
  const nonBlockingIssues: OutcomeEntry[] = [];
  const waivedItems: RunEvaluation['waivedItems'] = [];

  const issueMap: Record<string, StoreIssue> = {};
  (storeIssues || []).forEach((iss) => {
    issueMap[iss.id] = iss;
  });

  sections.forEach((sec) => {
    (sec.items || []).forEach((item) => {
      totalItems += 1;
      const resp = responses[item.id] || {};
      const isAnswered = Boolean(resp.answered);
      const isWaived = Boolean(resp.waived);

      if (isAnswered || isWaived) {
        answeredItems += 1;
      }

      // A waiver excuses a missing answer; once answered it is only history.
      if (isWaived && !isAnswered) {
        waivedItems.push({ item, resp, sectionTitle: sec.title });
      }

      if (item.required && !isAnswered && !isWaived) {
        missingRequired.push({ item, sectionTitle: sec.title });
      }

      const unfavorable = isItemResponseUnfavorable(item, resp);
      const hasManualIssue = Boolean(
        (resp.issue_note && resp.issue_note.trim().length > 0) ||
          (resp.issue_title && resp.issue_title.trim().length > 0) ||
          resp.report_problem_open ||
          resp.linked_issue_id
      );

      // If this item links to a persistent store issue that is already resolved, do not treat it
      // as an active blocker.
      const linkedIssue = resp.linked_issue_id ? issueMap[resp.linked_issue_id] : null;
      const sourceIssue = (storeIssues || []).find(
        (iss) => iss.source_run_id === run?.id && iss.source_item_id === item.id
      );
      const effectiveIssue = linkedIssue || sourceIssue;
      const isIssueResolved = effectiveIssue && effectiveIssue.status === 'resolved';

      if ((unfavorable || hasManualIssue) && !isIssueResolved) {
        const blocksOpening =
          Boolean(item.blocking) ||
          Boolean(resp.blocks_opening) ||
          Boolean(effectiveIssue?.blocking);

        if (blocksOpening) {
          unresolvedBlocking.push({ item, resp, effectiveIssue, sectionTitle: sec.title });
        } else {
          nonBlockingIssues.push({ item, resp, effectiveIssue, sectionTitle: sec.title });
        }
      }
    });
  });

  // Also include any active blocking store issues carried into Opening even if not yet linked
  // to a specific row. Scoped strictly to: same store, unresolved, blocking.
  if (isOpening) {
    (storeIssues || []).forEach((iss) => {
      if (
        iss.store_id === run?.store_id &&
        iss.status !== 'resolved' &&
        iss.blocking &&
        !unresolvedBlocking.some((b) => b.effectiveIssue?.id === iss.id)
      ) {
        unresolvedBlocking.push({
          item: {
            id: iss.source_item_id || iss.id,
            title: iss.title || 'Unresolved store blocker',
            blocking: true,
          },
          resp: { issue_note: iss.description, workaround: iss.workaround },
          effectiveIssue: iss,
          sectionTitle: 'Carried-over store blocker',
        });
      }
    });
  }

  const canSubmit = missingRequired.length === 0;

  let outcomeCode = '';
  let outcomeLabel = '';
  let outcomeTone: RunEvaluation['outcomeTone'] = 'neutral';
  let outcomeReason = '';

  if (isOpening) {
    if (unresolvedBlocking.length > 0) {
      outcomeCode = 'not_ready';
      outcomeLabel = 'Not ready';
      outcomeTone = 'danger';
      outcomeReason = `${unresolvedBlocking.length} blocking issue${
        unresolvedBlocking.length === 1 ? ' requires' : 's require'
      } resolution before opening.`;
    } else if (missingRequired.length > 0) {
      outcomeCode = 'not_ready';
      outcomeLabel = 'Not ready';
      outcomeTone = 'danger';
      outcomeReason = `${missingRequired.length} required item${
        missingRequired.length === 1 ? ' is' : 's are'
      } still unanswered.`;
    } else if (nonBlockingIssues.length > 0 || waivedItems.length > 0) {
      outcomeCode = 'ready_with_issues';
      outcomeLabel = 'Ready with issues';
      outcomeTone = 'warning';
      const parts: string[] = [];
      if (nonBlockingIssues.length > 0) {
        parts.push(
          `${nonBlockingIssues.length} non-blocking issue${
            nonBlockingIssues.length === 1 ? '' : 's'
          } tracked`
        );
      }
      if (waivedItems.length > 0) {
        parts.push(
          `${waivedItems.length} authorized waiver${waivedItems.length === 1 ? '' : 's'}`
        );
      }
      outcomeReason = `All blocking checks passed, with ${parts.join(' and ')}.`;
    } else {
      outcomeCode = 'ready_to_open';
      outcomeLabel = 'Ready to open';
      outcomeTone = 'positive';
      outcomeReason = 'All required checks are answered with no unresolved blocking issues.';
    }
  } else {
    // Store Closing Outcomes (never claims "safe/secure/compliant").
    // Custom checklists (e.g. a mid-day check) share the closing outcome rules
    // with neutral wording.
    const noun = run?.type === 'custom' ? 'checklist' : 'closing';
    const Noun = run?.type === 'custom' ? 'Checklist' : 'Closing checklist';
    if (missingRequired.length > 0) {
      outcomeCode = 'incomplete';
      outcomeLabel = 'Incomplete';
      outcomeTone = 'danger';
      outcomeReason = `${missingRequired.length} required ${noun} item${
        missingRequired.length === 1 ? ' remains' : 's remain'
      } unanswered.`;
    } else if (
      unresolvedBlocking.length > 0 ||
      nonBlockingIssues.length > 0 ||
      waivedItems.length > 0
    ) {
      const isAlreadySubmitted = run?.status === 'submitted';
      outcomeCode = 'submitted_with_issues';
      outcomeLabel = isAlreadySubmitted ? 'Submitted with issues' : 'Ready with issues';
      outcomeTone = 'warning';
      const totalIssues = unresolvedBlocking.length + nonBlockingIssues.length;
      if (isAlreadySubmitted) {
        outcomeReason =
          totalIssues > 0
            ? `${Noun} submitted with ${totalIssues} unresolved issue${
                totalIssues === 1 ? '' : 's'
              } for handoff.`
            : `${Noun} submitted with ${waivedItems.length} authorized waiver${
                waivedItems.length === 1 ? '' : 's'
              }.`;
      } else {
        outcomeReason =
          totalIssues > 0
            ? `Ready to submit with ${totalIssues} unresolved issue${
                totalIssues === 1 ? '' : 's'
              } for handoff.`
            : `Ready to submit with ${waivedItems.length} authorized waiver${
                waivedItems.length === 1 ? '' : 's'
              }.`;
      }
    } else {
      outcomeCode = 'closing_complete';
      outcomeLabel = 'Checklist complete';
      outcomeTone = 'positive';
      outcomeReason = `All required ${noun} checks have been recorded.`;
    }
  }

  return {
    totalItems,
    answeredItems,
    missingRequired,
    unresolvedBlocking,
    nonBlockingIssues,
    waivedItems,
    canSubmit,
    outcomeCode,
    outcomeLabel,
    outcomeTone,
    outcomeReason,
  };
}

// Human labels for a run's checklist. Custom checklists use their template title.
export function runChecklistLabel(run: Pick<ChecklistRun, 'type' | 'template_snapshot'> | null | undefined): string {
  if (run?.type === 'opening') return 'Store Opening';
  if (run?.type === 'closing') return 'Store Closing';
  const title = (run?.template_snapshot as { title?: string } | undefined)?.title;
  return title || 'Checklist';
}

export function runShortLabel(run: Pick<ChecklistRun, 'type' | 'template_snapshot'> | null | undefined): string {
  if (run?.type === 'opening') return 'Opening';
  if (run?.type === 'closing') return 'Closing';
  return runChecklistLabel(run);
}

// Fields that make up a resolved issue's record. Firestore rules (L3) let only
// owners/managers change them once an issue is resolved, so automatic sync from
// a run response must leave them alone or the whole save batch is rejected.
export const RESOLVED_ISSUE_PROTECTED_FIELDS = [
  'title', 'description', 'resolution_note', 'resolved_note', 'resolved_by',
  'resolved_by_name', 'resolved_at', 'assignee_name', 'owner_name',
] as const;

export function issueSyncPatch<T extends Record<string, unknown>>(
  issueStatus: string | null | undefined,
  patch: T
): Partial<T> {
  if (issueStatus !== 'resolved') return patch;
  const out: Record<string, unknown> = { ...patch };
  for (const key of RESOLVED_ISSUE_PROTECTED_FIELDS) delete out[key];
  return out as Partial<T>;
}

// The client cache can lag the server: a manager may resolve the issue before
// this device's listener updates. Read the authoritative status right before
// building the patch; fall back to the cached status only if the read fails.
export async function freshIssueSyncPatch<T extends Record<string, unknown>>(
  cachedStatus: string | null | undefined,
  readServerStatus: () => Promise<string | null | undefined>,
  patch: T
): Promise<Partial<T>> {
  let status = cachedStatus;
  try {
    const serverStatus = await readServerStatus();
    if (serverStatus) status = serverStatus;
  } catch {
    // offline or permission hiccup: keep the cached status
  }
  return issueSyncPatch(status, patch);
}

export const MAX_RUNS_PER_SLOT = 9;

/**
 * Document ID for a new run (L8): store + date + checklist, so two phones
 * starting the same checklist land on the same document. `knownRunIds` are the
 * runs the user saw before confirming an extra shift; each one already taken
 * moves to the next number (_2 ... _9). Returns null when all are taken.
 * firestore.rules enforces the same format.
 */
export function nextRunId(
  run: { store_id: string; operational_date: string; type: string; template_id?: string },
  knownRunIds: string[] = []
): string | null {
  const slot = run.type === 'custom' ? run.template_id : run.type;
  const base = `${run.store_id}_${run.operational_date}_${slot}`;
  for (let n = 1; n <= MAX_RUNS_PER_SLOT; n++) {
    const id = n === 1 ? base : `${base}_${n}`;
    if (!knownRunIds.includes(id)) return id;
  }
  return null;
}

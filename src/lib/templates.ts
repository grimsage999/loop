// Loop — store checklist templates: types, starter content, and pure editor logic.
// No Firebase imports here; persistence lives in src/lib/cloud.js.
//
// Model
// - A store owns its templates at stores/{storeId}/templates/{templateId}.
//   The opening/closing pair uses fixed doc ids ('opening', 'closing');
//   custom checklists use generated ids ('custom-…').
// - Every save produces version N+1 and an immutable versions/{N+1} snapshot.
// - Runs deep-copy the template into run.template_snapshot at start, so
//   editing a template never changes an existing run.
// - A store with no saved opening/closing doc falls back to the starter
//   (version 1). Its first save writes versions/1 (the starter) and v2.

export type TemplateKind = 'opening' | 'closing' | 'custom';
export type ItemResponseType = 'checkbox' | 'yes_no' | 'number' | 'text';

export interface TemplateItem {
  id: string;
  title: string;
  instructions?: string;
  response_type: ItemResponseType;
  required: boolean;
  blocking: boolean;
  allow_na?: boolean;
  min_acceptable?: number;
  max_acceptable?: number;
}

export interface TemplateSection {
  id: string;
  title: string;
  items: TemplateItem[];
}

export interface StoreTemplate {
  id: string;
  type: TemplateKind;
  kind?: TemplateKind;
  version: number;
  title: string;
  description?: string;
  sections: TemplateSection[];
  store_id?: string;
  is_starter?: boolean;
  source_template_id?: string | null;
  created_at?: string;
  created_by?: string;
  updated_at?: string;
  updated_by?: string;
  updated_by_name?: string;
}

export interface TemplateActor {
  uid: string;
  name: string;
}

export const ITEM_TYPE_OPTIONS: { value: ItemResponseType; label: string; hint: string }[] = [
  { value: 'checkbox', label: 'Check', hint: 'Tick when done' },
  { value: 'yes_no', label: 'Yes / No', hint: '"No" flags a problem' },
  { value: 'number', label: 'Count', hint: 'Below the target flags a problem' },
  { value: 'text', label: 'Note', hint: 'Short written answer' },
];

export const STARTER_OPERATIONAL_TEMPLATES: StoreTemplate[] = [
  {
    id: 'tpl-store-opening-v1',
    type: 'opening',
    version: 1,
    title: 'Store Opening',
    description: 'Arrival walkthrough, team readiness, equipment check, and floor prep before doors open.',
    sections: [
      {
        id: 'sec-open-1',
        title: '1. Arrival & initial walkthrough',
        items: [
          {
            id: 'open-access',
            title: 'Confirm access to the store and disarm entry systems per store SOP',
            instructions: 'Do not record alarm or entry codes in checklist notes.',
            response_type: 'yes_no',
            required: true,
            blocking: true,
            allow_na: false,
          },
          {
            id: 'open-damage',
            title: 'Are entryways, exterior glass, and walkways clear and undamaged?',
            instructions: 'If answered No, note the location and notify the on-duty manager immediately.',
            response_type: 'yes_no',
            required: true,
            blocking: true,
            allow_na: false,
          },
          {
            id: 'open-prev-notes',
            title: 'Review shift notes left by the previous closing team',
            instructions: 'Check the handoff summary before opening registers.',
            response_type: 'checkbox',
            required: true,
            blocking: false,
            allow_na: false,
          },
        ],
      },
      {
        id: 'sec-open-2',
        title: '2. Team readiness',
        items: [
          {
            id: 'open-team-present',
            title: 'Is the scheduled opening team present and briefed on zone assignments?',
            instructions: 'Note any late arrivals or staffing gaps below.',
            response_type: 'yes_no',
            required: true,
            blocking: false,
            allow_na: false,
          },
          {
            id: 'open-announcements',
            title: 'Review daily store announcements and promotions with the team',
            instructions: '',
            response_type: 'checkbox',
            required: false,
            blocking: false,
            allow_na: true,
          },
        ],
      },
      {
        id: 'sec-open-3',
        title: '3. Equipment & systems',
        items: [
          {
            id: 'open-pos',
            title: 'Is the primary POS terminal online and able to process test lookup?',
            instructions: 'An offline primary POS blocks opening until resolved or waived by a manager.',
            response_type: 'yes_no',
            required: true,
            blocking: true,
            allow_na: false,
          },
          {
            id: 'open-printer',
            title: 'Check receipt printer — print a test receipt before customers arrive',
            instructions: 'Verify paper feed and connection at Register 1 and Register 2.',
            response_type: 'yes_no',
            required: true,
            blocking: false,
            allow_na: false,
          },
          {
            id: 'open-receipt-rolls',
            title: 'How many spare receipt-paper rolls are stocked at the registers?',
            instructions: 'Minimum 4 spare rolls recommended before opening.',
            response_type: 'number',
            min_acceptable: 4,
            required: true,
            blocking: false,
            allow_na: false,
          },
          {
            id: 'open-handhelds',
            title: 'Are mobile inventory handhelds charged and signed in?',
            instructions: '',
            response_type: 'yes_no',
            required: false,
            blocking: false,
            allow_na: true,
          },
        ],
      },
      {
        id: 'sec-open-4',
        title: '4. Sales-floor readiness',
        items: [
          {
            id: 'open-floor-clean',
            title: 'Check lighting, music, fitting rooms, and general floor cleanliness',
            instructions: '',
            response_type: 'checkbox',
            required: true,
            blocking: false,
            allow_na: false,
          },
          {
            id: 'open-displays',
            title: 'Are front feature displays and customer-facing areas ready?',
            instructions: '',
            response_type: 'yes_no',
            required: true,
            blocking: false,
            allow_na: false,
          },
        ],
      },
    ],
  },
  {
    id: 'tpl-store-closing-v1',
    type: 'closing',
    version: 1,
    title: 'Store Closing',
    description: 'Sales-floor reset, workstation wrap-up, end-of-day POS close, and next-shift handoff.',
    sections: [
      {
        id: 'sec-close-1',
        title: '1. Customer-area reset',
        items: [
          {
            id: 'close-tidy',
            title: 'Tidy sales floor, return misplaced merchandise, and clear fitting rooms',
            instructions: '',
            response_type: 'checkbox',
            required: true,
            blocking: false,
            allow_na: false,
          },
          {
            id: 'close-displays',
            title: 'Are feature displays reset and restocked for tomorrow?',
            instructions: 'If No, note which display needs attention in the morning.',
            response_type: 'yes_no',
            required: true,
            blocking: false,
            allow_na: false,
          },
        ],
      },
      {
        id: 'sec-close-2',
        title: '2. Equipment & workstation wrap-up',
        items: [
          {
            id: 'close-printer',
            title: 'Check receipt printer and clear paper jams',
            instructions: 'Verify thermal head and cable connection before workstation shutdown.',
            response_type: 'yes_no',
            required: true,
            blocking: false,
            allow_na: false,
          },
          {
            id: 'close-devices',
            title: 'Are all shared handheld devices docked and charging properly?',
            instructions: '',
            response_type: 'yes_no',
            required: true,
            blocking: false,
            allow_na: true,
          },
          {
            id: 'close-shutdown',
            title: 'Complete approved workstation shutdown steps',
            instructions: 'Do not write credentials or safe details in notes.',
            response_type: 'checkbox',
            required: true,
            blocking: true,
            allow_na: false,
          },
        ],
      },
      {
        id: 'sec-close-3',
        title: '3. End-of-day process',
        items: [
          {
            id: 'close-pos-batch',
            title: 'Is the store’s approved POS end-of-day batch settlement complete?',
            instructions: 'Flag discrepancies in notes without including sensitive card or safe data.',
            response_type: 'yes_no',
            required: true,
            blocking: true,
            allow_na: false,
          },
          {
            id: 'close-bags-count',
            title: 'How many bundles of shopping bags remain in front stock?',
            instructions: 'Flag if fewer than 3 bundles remain.',
            response_type: 'number',
            min_acceptable: 3,
            required: false,
            blocking: false,
            allow_na: false,
          },
        ],
      },
      {
        id: 'sec-close-4',
        title: '4. Cleaning, supplies & final walkthrough',
        items: [
          {
            id: 'close-cleaning',
            title: 'Complete assigned back-of-house and counter cleaning tasks',
            instructions: '',
            response_type: 'checkbox',
            required: true,
            blocking: false,
            allow_na: false,
          },
          {
            id: 'close-handoff-note',
            title: 'Handoff note for the next opening shift',
            instructions: 'Summarize equipment quirks, low supplies, or restock priorities (optional).',
            response_type: 'text',
            required: false,
            blocking: false,
            allow_na: false,
          },
        ],
      },
    ],
  },
];

export const FIXED_TEMPLATE_IDS: Record<'opening' | 'closing', string> = {
  opening: 'opening',
  closing: 'closing',
};

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function templateKind(t: Pick<StoreTemplate, 'kind' | 'type'>): TemplateKind {
  return (t.kind || t.type || 'custom') as TemplateKind;
}

export function makeTemplateId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}${rand}`;
}

export function countTemplateItems(t: Pick<StoreTemplate, 'sections'>): number {
  return (t.sections || []).reduce((acc, s) => acc + (s.items || []).length, 0);
}

export function countBlockingItems(t: Pick<StoreTemplate, 'sections'>): number {
  return (t.sections || []).reduce(
    (acc, s) => acc + (s.items || []).filter((i) => i.blocking).length,
    0
  );
}

// Starter templates materialized for a specific store (version 1, not yet saved).
export function starterTemplatesFor(storeId: string): StoreTemplate[] {
  return STARTER_OPERATIONAL_TEMPLATES.map((tpl) => {
    const kind = templateKind(tpl) as 'opening' | 'closing';
    return {
      ...clone(tpl),
      id: FIXED_TEMPLATE_IDS[kind],
      type: kind,
      kind,
      version: 1,
      store_id: storeId,
      is_starter: true,
    };
  });
}

// The store's effective templates: saved opening/closing docs override the
// starters; custom checklists follow, oldest first.
export function resolveStoreTemplates(storeId: string, saved: StoreTemplate[] = []): StoreTemplate[] {
  const byId = new Map(saved.map((t) => [t.id, t]));
  const fixed = starterTemplatesFor(storeId).map((starter) => {
    const doc = byId.get(starter.id);
    return doc ? { ...doc, kind: templateKind(doc), type: templateKind(doc), is_starter: false } : starter;
  });
  const customs = saved
    .filter((t) => templateKind(t) === 'custom')
    .map((t) => ({ ...t, kind: 'custom' as const, type: 'custom' as const, is_starter: false }))
    .sort(
      (a, b) =>
        String(a.created_at || '').localeCompare(String(b.created_at || '')) || a.id.localeCompare(b.id)
    );
  return [...fixed, ...customs];
}

export function normalizeTemplateDraft(draft: StoreTemplate): StoreTemplate {
  const next = clone(draft);
  next.title = (next.title || '').trim();
  next.description = (next.description || '').trim();
  next.sections = (next.sections || []).map((sec) => ({
    id: sec.id,
    title: (sec.title || '').trim(),
    items: (sec.items || []).map((item) => {
      const out: TemplateItem = {
        id: item.id,
        title: (item.title || '').trim(),
        instructions: (item.instructions || '').trim(),
        response_type: item.response_type,
        required: Boolean(item.required),
        blocking: Boolean(item.blocking),
        allow_na: Boolean(item.allow_na),
      };
      if (item.response_type === 'number') {
        const target = Number(item.min_acceptable);
        if (item.min_acceptable !== undefined && item.min_acceptable !== null && Number.isFinite(target)) {
          out.min_acceptable = target;
        }
        if (typeof item.max_acceptable === 'number' && Number.isFinite(item.max_acceptable)) {
          out.max_acceptable = item.max_acceptable;
        }
      }
      return out;
    }),
  }));
  return next;
}

export function validateTemplateDraft(draft: StoreTemplate): string[] {
  const errors: string[] = [];
  if (!draft.title || !draft.title.trim()) errors.push('Give the checklist a name.');
  if (!draft.sections || draft.sections.length === 0) errors.push('Add at least one section.');
  const seen = new Set<string>();
  (draft.sections || []).forEach((sec, si) => {
    const secLabel = sec.title?.trim() || `Section ${si + 1}`;
    if (!sec.title || !sec.title.trim()) errors.push(`Section ${si + 1} needs a name.`);
    if (!sec.items || sec.items.length === 0) errors.push(`"${secLabel}" needs at least one item.`);
    (sec.items || []).forEach((item, ii) => {
      if (!item.title || !item.title.trim()) errors.push(`"${secLabel}" item ${ii + 1} needs text.`);
      if (!ITEM_TYPE_OPTIONS.some((o) => o.value === item.response_type)) {
        errors.push(`"${secLabel}" item ${ii + 1} has an unknown type.`);
      }
      if (item.response_type === 'number' && item.min_acceptable !== undefined && item.min_acceptable !== null) {
        const n = Number(item.min_acceptable);
        if (!Number.isFinite(n) || n < 0) errors.push(`"${secLabel}" item ${ii + 1}: target must be 0 or more.`);
      }
      if (seen.has(item.id)) errors.push(`Duplicate item id "${item.id}".`);
      seen.add(item.id);
    });
  });
  return errors;
}

// Builds the next saved version of `current` from an edited draft.
export function buildNextVersion(
  current: StoreTemplate,
  draft: StoreTemplate,
  actor: TemplateActor,
  nowIso: string
): StoreTemplate {
  const normalized = normalizeTemplateDraft(draft);
  const kind = templateKind(current);
  const next: StoreTemplate = {
    ...normalized,
    id: current.id,
    type: kind,
    kind,
    store_id: current.store_id,
    version: (current.version || 1) + 1,
    source_template_id: current.source_template_id ?? null,
    created_at: current.created_at || nowIso,
    created_by: current.created_by || actor.uid,
    updated_at: nowIso,
    updated_by: actor.uid,
    updated_by_name: actor.name,
  };
  delete next.is_starter;
  return next;
}

export function duplicateTemplate(
  source: StoreTemplate,
  opts: { id: string; title?: string; storeId: string; actor: TemplateActor; nowIso: string }
): StoreTemplate {
  const copy = normalizeTemplateDraft(source);
  const out: StoreTemplate = {
    ...copy,
    id: opts.id,
    type: 'custom',
    kind: 'custom',
    version: 1,
    title: (opts.title || `${source.title} (copy)`).trim(),
    store_id: opts.storeId,
    source_template_id: source.id,
    created_at: opts.nowIso,
    created_by: opts.actor.uid,
    updated_at: opts.nowIso,
    updated_by: opts.actor.uid,
    updated_by_name: opts.actor.name,
  };
  delete out.is_starter;
  return out;
}

export function newCustomTemplate(opts: {
  id: string;
  title: string;
  storeId: string;
  actor: TemplateActor;
  nowIso: string;
}): StoreTemplate {
  return {
    id: opts.id,
    type: 'custom',
    kind: 'custom',
    version: 1,
    title: opts.title.trim() || 'Custom checklist',
    description: '',
    store_id: opts.storeId,
    source_template_id: null,
    sections: [
      {
        id: makeTemplateId('sec'),
        title: 'Checks',
        items: [blankItem()],
      },
    ],
    created_at: opts.nowIso,
    created_by: opts.actor.uid,
    updated_at: opts.nowIso,
    updated_by: opts.actor.uid,
    updated_by_name: opts.actor.name,
  };
}

export function blankItem(): TemplateItem {
  return {
    id: makeTemplateId('item'),
    title: '',
    instructions: '',
    response_type: 'checkbox',
    required: true,
    blocking: false,
    allow_na: false,
  };
}

export function blankSection(): TemplateSection {
  return { id: makeTemplateId('sec'), title: '', items: [blankItem()] };
}

export function moveInArray<T>(arr: T[], from: number, to: number): T[] {
  if (to < 0 || to >= arr.length || from === to) return arr;
  const next = arr.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function templateStartLabel(t: Pick<StoreTemplate, 'kind' | 'type' | 'title'>): string {
  const kind = templateKind(t);
  if (kind === 'opening') return 'Start opening';
  if (kind === 'closing') return 'Start closing';
  return 'Start checklist';
}

export function defaultShiftLabel(t: Pick<StoreTemplate, 'kind' | 'type' | 'title'>): string {
  const kind = templateKind(t);
  if (kind === 'opening') return 'Morning Opening';
  if (kind === 'closing') return 'Evening Closing';
  return t.title || 'Checklist';
}

// Whether an open Start dialog can still start `templateId` in the store it was
// opened for. The store goes when the user is removed from it; the template goes
// when a manager deletes a custom checklist.
export type StartTarget = 'ready' | 'store-gone' | 'template-gone';

export function checkStartTarget(
  storeId: string,
  templateId: string,
  stores: Array<{ id: string }>,
  getTemplates: (storeId: string) => Array<{ id: string }>
): StartTarget {
  if (!stores.some((st) => st.id === storeId)) return 'store-gone';
  return getTemplates(storeId).some((t) => t.id === templateId) ? 'ready' : 'template-gone';
}

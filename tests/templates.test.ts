import { describe, expect, it } from 'bun:test';
import {
  STARTER_OPERATIONAL_TEMPLATES,
  buildNextVersion,
  checkStartTarget,
  countTemplateItems,
  duplicateTemplate,
  moveInArray,
  newCustomTemplate,
  normalizeTemplateDraft,
  resolveStoreTemplates,
  starterTemplatesFor,
  templateKind,
  validateTemplateDraft,
  type StoreTemplate,
} from '../src/lib/templates';

const actor = { uid: 'owner-1', name: 'Olive Owner' };
const NOW = '2026-12-11T12:00:00.000Z';

describe('starter templates', () => {
  it('materialize per store as v1 opening/closing with fixed ids', () => {
    const [opening, closing] = starterTemplatesFor('s1');
    expect(opening.id).toBe('opening');
    expect(closing.id).toBe('closing');
    expect(opening.kind).toBe('opening');
    expect(closing.kind).toBe('closing');
    expect(opening.version).toBe(1);
    expect(opening.store_id).toBe('s1');
    expect(opening.is_starter).toBe(true);
    expect(countTemplateItems(opening)).toBe(countTemplateItems(STARTER_OPERATIONAL_TEMPLATES[0]));
  });

  it('are deep copies (editing one never mutates the module constant)', () => {
    const [opening] = starterTemplatesFor('s1');
    opening.sections[0].items[0].title = 'mutated';
    expect(STARTER_OPERATIONAL_TEMPLATES[0].sections[0].items[0].title).not.toBe('mutated');
  });
});

describe('resolveStoreTemplates', () => {
  it('falls back to starters when nothing is saved', () => {
    const t = resolveStoreTemplates('s1', []);
    expect(t.map((x) => x.id)).toEqual(['opening', 'closing']);
    expect(t.every((x) => x.is_starter)).toBe(true);
  });

  it('saved docs override starters and customs follow, oldest first', () => {
    const [, closing] = starterTemplatesFor('s1');
    const savedClosing = { ...closing, version: 3, title: 'Closing v3', is_starter: false };
    const late = newCustomTemplate({ id: 'custom-b', title: 'Late', storeId: 's1', actor, nowIso: '2026-12-11T15:00:00Z' });
    const early = newCustomTemplate({ id: 'custom-a', title: 'Mid-day', storeId: 's1', actor, nowIso: '2026-12-11T09:00:00Z' });
    const t = resolveStoreTemplates('s1', [late, savedClosing, early]);
    expect(t.map((x) => x.id)).toEqual(['opening', 'closing', 'custom-a', 'custom-b']);
    expect(t[1].version).toBe(3);
    expect(t[1].is_starter).toBe(false);
    expect(t[0].is_starter).toBe(true);
  });
});

describe('buildNextVersion', () => {
  it('bumps the version and keeps identity, kind and store', () => {
    const [, closing] = starterTemplatesFor('s1');
    const draft: StoreTemplate = { ...closing, title: '  Closing (new)  ' };
    draft.sections = [...draft.sections, { id: 'sec-new', title: 'Cash office', items: [
      { id: 'cash-1', title: 'Count the safe', response_type: 'number', required: true, blocking: true, min_acceptable: 1 },
    ] }];
    const next = buildNextVersion(closing, draft, actor, NOW);
    expect(next.version).toBe(2);
    expect(next.id).toBe('closing');
    expect(next.kind).toBe('closing');
    expect(next.type).toBe('closing');
    expect(next.store_id).toBe('s1');
    expect(next.title).toBe('Closing (new)');
    expect(next.updated_by).toBe('owner-1');
    expect(next.updated_by_name).toBe('Olive Owner');
    expect(next.is_starter).toBeUndefined();
    expect(next.sections.at(-1)?.items[0].min_acceptable).toBe(1);
  });

  it('does not mutate the current template (existing snapshots stay intact)', () => {
    const [, closing] = starterTemplatesFor('s1');
    const before = JSON.stringify(closing);
    const draft = { ...closing, sections: closing.sections.slice(1) };
    buildNextVersion(closing, draft, actor, NOW);
    expect(JSON.stringify(closing)).toBe(before);
  });
});

describe('normalizeTemplateDraft', () => {
  it('trims text and drops count targets from non-count items', () => {
    const tpl = newCustomTemplate({ id: 'custom-x', title: 'Mid-day', storeId: 's1', actor, nowIso: NOW });
    tpl.sections[0].title = '  Floor  ';
    tpl.sections[0].items[0] = { ...tpl.sections[0].items[0], title: ' Spill check ', response_type: 'yes_no', min_acceptable: 3 };
    const out = normalizeTemplateDraft(tpl);
    expect(out.sections[0].title).toBe('Floor');
    expect(out.sections[0].items[0].title).toBe('Spill check');
    expect(out.sections[0].items[0].min_acceptable).toBeUndefined();
  });
});

describe('validateTemplateDraft', () => {
  it('accepts every starter as-is', () => {
    for (const t of starterTemplatesFor('s1')) expect(validateTemplateDraft(t)).toEqual([]);
  });

  it('flags empty names, empty sections, bad targets and duplicate ids', () => {
    const tpl = newCustomTemplate({ id: 'custom-x', title: 'x', storeId: 's1', actor, nowIso: NOW });
    tpl.title = ' ';
    tpl.sections.push({ id: 'sec-2', title: '', items: [] });
    tpl.sections[0].items.push({ ...tpl.sections[0].items[0] });
    tpl.sections[0].items[0] = { ...tpl.sections[0].items[0], title: 'Count bags', response_type: 'number', min_acceptable: -2 };
    const errs = validateTemplateDraft(tpl);
    expect(errs.some((e) => e.includes('name'))).toBe(true);
    expect(errs.some((e) => e.includes('Section 2 needs a name'))).toBe(true);
    expect(errs.some((e) => e.includes('needs at least one item'))).toBe(true);
    expect(errs.some((e) => e.includes('target must be 0 or more'))).toBe(true);
    expect(errs.some((e) => e.includes('Duplicate item id'))).toBe(true);
  });

  it('requires at least one section', () => {
    const tpl = newCustomTemplate({ id: 'custom-x', title: 'Mid-day', storeId: 's1', actor, nowIso: NOW });
    tpl.sections = [];
    expect(validateTemplateDraft(tpl)).toContain('Add at least one section.');
  });
});

describe('duplicate and custom', () => {
  it('duplicate creates an independent custom v1 that points at its source', () => {
    const [, closing] = starterTemplatesFor('s1');
    const copy = duplicateTemplate(closing, { id: 'custom-dup', storeId: 's1', actor, nowIso: NOW });
    expect(copy.id).toBe('custom-dup');
    expect(templateKind(copy)).toBe('custom');
    expect(copy.version).toBe(1);
    expect(copy.title).toBe('Store Closing (copy)');
    expect(copy.source_template_id).toBe('closing');
    copy.sections[0].items[0].title = 'changed';
    expect(closing.sections[0].items[0].title).not.toBe('changed');
  });

  it('new custom checklist starts valid once the item has text', () => {
    const tpl = newCustomTemplate({ id: 'custom-mid', title: 'Mid-day check', storeId: 's1', actor, nowIso: NOW });
    expect(templateKind(tpl)).toBe('custom');
    tpl.sections[0].items[0].title = 'Restrooms stocked';
    expect(validateTemplateDraft(tpl)).toEqual([]);
  });
});

describe('moveInArray', () => {
  it('reorders and ignores out-of-range moves', () => {
    expect(moveInArray(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveInArray(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'c', 'b']);
    const same = ['a', 'b'];
    expect(moveInArray(same, 0, -1)).toBe(same);
    expect(moveInArray(same, 1, 2)).toBe(same);
  });
});

describe('checkStartTarget (L43: Start dialog after losing the store)', () => {
  const custom = newCustomTemplate({ id: 'custom-mid', title: 'Mid-day', storeId: 'a', actor, nowIso: NOW });
  const templatesOf = (saved: Record<string, StoreTemplate[]>) => (id: string) => resolveStoreTemplates(id, saved[id] || []);

  it('is ready while the store and checklist are both there', () => {
    const get = templatesOf({ a: [custom] });
    expect(checkStartTarget('a', 'opening', [{ id: 'a' }, { id: 'b' }], get)).toBe('ready');
    expect(checkStartTarget('a', 'custom-mid', [{ id: 'a' }], get)).toBe('ready');
  });

  it('reports the lost store even when another store has the same checklist', () => {
    // resolveStoreTemplates still returns starters for a lost store, so the store itself must be checked.
    expect(checkStartTarget('a', 'opening', [{ id: 'b' }], templatesOf({}))).toBe('store-gone');
    expect(checkStartTarget('a', 'opening', [], templatesOf({}))).toBe('store-gone');
  });

  it('reports a custom checklist deleted while the dialog is open', () => {
    expect(checkStartTarget('a', 'custom-mid', [{ id: 'a' }], templatesOf({ a: [] }))).toBe('template-gone');
  });
});

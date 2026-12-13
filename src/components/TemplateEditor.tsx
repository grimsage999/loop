import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react';
import {
  ITEM_TYPE_OPTIONS,
  blankItem,
  blankSection,
  moveInArray,
  normalizeTemplateDraft,
  templateKind,
  validateTemplateDraft,
  type ItemResponseType,
  type StoreTemplate,
  type TemplateItem,
  type TemplateSection,
} from '../lib/templates';

interface TemplateEditorProps {
  template: StoreTemplate;
  mode: 'edit' | 'create';
  storeName: string;
  onClose: () => void;
  onSave: (draft: StoreTemplate) => Promise<{ ok: boolean; error?: string }>;
}

const inputBase =
  'w-full min-w-0 rounded-xl bg-white border border-[#E6E2D8] text-[#1C1B1A] focus:border-[#E05A47] focus:outline-none';

function IconButton({
  label,
  onClick,
  disabled,
  danger,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={`shrink-0 p-1.5 rounded-lg disabled:opacity-30 ${
        danger ? 'text-[#B3261E] hover:bg-red-50' : 'text-[#5C5954] hover:bg-[#F3F1EC]'
      }`}
    >
      {children}
    </button>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5C5954] cursor-pointer select-none">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="rounded border-[#CFC9BC] text-[#E05A47] focus:ring-[#E05A47]"
      />
      {label}
    </label>
  );
}

function ItemEditor({
  item,
  index,
  total,
  onChange,
  onMove,
  onDelete,
}: {
  item: TemplateItem;
  index: number;
  total: number;
  onChange: (next: TemplateItem) => void;
  onMove: (dir: -1 | 1) => void;
  onDelete: () => void;
}) {
  const set = <K extends keyof TemplateItem>(key: K, value: TemplateItem[K]) =>
    onChange({ ...item, [key]: value });

  return (
    <div className="p-3 space-y-2.5" data-testid="template-item">
      <div className="flex items-start gap-2">
        <span className="shrink-0 mt-2 text-[11px] font-semibold text-[#7A766F] w-5 text-right">
          {index + 1}.
        </span>
        <textarea
          aria-label={`Item ${index + 1} text`}
          value={item.title}
          onChange={(e) => set('title', e.target.value)}
          rows={2}
          placeholder="What should the person check?"
          className={`${inputBase} px-3 py-2 text-sm resize-y [field-sizing:content] min-h-[2.75rem]`}
        />
        <div className="flex items-center">
          <IconButton label="Move item up" onClick={() => onMove(-1)} disabled={index === 0}>
            <ArrowUp className="w-4 h-4" />
          </IconButton>
          <IconButton label="Move item down" onClick={() => onMove(1)} disabled={index === total - 1}>
            <ArrowDown className="w-4 h-4" />
          </IconButton>
          <IconButton label="Delete item" onClick={onDelete} danger>
            <Trash2 className="w-4 h-4" />
          </IconButton>
        </div>
      </div>

      <div className="pl-7 flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex items-center gap-1.5 text-xs font-medium text-[#5C5954]">
          Type
          <select
            aria-label={`Item ${index + 1} type`}
            value={item.response_type}
            onChange={(e) => {
              const response_type = e.target.value as ItemResponseType;
              const next: TemplateItem = { ...item, response_type };
              if (response_type !== 'number') {
                delete next.min_acceptable;
                delete next.max_acceptable;
              }
              onChange(next);
            }}
            className="rounded-lg bg-white border border-[#E6E2D8] px-2 py-1 text-xs text-[#1C1B1A] focus:border-[#E05A47] focus:outline-none"
          >
            {ITEM_TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        {item.response_type === 'number' && (
          <label className="flex items-center gap-1.5 text-xs font-medium text-[#5C5954]">
            Target ≥
            <input
              aria-label={`Item ${index + 1} target`}
              type="number"
              min={0}
              inputMode="numeric"
              value={item.min_acceptable ?? ''}
              onChange={(e) =>
                set('min_acceptable', e.target.value === '' ? undefined : Number(e.target.value))
              }
              className="w-20 rounded-lg bg-white border border-[#E6E2D8] px-2 py-1 text-xs text-[#1C1B1A] focus:border-[#E05A47] focus:outline-none"
            />
          </label>
        )}
        <Toggle label="Required" checked={item.required} onChange={(v) => set('required', v)} />
        <Toggle label="Blocking" checked={item.blocking} onChange={(v) => set('blocking', v)} />
      </div>

      <div className="pl-7">
        <input
          aria-label={`Item ${index + 1} helper text`}
          type="text"
          value={item.instructions || ''}
          onChange={(e) => set('instructions', e.target.value)}
          placeholder="Helper text (optional), e.g. what to do if the answer is No"
          className={`${inputBase} px-3 py-1.5 text-xs`}
        />
      </div>
    </div>
  );
}

function SectionEditor({
  section,
  index,
  total,
  onChange,
  onMove,
  onDelete,
}: {
  section: TemplateSection;
  index: number;
  total: number;
  onChange: (next: TemplateSection) => void;
  onMove: (dir: -1 | 1) => void;
  onDelete: () => void;
}) {
  const updateItem = (i: number, next: TemplateItem) =>
    onChange({ ...section, items: section.items.map((it, idx) => (idx === i ? next : it)) });

  return (
    <section
      className="bg-[#FAF9F6] rounded-2xl border border-[#E6E2D8] overflow-hidden"
      data-testid="template-section"
    >
      <div className="p-3 flex items-center gap-2 border-b border-[#E6E2D8] bg-white">
        <input
          aria-label={`Section ${index + 1} name`}
          type="text"
          value={section.title}
          onChange={(e) => onChange({ ...section, title: e.target.value })}
          placeholder={`Section ${index + 1} name`}
          className={`${inputBase} px-3 py-2 text-sm font-semibold`}
        />
        <div className="flex items-center">
          <IconButton label="Move section up" onClick={() => onMove(-1)} disabled={index === 0}>
            <ArrowUp className="w-4 h-4" />
          </IconButton>
          <IconButton label="Move section down" onClick={() => onMove(1)} disabled={index === total - 1}>
            <ArrowDown className="w-4 h-4" />
          </IconButton>
          <IconButton label="Delete section" onClick={onDelete} danger>
            <Trash2 className="w-4 h-4" />
          </IconButton>
        </div>
      </div>

      <div className="divide-y divide-[#EAE6DD]">
        {section.items.map((item, i) => (
          <ItemEditor
            key={item.id}
            item={item}
            index={i}
            total={section.items.length}
            onChange={(next) => updateItem(i, next)}
            onMove={(dir) => onChange({ ...section, items: moveInArray(section.items, i, i + dir) })}
            onDelete={() => onChange({ ...section, items: section.items.filter((_, idx) => idx !== i) })}
          />
        ))}
        {section.items.length === 0 && (
          <p className="p-3 text-xs text-[#7A766F]">No items yet.</p>
        )}
      </div>

      <div className="p-3 border-t border-[#E6E2D8]">
        <button
          type="button"
          onClick={() => onChange({ ...section, items: [...section.items, blankItem()] })}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E05A47] hover:text-[#c94b39]"
        >
          <Plus className="w-3.5 h-3.5" /> Add item
        </button>
      </div>
    </section>
  );
}

export function TemplateEditor({ template, mode, storeName, onClose, onSave }: TemplateEditorProps) {
  const [draft, setDraft] = useState<StoreTemplate>(() => normalizeTemplateDraft(template));
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const kind = templateKind(template);
  const nextVersion = mode === 'create' ? 1 : (template.version || 1) + 1;

  const itemCount = useMemo(
    () => draft.sections.reduce((acc, s) => acc + s.items.length, 0),
    [draft.sections]
  );

  const updateSection = (i: number, next: TemplateSection) =>
    setDraft((d) => ({ ...d, sections: d.sections.map((s, idx) => (idx === i ? next : s)) }));

  const handleSave = async () => {
    const validation = validateTemplateDraft(draft);
    setErrors(validation);
    if (validation.length > 0) return;
    setSaving(true);
    const result = await onSave(normalizeTemplateDraft(draft));
    setSaving(false);
    if (result.ok) onClose();
    else setErrors([result.error || 'Could not save.']);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Edit checklist"
      className="fixed inset-0 z-50 flex items-stretch sm:items-center justify-center bg-black/40 sm:p-4"
    >
      <div className="bg-white w-full sm:max-w-3xl h-full sm:h-auto sm:max-h-[92vh] sm:rounded-3xl border border-[#E6E2D8] shadow-xl flex flex-col overflow-hidden min-w-0">
        <header className="p-4 sm:p-5 border-b border-[#E6E2D8] flex items-start justify-between gap-3">
          <div className="min-w-0">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#3B6E9C]">
              {mode === 'create' ? 'New checklist' : 'Edit checklist'} · {storeName}
            </span>
            <p className="text-xs text-[#7A766F] mt-0.5">
              {mode === 'create'
                ? 'Saves as v1.'
                : `Currently v${template.version || 1}${template.is_starter ? ' (starter)' : ''}. Saving creates v${nextVersion}.`}{' '}
              Runs already started keep the version they began with.
            </p>
          </div>
          <IconButton label="Close editor" onClick={onClose}>
            <X className="w-5 h-5" />
          </IconButton>
        </header>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-[#5C5954]" htmlFor="tpl-title">
              Checklist name
            </label>
            <input
              id="tpl-title"
              type="text"
              value={draft.title}
              onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
              className={`${inputBase} px-3.5 py-2.5 text-base font-bold`}
            />
            <label className="block text-xs font-semibold text-[#5C5954] pt-1" htmlFor="tpl-desc">
              Description
            </label>
            <input
              id="tpl-desc"
              type="text"
              value={draft.description || ''}
              onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
              placeholder="When is this checklist used?"
              className={`${inputBase} px-3.5 py-2 text-sm`}
            />
            <p className="text-[11px] text-[#7A766F]">
              {kind === 'custom' ? 'Custom checklist' : kind === 'opening' ? 'Opening checklist' : 'Closing checklist'}{' '}
              · {draft.sections.length} section{draft.sections.length === 1 ? '' : 's'} · {itemCount} item
              {itemCount === 1 ? '' : 's'}
            </p>
          </div>

          {draft.sections.map((section, i) => (
            <SectionEditor
              key={section.id}
              section={section}
              index={i}
              total={draft.sections.length}
              onChange={(next) => updateSection(i, next)}
              onMove={(dir) => setDraft((d) => ({ ...d, sections: moveInArray(d.sections, i, i + dir) }))}
              onDelete={() =>
                setDraft((d) => ({ ...d, sections: d.sections.filter((_, idx) => idx !== i) }))
              }
            />
          ))}

          <button
            type="button"
            onClick={() => setDraft((d) => ({ ...d, sections: [...d.sections, blankSection()] }))}
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-3 rounded-2xl border border-dashed border-[#CFC9BC] text-xs font-semibold text-[#5C5954] hover:bg-[#FAF9F6]"
          >
            <Plus className="w-4 h-4" /> Add section
          </button>
        </div>

        <footer className="p-4 border-t border-[#E6E2D8] bg-[#FAF9F6] space-y-3">
          {errors.length > 0 && (
            <ul role="alert" className="text-xs text-[#B3261E] space-y-0.5 max-h-24 overflow-y-auto">
              {errors.map((err) => (
                <li key={err}>• {err}</li>
              ))}
            </ul>
          )}
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl text-xs font-semibold text-[#5C5954] hover:bg-[#E6E2D8]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="px-5 py-2.5 rounded-xl bg-[#E05A47] hover:bg-[#c94b39] disabled:opacity-50 text-white text-xs font-semibold"
            >
              {saving ? 'Saving…' : mode === 'create' ? 'Create checklist' : `Save as v${nextVersion}`}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

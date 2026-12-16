import React, { useEffect, useRef } from 'react';
import { Info } from 'lucide-react';
import { BasicInfoTab } from './BasicInfoTab';
import { ItemsTab } from './ItemsTab';
import { RulesTab } from './RulesTab';
import { type CheckKind, type DraftItem, type DraftTemplate, type FieldErrors, type Section, type ValidationResult } from './templateModel';


interface TemplateEditorProps {
  /** View only (Super Admin): every field is shown but locked, and there is no Save bar. */
  readOnly?: boolean;
  draft: DraftTemplate;
  isNew: boolean;
  dirty: boolean;
  saving: boolean;
  validation: ValidationResult;
  showErrors: boolean;
  serverErrors: FieldErrors;
  /** Batches that use this template: how many, and how many have inspection data. */
  usage: { total: number; inspected: number } | null;
  /** Increases each time the server rejects a save, so the editor can open the tab with the problem. */
  errorJump: number;
  /** Success / error message shown at the top of the editor. */
  notice?: React.ReactNode;
  onBasicChange: (field: Exclude<keyof DraftTemplate, 'items'>, value: string) => void;
  onScan: () => void;
  onPartNoBlur?: () => void;
  onSave: () => void;
  onAddItem: (section: Section, stage?: string) => string;
  onLoadStandard?: () => void;
  onItemChange: (uid: string, patch: Partial<DraftItem>) => void;
  onItemKind: (uid: string, kind: Exclude<CheckKind, 'other'>) => void;
  onItemMove: (uid: string, dir: -1 | 1) => void;
  onItemDuplicate: (uid: string) => string;
  onItemDelete: (uid: string) => void;
}

/** Right column of Admin > Templates (reference .tp-ed: head, sections, sticky action bar). */
export const TemplateEditor: React.FC<TemplateEditorProps> = ({
  readOnly = false, draft, isNew, dirty, saving, validation, showErrors, serverErrors, usage, errorJump, notice,
  onBasicChange, onScan, onPartNoBlur, onSave,
  onAddItem, onLoadStandard, onItemChange, onItemKind, onItemMove, onItemDuplicate, onItemDelete,
}) => {
  const handleSave = () => onSave();

  // After a save is refused (missing required field, server rejection), take the user to the first
  // field that needs attention: scroll it to the middle of the screen and put the cursor in it.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!errorJump) return;
    const id = window.requestAnimationFrame(() => {
      const root = rootRef.current;
      if (!root) return;
      let target = root.querySelector<HTMLElement>('input.bad, select.bad, textarea.bad');
      if (!target) {
        const msg = root.querySelector<HTMLElement>('.tpf .err, p.err');
        target = msg?.parentElement?.querySelector<HTMLElement>('input, select, textarea') ?? msg ?? null;
      }
      if (!target) return;
      const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
      if (typeof target.focus === 'function') target.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(id);
  }, [errorJump]);

  const sectionItemErrors = validation.items;

  // Text for the "i" beside the title, e.g. "Used by 3 lots (2 with inspection data)."
  const usageText = usage && usage.total > 0
    ? `Used by ${usage.total} lot${usage.total === 1 ? '' : 's'}`
      + (usage.inspected > 0 ? ` (${usage.inspected} with inspection data)` : '') + '.'
      + (readOnly ? '' : " Values already recorded are kept when you save. A row that has recorded values can't be deleted, and its input type, role and recorded samples can't be changed.")
    : '';

  return (
    <div className="tp-ed one" ref={rootRef}>
      {notice}

      <div className="tp-head">
        <div>
          <h2 className="tp-title">
            {draft.document_title.trim() || (isNew ? 'New template' : draft.sheet_id)}
            {/* "i" beside the title: hover / focus shows how many lots use this template. */}
            {!isNew && usage && usage.total > 0 && (
              <span className="tp-usage-i" tabIndex={0} aria-label={usageText}>
                <Info className="w-5 h-5" aria-hidden="true" />
                <span className="tp-usage-tip" role="tooltip">{usageText}</span>
              </span>
            )}
          </h2>
          <p className="sub">
            {readOnly
              ? <span className="pill neutral sm">View only</span>
              : isNew ? <span className="pill info sm">New</span> : <span className="pill ok sm">Saved</span>}
            {dirty && <span className="pill warn sm">Unsaved changes</span>}
            <span className="mono">{draft.sheet_id || 'Sheet ID not set'}</span>
          </p>
        </div>
      </div>

      {!readOnly && (
        <div className="tp-edit-hint">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 20h4l10-10-4-4L4 16v4ZM13 7l4 4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /></svg>
          Every box on this page is editable. Tap a box to change it, then save.
        </div>
      )}

      {/* View only: a disabled fieldset locks every input, select and button inside it at once.
          display: contents keeps the page layout exactly as in edit mode. */}
      <fieldset disabled={readOnly} className={readOnly ? 'tp-ro' : undefined} style={{ display: 'contents' }}>
      <BasicInfoTab
        draft={draft}
        errors={showErrors ? validation.basic : {}}
        isNew={isNew}
        serverErrors={serverErrors}
        onChange={onBasicChange}
        onScan={onScan}
        onPartNoBlur={onPartNoBlur}
      />
      {(['operator', 'supervisor'] as const).map((sec) => (
        <ItemsTab
          key={sec}
          section={sec}
          items={draft.items}
          errors={sectionItemErrors}
          showErrors={showErrors}
          onAdd={(stage) => onAddItem(sec, stage)}
          onLoadStandard={onLoadStandard}
          onChange={onItemChange}
          onKindChange={onItemKind}
          onMove={onItemMove}
          onDuplicate={onItemDuplicate}
          onRequestDelete={onItemDelete}
        />
      ))}
      <RulesTab draft={draft} errors={showErrors ? { ...validation.basic, ...serverErrors } : serverErrors} onChange={onBasicChange} />
      </fieldset>

      <div className="grow" />

      {/* Sticky action bar: save without scrolling back to the top. Not shown in view-only mode. */}
      {!readOnly && (
      <div className="actionbar no-print">
        <span className="hint">
          {isNew
            ? <><b>New template.</b> Fill in the sheet, then create it.</>
            : dirty
              ? <><b>Unsaved changes.</b> Save to keep them.</>
              : 'All changes saved.'}
        </span>
        <button type="button" className="btn big primary" onClick={handleSave} disabled={saving || (!isNew && !dirty)}>
          {saving ? 'Saving...' : isNew ? 'Create template' : 'Save changes'}
        </button>
      </div>
      )}
    </div>
  );
};

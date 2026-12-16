import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import type { SheetTemplate } from '../types';
import { createSheet, fetchSheet, fetchSheetList, updateSheet, type ApiError, type SheetListRow } from '../api';
import { registerNavGuard } from '../lib/navGuard';
import { TFTScannerModal } from '../components/TFTScannerModal';
import { TemplateList } from '../components/templates/TemplateList';
import { TemplateEditor } from '../components/templates/TemplateEditor';
import { ConfirmDialog } from '../components/templates/ui';
import '../admin/templates.css';
import {
  applyKind, blankTemplate, createItem, duplicateItem, generateSheetId, mapServerErrors, moveWithinSection, partNoFromInput, standardItems,
  snapshot, toDraft, toPayload, validate, withServerErrors,
  type CheckKind, type DraftItem, type DraftTemplate, type FieldErrors, type Section, type ServerErrors,
} from '../components/templates/templateModel';

type Banner = { type: 'success' | 'error'; text: string; kind?: 'validation' } | null;

/**
 * Admin → Templates.
 *
 * The table loads one page at a time (GET /api/admin/sheet-list, with each template's counts); a template's
 * check rows load only when it is opened (GET /api/admin/sheets/{id}). After every save the template is
 * re-read from the server, so what is on screen is what was stored. Rows are sent with their item_id, so
 * the server updates them in place and recorded inspection values stay attached.
 */
interface AdminSheetBuilderProps {
  /** View only (Super Admin): no New template, no editing, no saving. */
  readOnly?: boolean;
  /** "Create template" after scanning a part with no template: open a new template with this part number
   *  (or that part's template, if one was created meanwhile). `n` changes on every request. */
  startWithPart?: { part: string; n: number } | null;
  /** Called once startWithPart has been taken, so it isn't repeated when the page opens again. */
  onStartHandled?: () => void;
  /** Goes up each time the Templates item in the left nav is clicked: show the list again. */
  backToListKey?: number;
}

export const AdminSheetBuilder: React.FC<AdminSheetBuilderProps> = ({ readOnly = false, startWithPart, onStartHandled, backToListKey = 0 }) => {
  // The table reloads its page when this changes (after a save).
  const [listKey, setListKey] = useState(0);
  // Lots that use the open template (from its table row): how many, and how many have inspection data.
  const [usageInfo, setUsageInfo] = useState<{ total: number; inspected: number } | null>(null);
  const [opening, setOpening] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState('');
  const [isNew, setIsNew] = useState(false);
  /** The page shows the table of all templates, or one template's sheet (with a back link). */
  const [view, setView] = useState<'list' | 'edit'>('list');
  const [editorKey, setEditorKey] = useState(0);
  const [draft, setDraft] = useState<DraftTemplate>(blankTemplate());
  const [baseline, setBaseline] = useState<string>(snapshot(blankTemplate()));
  // What a brand-new template looked like when it was opened (part number empty). Used to tell
  // whether the admin has filled in anything besides the part number.
  const pristineNew = useRef('');

  /** The template that already has this part number (one template per part number), asked of the server. */
  const findByPartNo = async (partNo: string): Promise<SheetListRow | undefined> => {
    if (!partNo.trim()) return undefined;
    const res = await fetchSheetList(1, 1, '', partNo).catch(() => null);
    return res?.items[0];
  };

  const [showErrors, setShowErrors] = useState(false);
  const [serverErrors, setServerErrors] = useState<ServerErrors | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorJump, setErrorJump] = useState(0);
  const [banner, setBanner] = useState<Banner>(null);

  const [pendingDiscard, setPendingDiscard] = useState<(() => void) | null>(null);
  const [deleteUid, setDeleteUid] = useState<string | null>(null);
  const [isScanOpen, setIsScanOpen] = useState(false);

  const clientValidation = useMemo(() => validate(draft, isNew), [draft, isNew]);
  const validation = useMemo(() => withServerErrors(clientValidation, draft, serverErrors), [clientValidation, draft, serverErrors]);
  const serverBasic: FieldErrors = serverErrors?.basic ?? {};
  // In view-only mode nothing can be edited, so nothing is ever unsaved.
  const dirty = useMemo(() => !readOnly && snapshot(draft) !== baseline, [draft, baseline, readOnly]);

  // Lots that use the open template (informational: saving keeps what was recorded on them).
  const usage = isNew ? null : usageInfo;

  const open = useCallback((s: SheetTemplate) => {
    const d = toDraft(s);
    setDraft(d);
    setBaseline(snapshot(d));
    setSelectedId(s.sheet_id);
    setIsNew(false);
    setShowErrors(false);
    setServerErrors(null);
    setEditorKey((k) => k + 1);
  }, []);

  const openBlank = useCallback((partNo = '') => {
    // A new template starts empty: no operator checks and no supervisor dimensions.
    const d = blankTemplate();
    d.part_no = partNoFromInput(partNo);  // a scanned lot barcode keeps only its part number
    // The Sheet ID is always random. It is not derived from the part number. (A clash is very unlikely;
    // the server refuses one and a new ID is drawn on save.)
    d.sheet_id = generateSheetId([]);
    pristineNew.current = snapshot({ ...d, part_no: '' });
    setBaseline(snapshot(blankTemplate()));
    setDraft(d);
    setSelectedId('');
    setIsNew(true);
    setShowErrors(false);
    setServerErrors(null);
    setEditorKey((k) => k + 1);
  }, []);

  /** Re-reads one template from the server and opens it (after a save); the table reloads its page too. */
  const load = useCallback(async (selectId?: string) => {
    setListKey((k) => k + 1);
    if (!selectId) return;
    const t = await fetchSheet(selectId);
    open(t);
  }, [open]);

  /** Opens a template from its table row: its check rows load now. */
  const openRow = async (row: SheetListRow) => {
    try {
      setOpening(true);
      setLoadError(null);
      const t = await fetchSheet(row.sheet_id);
      open(t);
      setUsageInfo({ total: row.lots, inspected: row.inspected_lots });
      setBanner(null);
      setView('edit');
    } catch (err: any) {
      setLoadError(err?.message || 'Could not open this template.');
    } finally {
      setOpening(false);
    }
  };

  // Success messages fade on their own. Errors stay until dismissed.
  useEffect(() => {
    if (banner?.type !== 'success') return;
    const t = window.setTimeout(() => setBanner(null), 6000);
    return () => window.clearTimeout(t);
  }, [banner]);

  // The "fix the highlighted items" message goes away once nothing is left to fix.
  useEffect(() => {
    if (banner?.kind === 'validation' && validation.total === 0) setBanner(null);
  }, [banner, validation.total]);

  // Warn before closing or reloading the browser tab with unsaved edits.
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  // Warn before leaving through the sidebar, header, logout, etc. (see lib/navGuard.ts).
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(
    () =>
      registerNavGuard((proceed) => {
        if (!dirtyRef.current) return false;
        // If several navigations arrive at once, the first one wins.
        setPendingDiscard((prev) => prev ?? proceed);
        return true;
      }),
    [],
  );

  const guard = (action: () => void) => (dirty ? setPendingDiscard((prev) => prev ?? action) : action());

  // ── Editing ──────────────────────────────────────────────────────────────
  const patchItems = (fn: (items: DraftItem[]) => DraftItem[]) =>
    setDraft((d) => ({ ...d, items: fn(d.items) }));

  /** Editing a row clears what the server last said about it. */
  const clearServerItemErrors = (uid: string) =>
    setServerErrors((s) => {
      if (!s || !s.items[uid]) return s;
      const { [uid]: _gone, ...rest } = s.items;
      return { ...s, items: rest };
    });

  const handleBasicChange = (field: Exclude<keyof DraftTemplate, 'items'>, value: string) => {
    setServerErrors((s) => {
      if (!s || !s.basic[field]) return s;
      const { [field]: _gone, ...rest } = s.basic;
      return { ...s, basic: rest };
    });
    // The Sheet ID is generated and read-only, so only other fields can change here.
    if (field === 'sheet_id') return;
    setDraft((d) => ({ ...d, [field]: value }));
  };

  /**
   * One template per part number. When a new template's part number already has a template, that
   * template is opened instead. If the admin has already filled in other fields, they are asked
   * before those are discarded.
   */
  const handlePartNoBlur = async () => {
    if (!isNew) return;
    const existing = await findByPartNo(draft.part_no);
    if (!existing) return;
    const untouched = snapshot({ ...draft, part_no: '' }) === pristineNew.current;
    const reuse = async () => {
      const t = await fetchSheet(existing.sheet_id).catch(() => null);
      if (!t) return;
      open(t);
      setUsageInfo({ total: existing.lots, inspected: existing.inspected_lots });
      setBanner({ type: 'success', text: `Part number ${draft.part_no.trim()} already has a template. Opened it.` });
    };
    if (untouched) void reuse();
    else setPendingDiscard((prev) => prev ?? (() => { void reuse(); }));
  };

  const handleLoadStandard = () => patchItems(() => standardItems());

  const handleAdd = (section: Section, stageArg?: string): string => {
    const stage = stageArg ?? [...draft.items].reverse().find((i) => (i.assigned_role === 'supervisor') === (section === 'supervisor'))?.stage_name ?? '';
    const item = createItem(section, section === 'operator' ? 'yesno' : 'numeric', stage.trim());
    patchItems((items) => [...items, item]);
    return item._uid;
  };

  const handleDuplicate = (uid: string): string => {
    const src = draft.items.find((i) => i._uid === uid);
    if (!src) return uid;
    const copy = duplicateItem(src);
    patchItems((items) => {
      const idx = items.findIndex((i) => i._uid === uid);
      return [...items.slice(0, idx + 1), copy, ...items.slice(idx + 1)];
    });
    return copy._uid;
  };

  const itemToDelete = draft.items.find((i) => i._uid === deleteUid);

  // ── Saving ───────────────────────────────────────────────────────────────
  const persist = async () => {
    setSaving(true);
    setBanner(null);
    setServerErrors(null);
    let sent = draft; // the rows are located by their position in what was sent
    try {
      let saved: SheetTemplate;
      if (isNew) {
        // A generated Sheet ID is very unlikely to collide, but if the server says it does, draw a new one.
        for (let attempt = 0; ; attempt++) {
          try {
            saved = await createSheet(toPayload(sent));
            break;
          } catch (e: any) {
            const collided = e?.status === 400 && /sheet id/i.test(e?.message || '') && !/part number/i.test(e?.message || '');
            if (!collided || attempt >= 3) throw e;
            sent = { ...sent, sheet_id: generateSheetId([sent.sheet_id]) };
          }
        }
      } else {
        saved = await updateSheet(sent.sheet_id, toPayload(sent));
      }
      await load(saved.sheet_id); // re-read from the server so the screen shows what was stored
      setBanner({ type: 'success', text: `Template '${saved.sheet_id}' ${isNew ? 'created' : 'saved'}.` });
    } catch (err: any) {
      const apiErr = err as ApiError;
      const msg: string = apiErr?.message || 'Could not save the template.';
      const mapped = mapServerErrors(apiErr?.detail, sent);
      // Duplicate part number / Sheet ID arrive as plain 400 messages.
      if (apiErr?.status === 400 && /part number/i.test(msg)) mapped.basic.part_no = msg;
      else if (apiErr?.status === 400 && /sheet id/i.test(msg)) mapped.basic.sheet_id = msg;

      const hasFieldErrors = Object.keys(mapped.basic).length > 0 || Object.keys(mapped.items).length > 0;
      if (hasFieldErrors) {
        setServerErrors(mapped);
        setShowErrors(true);
        setErrorJump((j) => j + 1);
      }
      if (apiErr?.status === 422) {
        setBanner({
          type: 'error',
          text: mapped.general.length ? mapped.general.join(' ') : 'The server rejected some fields. Fix the highlighted items and save again.',
        });
      } else if (apiErr?.status === 409) {
        setBanner({ type: 'error', text: msg });
      } else if (!(apiErr?.status === 400 && hasFieldErrors)) {
        setBanner({ type: 'error', text: msg });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (readOnly) return;
    setShowErrors(true);
    if (clientValidation.total > 0) {
      setBanner({ type: 'error', kind: 'validation', text: 'Some fields need attention. Fix the highlighted items before saving.' });
      setErrorJump((j) => j + 1); // scroll to the first field that needs attention
      return;
    }
    // One template per part number: stop before the server has to refuse it.
    const duplicate = isNew ? await findByPartNo(draft.part_no) : undefined;
    if (duplicate) {
      setServerErrors({
        basic: { part_no: `Part number '${draft.part_no.trim()}' already has the template '${duplicate.document_title || duplicate.sheet_id}'. Open that template instead.` },
        items: {},
        general: [],
      });
      setErrorJump((j) => j + 1);
      setBanner({ type: 'error', text: `Part number '${draft.part_no.trim()}' already has a template, so a second one can't be created.` });
      return;
    }
    void persist();
  };

  // ── Scan ─────────────────────────────────────────────────────────────────
  // "Create template" after a scan (App already asked about unsaved changes): open that part's template if
  // one exists by now, otherwise a new template holding the part number.
  const openForPart = async (code: string) => {
    const part = partNoFromInput(code.trim()).trim();  // a scanned lot barcode gives its part number
    if (!part) return;
    const row = await findByPartNo(part);
    const existing = row ? await fetchSheet(row.sheet_id).catch(() => null) : null;
    setView('edit');
    if (existing && row) {
      open(existing);
      setUsageInfo({ total: row.lots, inspected: row.inspected_lots });
      setBanner({ type: 'success', text: `Opened the existing template for part number ${part}.` });
    } else {
      openBlank(part);
      setBanner({ type: 'success', text: `Part number ${part} connected to this new template. Complete it and save.` });
    }
  };

  const handlePartScanned = async (code: string) => {
    // Scanning only connects the code to the template being edited as its part number. It never
    // opens another template or resets what has been filled in. A scanned lot barcode gives its part number.
    const part = partNoFromInput(code.trim()).trim();
    if (!part) return;
    const row = await findByPartNo(part);
    if (row && row.sheet_id !== draft.sheet_id) {
      const owner = row.document_title || row.sheet_id;
      setServerErrors({
        basic: { part_no: `Part number '${part}' already belongs to the template '${owner}'. Use a different part number.` },
        items: {},
        general: [],
      });
      setErrorJump((j) => j + 1);
      setBanner({ type: 'error', text: `Part number '${part}' already has a template ('${owner}'), so it can't be connected to this one.` });
      return;
    }
    handleBasicChange('part_no', part);
    setBanner({ type: 'success', text: `Part number ${part} connected to this template.` });
  };

  // "Create template" from a scan.
  useEffect(() => {
    if (!startWithPart || readOnly) return;
    onStartHandled?.();
    setUsageInfo(null);
    void openForPart(startWithPart.part);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startWithPart?.n]);

  /** Back to the table. The open draft is dropped so nothing counts as unsaved. */
  const resetToList = () => {
    const d = blankTemplate();
    setDraft(d);
    setBaseline(snapshot(d));
    setSelectedId('');
    setIsNew(false);
    setShowErrors(false);
    setServerErrors(null);
    setBanner(null);
    setView('list');
  };
  const backToList = () => guard(resetToList);

  // Left-nav "Templates" click: the nav guard has already asked about unsaved changes.
  const resetToListRef = useRef(resetToList);
  resetToListRef.current = resetToList;
  const seenBackKey = useRef(backToListKey);
  useEffect(() => {
    if (backToListKey === seenBackKey.current) return;
    seenBackKey.current = backToListKey;
    resetToListRef.current();
  }, [backToListKey]);

  // ── Render ───────────────────────────────────────────────────────────────
  if (opening) {
    return (
      <div className="sv-page">
        <div className="adm-loading" role="status">
          <div className="adm-spin" />
          Opening template...
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="sv-page">
        <div className="empty" style={{ textAlign: 'center' }}>
          <AlertCircle className="w-8 h-8" style={{ color: 'var(--ng)', margin: '0 auto 10px' }} />
          <h3>Could not load templates</h3>
          <p className="sub" style={{ margin: '4px 0 16px' }}>{loadError}</p>
          <button type="button" className="btn primary" onClick={() => { setLoadError(null); setView('list'); }}>Back to templates</button>
        </div>
      </div>
    );
  }

  const notice = banner && (
    <div
      role={banner.type === 'error' ? 'alert' : 'status'}
      className={`listmsg tp-msg ${banner.type === 'error' ? 'bad' : ''}`}
    >
      {banner.type === 'success' ? <CheckCircle2 className="w-4 h-4" style={{ flex: 'none' }} /> : <AlertCircle className="w-4 h-4" style={{ flex: 'none' }} />}
      <span>{banner.text}</span>
      <button type="button" className="ghost" onClick={() => setBanner(null)} aria-label="Dismiss message">
        <X className="w-4 h-4" />
      </button>
    </div>
  );

  return (
    <>
      {view === 'list' ? (
          <TemplateList
            reloadKey={listKey}
            onSelect={(row) => { void openRow(row); }}
            onNew={readOnly ? undefined : () => { openBlank(); setUsageInfo(null); setBanner(null); setView('edit'); }}
          />
      ) : (
      <div className="tp-wrap tp-single">
        <div className="tp-right">
        <button type="button" className="linkbtn tp-back" onClick={backToList}>← All templates</button>
        <TemplateEditor
          key={editorKey}
          readOnly={readOnly}
          notice={notice}
          draft={draft}
          isNew={isNew}
          dirty={dirty}
          saving={saving}
          validation={validation}
          showErrors={showErrors}
          serverErrors={serverBasic}
          usage={usage}
          errorJump={errorJump}
          onBasicChange={handleBasicChange}
          onScan={() => setIsScanOpen(true)}
          onPartNoBlur={() => { void handlePartNoBlur(); }}
          onSave={() => { void handleSave(); }}
          onAddItem={handleAdd}
          onLoadStandard={handleLoadStandard}
          onItemChange={(uid, patch) => {
            clearServerItemErrors(uid);
            patchItems((items) => items.map((i) => (i._uid === uid ? { ...i, ...patch } : i)));
          }}
          onItemKind={(uid, kind: Exclude<CheckKind, 'other'>) => {
            clearServerItemErrors(uid);
            patchItems((items) => items.map((i) => (i._uid === uid ? applyKind(i, kind) : i)));
          }}
          onItemMove={(uid, dir) => patchItems((items) => moveWithinSection(items, uid, dir))}
          onItemDuplicate={handleDuplicate}
          onItemDelete={(uid) => setDeleteUid(uid)}
        />
        </div>
      </div>
      )}

      {/* Dialogs */}
      {pendingDiscard && (
        <ConfirmDialog
          title="Discard unsaved changes?"
          confirmLabel="Discard changes"
          danger
          onCancel={() => setPendingDiscard(null)}
          onConfirm={() => { const run = pendingDiscard; setPendingDiscard(null); run(); }}
        >
          <p>You have edits that are not saved. If you leave now, they will be lost.</p>
        </ConfirmDialog>
      )}

      {itemToDelete && (
        <ConfirmDialog
          title={`Delete "${itemToDelete.control_item_name || 'this row'}"?`}
          confirmLabel="Delete"
          danger
          onCancel={() => setDeleteUid(null)}
          onConfirm={() => { patchItems((items) => items.filter((i) => i._uid !== deleteUid)); setDeleteUid(null); }}
        >
          <p>The row is removed when you save. Until then you can leave without saving to keep it.</p>
          {itemToDelete.item_id != null && (
            <p>If inspection values have already been recorded for this row, the server will refuse to delete it so that history is never lost.</p>
          )}
        </ConfirmDialog>
      )}

      {isScanOpen && (
        <TFTScannerModal
          isOpen
          onClose={() => setIsScanOpen(false)}
          onResolved={() => setIsScanOpen(false)}
          scanAsPartNumber
          onUnregisteredCode={(code) => { void handlePartScanned(code); }}
        />
      )}
    </>
  );
};

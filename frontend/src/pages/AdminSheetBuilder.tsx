import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import type { InspectionBatch, SheetTemplate } from '../types';
import { createSheet, fetchBatches, fetchSheets, updateSheet, type ApiError } from '../api';
import { registerNavGuard } from '../lib/navGuard';
import { TFTScannerModal } from '../components/TFTScannerModal';
import { TemplateList } from '../components/templates/TemplateList';
import { TemplateEditor } from '../components/templates/TemplateEditor';
import { ConfirmDialog } from '../components/templates/ui';
import '../admin/templates.css';
import {
  applyKind, blankTemplate, createItem, duplicateItem, generateSheetId, mapServerErrors, moveWithinSection, standardItems,
  snapshot, toDraft, toPayload, validate, withServerErrors,
  type CheckKind, type DraftItem, type DraftTemplate, type FieldErrors, type Section, type ServerErrors,
} from '../components/templates/templateModel';

type Banner = { type: 'success' | 'error'; text: string; kind?: 'validation' } | null;

/**
 * Admin → Templates.
 *
 * Talks only to GET/POST/PUT /api/admin/sheets and GET /api/batches. After every save the list is
 * re-read from the server, so what is on screen is what was stored. Rows are sent with their
 * item_id, so the server updates them in place and recorded inspection values stay attached.
 */
interface AdminSheetBuilderProps {
  /** View only (Super Admin): no New template, no editing, no saving. */
  readOnly?: boolean;
}

export const AdminSheetBuilder: React.FC<AdminSheetBuilderProps> = ({ readOnly = false }) => {
  const [sheets, setSheets] = useState<SheetTemplate[]>([]);
  const [batches, setBatches] = useState<InspectionBatch[] | null>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState('');
  const [isNew, setIsNew] = useState(false);
  /** The page shows the table of all templates, or one template's sheet (with a back link). */
  const [view, setView] = useState<'list' | 'edit'>('list');
  const [editorKey, setEditorKey] = useState(0);
  const [draft, setDraft] = useState<DraftTemplate>(blankTemplate());
  const [baseline, setBaseline] = useState<string>(snapshot(blankTemplate()));
  // Latest list of templates, readable inside callbacks without making them change identity.
  const sheetsRef = useRef<SheetTemplate[]>([]);
  sheetsRef.current = sheets;
  // What a brand-new template looked like when it was opened (part number empty). Used to tell
  // whether the admin has filled in anything besides the part number.
  const pristineNew = useRef('');

  const findByPartNo = (partNo: string) => {
    const p = partNo.trim().toLowerCase();
    return p ? sheetsRef.current.find((s) => (s.part_no || '').trim().toLowerCase() === p) : undefined;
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

  // Batches that use the open template (informational: saving keeps what was recorded on them).
  const usage = useMemo(() => {
    if (isNew || batches === null) return null;
    const mine = batches.filter((b) => b.sheet_id === draft.sheet_id);
    return { total: mine.length, inspected: mine.filter((b) => b.status !== 'CREATED_PENDING_OPERATOR').length };
  }, [batches, draft.sheet_id, isNew]);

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
    d.part_no = partNo;
    // The Sheet ID is always random. It is not derived from the part number.
    d.sheet_id = generateSheetId(sheetsRef.current.map((s) => s.sheet_id));
    pristineNew.current = snapshot({ ...d, part_no: '' });
    setBaseline(snapshot(blankTemplate()));
    setDraft(d);
    setSelectedId('');
    setIsNew(true);
    setShowErrors(false);
    setServerErrors(null);
    setEditorKey((k) => k + 1);
  }, []);

  /** Loads templates and batches from the server. `selectId` opens that template afterwards. */
  const load = useCallback(async (selectId?: string) => {
    const [list, bs] = await Promise.all([
      fetchSheets(),
      fetchBatches().catch(() => null),
    ]);
    const sorted = list || [];
    setSheets(sorted);
    setBatches(bs);
    const target = sorted.find((s) => s.sheet_id === selectId);
    if (target) open(target);
    return sorted;
  }, [open]);

  useEffect(() => {
    (async () => {
      try {
        setLoading(true);
        setLoadError(null);
        await load();
      } catch (err: any) {
        setLoadError(err?.message || 'Could not load templates.');
      } finally {
        setLoading(false);
      }
    })();
  }, [load, open, openBlank]);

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
  const handlePartNoBlur = () => {
    if (!isNew) return;
    const existing = findByPartNo(draft.part_no);
    if (!existing) return;
    const untouched = snapshot({ ...draft, part_no: '' }) === pristineNew.current;
    const reuse = () => {
      open(existing);
      setBanner({ type: 'success', text: `Part number ${draft.part_no.trim()} already has a template. Opened it.` });
    };
    if (untouched) reuse();
    else setPendingDiscard((prev) => prev ?? reuse);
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
            sent = { ...sent, sheet_id: generateSheetId(sheetsRef.current.map((s) => s.sheet_id)) };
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

  const handleSave = () => {
    if (readOnly) return;
    setShowErrors(true);
    if (clientValidation.total > 0) {
      setBanner({ type: 'error', kind: 'validation', text: 'Some fields need attention. Fix the highlighted items before saving.' });
      return;
    }
    // One template per part number: stop before the server has to refuse it.
    const duplicate = isNew ? findByPartNo(draft.part_no) : undefined;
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
  const handlePartScanned = (code: string) => {
    const part = code.trim();
    const existing = sheets.find((s) => (s.part_no || '').trim().toLowerCase() === part.toLowerCase());
    guard(() => {
      setView('edit');
      if (existing) {
        open(existing);
        setBanner({ type: 'success', text: `Opened the existing template for part number ${part}.` });
      } else {
        openBlank(part);
        setBanner({ type: 'success', text: `Part number ${part} added to a new template. Complete it and save.` });
      }
    });
  };

  /** Back to the table. The open draft is dropped so nothing counts as unsaved. */
  const backToList = () => guard(() => {
    const d = blankTemplate();
    setDraft(d);
    setBaseline(snapshot(d));
    setSelectedId('');
    setIsNew(false);
    setShowErrors(false);
    setServerErrors(null);
    setBanner(null);
    setView('list');
  });

  // ── Render ───────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="sv-page">
        <div className="adm-loading" role="status">
          <div className="adm-spin" />
          Loading templates...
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
          <button type="button" className="btn primary" onClick={() => window.location.reload()}>Try again</button>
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
            sheets={sheets}
            batches={batches}
            onSelect={(id) => {
              const s = sheets.find((x) => x.sheet_id === id);
              if (s) { open(s); setBanner(null); setView('edit'); }
            }}
            onNew={readOnly ? undefined : () => { openBlank(); setBanner(null); setView('edit'); }}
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
          onPartNoBlur={handlePartNoBlur}
          onSave={handleSave}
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
          onUnregisteredCode={handlePartScanned}
        />
      )}
    </>
  );
};

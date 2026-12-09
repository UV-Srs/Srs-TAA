import React, { useMemo, useState } from 'react';
import type { SheetTemplate } from '../../types';

interface TemplateListProps {
  sheets: SheetTemplate[];
  selectedId: string;
  isNewSelected: boolean;
  newTitle: string;
  onSelect: (sheetId: string) => void;
  onNew: () => void;
}

/** Left column of Admin > Templates (reference .tp-list / .tp-item). */
export const TemplateList: React.FC<TemplateListProps> = ({ sheets, selectedId, isNewSelected, newTitle, onSelect, onNew }) => {
  const [q, setQ] = useState('');

  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return sheets;
    return sheets.filter((s) =>
      [s.document_title, s.part_no, s.part_name, s.sheet_id].some((v) => (v || '').toLowerCase().includes(t)),
    );
  }, [sheets, q]);

  return (
    <aside className="tp-list" aria-label="Templates">
      <div className="tp-lh">
        <h2>Templates</h2>
        <button type="button" className="btn primary" onClick={onNew}>+ New</button>
      </div>
      <p className="sub tp-desc">Define what operators check, what supervisors verify, and the rules that apply.</p>

      <input
        type="search"
        className="search mono"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search part no. or name"
        aria-label="Search templates"
        autoComplete="off"
      />

      {isNewSelected && (
        <div className="tp-item on">
          <span className="tp-top">
            <b>{newTitle || 'New template'}</b>
            <span className="pill info sm">Unsaved</span>
          </span>
          <span className="tp-meta">Not saved yet</span>
        </div>
      )}

      {/* Every template is listed; the column scrolls (no pages). */}
      {filtered.map((s) => {
        const items = s.control_items || [];
        const sup = items.filter((i) => i.assigned_role === 'supervisor').length;
        const op = items.length - sup;
        const on = !isNewSelected && s.sheet_id === selectedId;
        return (
          <button
            key={s.sheet_id}
            type="button"
            className={`tp-item ${on ? 'on' : ''}`}
            onClick={() => onSelect(s.sheet_id)}
            aria-current={on ? 'true' : undefined}
          >
            <b>{s.document_title || s.part_name || s.sheet_id}</b>
            <span className="mono">{s.part_no || 'No part number'} · {s.sheet_id}</span>
            <span className="tp-meta">
              {op} operator check{op === 1 ? '' : 's'} · {sup} supervisor dimension{sup === 1 ? '' : 's'}
            </span>
          </button>
        );
      })}

      {sheets.length === 0 && !isNewSelected && (
        <p className="sub tp-none">No templates yet. Create the first one with + New.</p>
      )}
      {sheets.length > 0 && filtered.length === 0 && (
        <p className="sub tp-none">No templates match “{q}”.</p>
      )}
    </aside>
  );
};

import React, { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import type { InspectionBatch, SheetTemplate } from '../../types';
import { Pager, usePagination } from '../Pager';
import { fmtDateIST } from '../../lib/time';

interface TemplateListProps {
  sheets: SheetTemplate[];
  /** Lots, used to show how many lots use each template (null: could not be loaded). */
  batches: InspectionBatch[] | null;
  onSelect: (sheetId: string) => void;
  /** "New template". Not given in view-only mode (Super Admin). */
  onNew?: () => void;
}

/** Admin > Templates: a table of every template. Clicking a row opens its sheet. */
export const TemplateList: React.FC<TemplateListProps> = ({ sheets, batches, onSelect, onNew }) => {
  const [q, setQ] = useState('');

  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return sheets;
    return sheets.filter((s) =>
      [s.document_title, s.part_no, s.part_name, s.sheet_id, s.customer_name, s.created_by_name].some((v) => (v || '').toLowerCase().includes(t)),
    );
  }, [sheets, q]);

  const lotCount = useMemo(() => {
    const m = new Map<string, number>();
    (batches || []).forEach((b) => m.set(b.sheet_id, (m.get(b.sheet_id) || 0) + 1));
    return m;
  }, [batches]);

  const pg = usePagination(filtered, q);

  return (
    <div className="sv-page tp-listpage">
      <div className="sv-hello">
        <div>
          <h2>Templates</h2>
          <p className="sub">Define what operators check, what supervisors verify, and the rules that apply.</p>
        </div>
        {onNew && (
          <div className="rowbtns">
            <button type="button" className="btn primary" onClick={onNew}>
              <Plus className="w-4 h-4" aria-hidden="true" /> New template
            </button>
          </div>
        )}
      </div>

      <div className="sv-tools">
        <input
          type="search"
          className="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search name, part no., customer or creator"
          aria-label="Search templates"
          autoComplete="off"
        />
      </div>

      <div className="sv-card flush">
        <table className="vt sv-table ctable">
          <thead>
            <tr>
              <th>Template</th>
              <th>Part no.</th>
              <th>Customer</th>
              <th className="n">Operator checks</th>
              <th className="n">Supervisor dimensions</th>
              <th className="n">Lots</th>
              <th>Created by</th>
              <th>Created</th>
            </tr>
          </thead>
          <tbody>
            {sheets.length === 0 && (
              <tr><td colSpan={8} className="sub" style={{ padding: 22 }}>{onNew ? 'No templates yet. Create the first one with New template.' : 'No templates yet.'}</td></tr>
            )}
            {sheets.length > 0 && filtered.length === 0 && (
              <tr><td colSpan={8} className="sub" style={{ padding: 22 }}>No templates match “{q}”.</td></tr>
            )}
            {pg.pageItems.map((s) => {
              const items = s.control_items || [];
              const sup = items.filter((i) => i.assigned_role === 'supervisor').length;
              const op = items.length - sup;
              return (
                <tr
                  key={s.sheet_id}
                  className="click"
                  tabIndex={0}
                  onClick={() => onSelect(s.sheet_id)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(s.sheet_id); } }}
                >
                  <td className="ct-h">
                    <b>{s.document_title || s.part_name || s.sheet_id}</b>
                    <div className="sub mono">{s.sheet_id}</div>
                  </td>
                  <td data-label="Part no.">
                    <span className="mono">{s.part_no || '—'}</span>
                    {s.part_name && <div className="sub">{s.part_name}</div>}
                  </td>
                  <td data-label="Customer">{s.customer_name || '—'}</td>
                  <td className="n" data-label="Operator checks">{op}</td>
                  <td className="n" data-label="Supervisor dimensions">{sup}</td>
                  <td className="n" data-label="Lots">{batches ? lotCount.get(s.sheet_id) || 0 : '—'}</td>
                  <td data-label="Created by">{s.created_by_name || <span className="sub">—</span>}</td>
                  <td className="sub" data-label="Created">{s.created_at ? fmtDateIST(s.created_at) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <Pager page={pg.page} pages={pg.pages} total={pg.total} from={pg.from} to={pg.to} onPage={pg.setPage} />
      </div>
    </div>
  );
};

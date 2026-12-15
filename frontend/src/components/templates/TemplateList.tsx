import { openIfNotSelecting } from '../../lib/selection';
import React, { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { fetchSheetList, type SheetListRow } from '../../api';
import { Pager, PAGE_SIZE } from '../Pager';
import { useLiveFetch } from '../useLiveFetch';
import { fmtDateIST } from '../../lib/time';

interface TemplateListProps {
  /** Open a template (its row is passed so the editor can show how many lots use it). */
  onSelect: (row: SheetListRow) => void;
  /** "New template". Not given in view-only mode (Super Admin). */
  onNew?: () => void;
  /** Changes after a template is saved: reload the page. */
  reloadKey?: number;
}

/**
 * Admin > Templates: a table of every template, one page at a time from GET /api/admin/sheet-list
 * (searched on the server; each row carries its counts, not its check rows). Clicking a row opens its sheet.
 */
export const TemplateList: React.FC<TemplateListProps> = ({ onSelect, onNew, reloadKey = 0 }) => {
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  useEffect(() => { const t = window.setTimeout(() => setQ(query), 300); return () => window.clearTimeout(t); }, [query]);
  useEffect(() => { setPage(1); }, [q]);

  const { data, loading, error } = useLiveFetch(() => fetchSheetList(page, PAGE_SIZE, q), `${page}|${q}|${reloadKey}`);
  const rows = data?.items ?? [];
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  useEffect(() => { if (data && page > pages) setPage(pages); }, [data, page, pages]);
  const cur = Math.min(page, pages);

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
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search name, part no., customer or creator"
          aria-label="Search templates"
          autoComplete="off"
        />
      </div>

      {error && <div className="errmsg">{error}</div>}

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
            {loading && !data && (
              <tr><td colSpan={8} className="sub" style={{ padding: 22 }}>Loading templates…</td></tr>
            )}
            {data && rows.length === 0 && !q.trim() && (
              <tr><td colSpan={8} className="sub" style={{ padding: 22 }}>{onNew ? 'No templates yet. Create the first one with New template.' : 'No templates yet.'}</td></tr>
            )}
            {data && rows.length === 0 && q.trim() && (
              <tr><td colSpan={8} className="sub" style={{ padding: 22 }}>No templates match “{q}”.</td></tr>
            )}
            {rows.map((s) => (
              <tr
                key={s.sheet_id}
                className="click"
                tabIndex={0}
                onClick={openIfNotSelecting(() => onSelect(s))}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(s); } }}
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
                <td className="n" data-label="Operator checks">{s.operator_checks}</td>
                <td className="n" data-label="Supervisor dimensions">{s.supervisor_dimensions}</td>
                <td className="n" data-label="Lots">{s.lots}</td>
                <td data-label="Created by">{s.created_by_name || <span className="sub">—</span>}</td>
                <td className="sub" data-label="Created">{s.created_at ? fmtDateIST(s.created_at) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <Pager
          page={cur} pages={pages} total={total}
          from={total === 0 ? 0 : (cur - 1) * PAGE_SIZE + 1} to={Math.min(total, cur * PAGE_SIZE)}
          onPage={setPage}
        />
      </div>
    </div>
  );
};

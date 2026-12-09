import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest, getCsvExportUrl, downloadCsvReport, handleReportDownloadClick } from '../api';
import { onBatchCreated, onBatchUpdated, onCellUpdated, onSheetUpdated } from '../liveSync';
import type { Lot, ProtoStatus, Workspace } from '../supervisor/data/types';
import { lotTs } from '../supervisor/logic/rules';
import { protoTime, shortName, shortTime } from '../supervisor/logic/format';
import '../admin/lots.css';
import { Pager, usePagination } from '../components/Pager';
import { Plus } from 'lucide-react';

/**
 * Admin Lots page, as the reference design's admLots(): every lot in one table with search
 * (barcode or name), part number and status filters. Tapping a row opens that lot.
 * Data: /api/supervisor/workspace (read-only), refreshed live.
 */
interface AdminLotsProps {
  onOpenLot: (batchId: number) => void;
  /** "+ New lot" next to Download CSV: opens the create-lot dialog. */
  onNewLot?: () => void;
}

const ST_LBL: Record<ProtoStatus, string> = { registered: 'New', operator: 'Inspecting', supervisor: 'With supervisor', onhold: 'On hold', completed: 'Completed' };
const ST_CLS: Record<ProtoStatus, string> = { registered: 'neutral', operator: 'info', supervisor: 'warn', onhold: 'warn', completed: 'ok' };

export const AdminLots: React.FC<AdminLotsProps> = ({ onOpenLot, onNewLot }) => {
  const [ws, setWs] = useState<Workspace | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [part, setPart] = useState('');
  const [stat, setStat] = useState<'' | ProtoStatus>('');
  const seq = useRef(0);

  const load = async (silent = false) => {
    const my = ++seq.current;
    try {
      if (!silent) { setIsLoading(true); setErr(null); }
      const data = await apiRequest<Workspace>('/api/supervisor/workspace');
      if (my === seq.current) setWs(data);
    } catch (e: any) {
      if (!silent && my === seq.current) setErr(e?.message || 'Could not load the lots.');
    } finally {
      if (!silent && my === seq.current) setIsLoading(false);
    }
  };

  useEffect(() => {
    load();
    let timer: number | undefined;
    const soon = () => { window.clearTimeout(timer); timer = window.setTimeout(() => load(true), 600); };
    const unsubs = [onBatchCreated(soon), onBatchUpdated(soon), onCellUpdated(soon), onSheetUpdated(soon)];
    const poll = window.setInterval(() => { if (!document.hidden) load(true); }, 30000);
    return () => { window.clearTimeout(timer); window.clearInterval(poll); unsubs.forEach((u) => u()); };
  }, []);

  const tplOf = (l: Lot) => ws?.templates[l.sheetId]?.sheet;
  const parts = useMemo(
    () => [...new Set((ws?.lots ?? []).map((l) => ws?.templates[l.sheetId]?.sheet.part || '').filter(Boolean))],
    [ws],
  );

  const list = useMemo(() => {
    const qq = q.trim().toUpperCase();
    let l = (ws?.lots ?? []).slice();
    if (stat) l = l.filter((x) => x.status === stat);
    if (part) l = l.filter((x) => tplOf(x)?.part === part);
    if (qq) l = l.filter((x) => x.code.toUpperCase().includes(qq) || x.name.toUpperCase().includes(qq));
    return l.sort((a, b) => lotTs(b) - lotTs(a));
  }, [ws, q, part, stat]);
  const pg = usePagination(list, `${q}|${part}|${stat}`);

  const ngOf = (l: Lot) => l.parts.filter((p) => p && p.r === 'NG').length;
  const opName = (l: Lot) => shortName((l.op?.by ?? l.opBy)?.name) || '—';
  const supName = (l: Lot) => shortName((l.sup?.by ?? l.lockBy)?.name) || '—';
  const updated = (l: Lot) => shortTime(protoTime(l.sup?.at || l.op?.at || l.date));

  return (
    <div className="sv-page adm-lotspage">
      <div className="sv-hello">
        <h2>Lots</h2>
        <div className="rowbtns">
          {/* Existing admin function (all inspection records as CSV); not in the reference page */}
          <a
            href={getCsvExportUrl()}
            download="ai-smart-scan-records.csv"
            onClick={(e) => handleReportDownloadClick(e, downloadCsvReport)}
            className="btn"
          >
            Download CSV
          </a>
          {onNewLot && (
            <button type="button" className="btn primary" onClick={onNewLot}>
              <Plus className="w-4 h-4" />
              New Lot
            </button>
          )}
        </div>
      </div>

      <div className="sv-tools">
        <input
          className="mono search"
          placeholder="Search or scan barcode"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              const hit = (ws?.lots ?? []).find((l) => l.code.toUpperCase() === q.trim().toUpperCase());
              if (hit) onOpenLot(hit.id);
            }
          }}
          autoComplete="off"
          aria-label="Search lots by barcode"
        />
        <select value={part} onChange={(e) => setPart(e.target.value)} aria-label="Filter by part number">
          <option value="">All part numbers</option>
          {parts.map((pn) => <option key={pn} value={pn}>{pn}</option>)}
        </select>
        <select value={stat} onChange={(e) => setStat(e.target.value as '' | ProtoStatus)} aria-label="Filter by status">
          <option value="">All statuses</option>
          {(Object.keys(ST_LBL) as ProtoStatus[]).map((k) => <option key={k} value={k}>{ST_LBL[k]}</option>)}
        </select>
      </div>

      {err && <div className="errmsg">{err}</div>}

      <div className="sv-card flush">
        <table className="vt sv-table ctable">
          <thead>
            <tr>
              <th>Lot barcode</th>
              <th>Part no.</th>
              <th>Operator</th>
              <th>Supervisor</th>
              <th className="n">Parts</th>
              <th className="n">Bad</th>
              <th>Status</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr><td colSpan={8} className="sub" style={{ padding: 22, textAlign: 'center' }}>Loading lots…</td></tr>
            ) : list.length === 0 ? (
              <tr>
                <td colSpan={8} className="sub" style={{ padding: 22, textAlign: 'center' }}>
                  {q.trim() ? `No lot matches “${q.trim().toUpperCase()}”.` : (ws?.lots.length ? 'No lots with this status.' : 'No lots yet.')}
                </td>
              </tr>
            ) : (
              pg.pageItems.map((x) => (
                <tr key={x.id} className="click" onClick={() => onOpenLot(x.id)}>
                  <td className="ct-h"><span className="mono">{x.code}</span><div className="sub">{x.name}</div></td>
                  <td data-label="Part no."><span className="mono">{tplOf(x)?.part || '—'}</span><div className="sub">{tplOf(x)?.partName || ''}</div></td>
                  <td data-label="Operator">{opName(x)}</td>
                  <td data-label="Supervisor">{supName(x)}</td>
                  <td className="n" data-label="Parts">{x.qty}</td>
                  <td className="n" data-label="Bad">{x.status === 'registered' ? '—' : ngOf(x)}</td>
                  <td data-label="Status">
                    <span className={`pill ${ST_CLS[x.status]}`}>{ST_LBL[x.status]}</span>
                    {x.rev > 1 && <> <span className="pill neutral sm">Rev {x.rev}</span></>}
                    {x.returnNote && x.status === 'supervisor' && <div><span className="pill ng sm">Reopened</span></div>}
                  </td>
                  <td className="sub" data-label="Updated">{updated(x)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        <Pager page={pg.page} pages={pg.pages} total={pg.total} from={pg.from} to={pg.to} onPage={pg.setPage} />
      </div>
      <p className="sub" style={{ marginTop: 8 }}>Tap a lot to open its checksheet and report.</p>
    </div>
  );
};

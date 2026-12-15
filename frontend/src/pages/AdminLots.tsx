import React, { useState } from 'react';
import { openIfNotSelecting } from '../lib/selection';
import { getCsvExportUrl, downloadCsvReport, handleReportDownloadClick, findLotByCode, type LotRow, type LotStatus } from '../api';
import { protoTime, shortName, shortTime } from '../supervisor/logic/format';
import '../admin/lots.css';
import { Pager, LOTS_PAGE_SIZE } from '../components/Pager';
import { useServerLots } from '../components/useServerLots';
import { Download, Plus } from 'lucide-react';

/**
 * Admin Lots page, as the reference design's admLots(): every lot in one table with search
 * (barcode or name), part number and status filters. Tapping a row opens that lot.
 * Data: GET /api/lots, one page at a time (filtered, searched and sorted on the server), refreshed live.
 */
interface AdminLotsProps {
  onOpenLot: (batchId: number) => void;
  /** "+ New lot" next to Download CSV: opens the create-lot dialog. */
  onNewLot?: () => void;
}

const ST_LBL: Record<LotStatus, string> = { registered: 'New', operator: 'Inspecting', supervisor: 'With supervisor', onhold: 'On hold', completed: 'Completed' };
const ST_CLS: Record<LotStatus, string> = { registered: 'neutral', operator: 'info', supervisor: 'warn', onhold: 'warn', completed: 'ok' };

export const AdminLots: React.FC<AdminLotsProps> = ({ onOpenLot, onNewLot }) => {
  const [q, setQ] = useState('');
  const [part, setPart] = useState('');
  const [stat, setStat] = useState<'' | LotStatus>('');

  const { data, rows, loading, error, pager } = useServerLots({ q, part, status: stat, sort: 'updated' }, LOTS_PAGE_SIZE);
  const parts = data?.part_numbers ?? [];

  const opName = (l: LotRow) => shortName(l.operator) || '—';
  const supName = (l: LotRow) => shortName(l.supervisor) || '—';
  // Latest change to the lot, or when it was created; the table is sorted by this, newest first.
  const updated = (l: LotRow) => shortTime(protoTime(l.updated_at || l.date));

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
            <Download className="w-4 h-4" /> Download CSV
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
          onKeyDown={async (e) => {
            if (e.key === 'Enter') {
              const hit = await findLotByCode(q).catch(() => null);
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
        <select value={stat} onChange={(e) => setStat(e.target.value as '' | LotStatus)} aria-label="Filter by status">
          <option value="">All statuses</option>
          {(Object.keys(ST_LBL) as LotStatus[]).map((k) => <option key={k} value={k}>{ST_LBL[k]}</option>)}
        </select>
      </div>

      {error && <div className="errmsg">{error}</div>}

      <div className="sv-card flush">
        <table className="vt sv-table ctable">
          <thead>
            <tr>
              <th>Lot barcode</th>
              <th>Part no.</th>
              <th>Operator</th>
              <th>Supervisor</th>
              <th className="n">Part items</th>
              <th className="n">Bad</th>
              <th>Status</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {loading && !data ? (
              <tr><td colSpan={8} className="sub" style={{ padding: 22, textAlign: 'center' }}>Loading lots…</td></tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="sub" style={{ padding: 22, textAlign: 'center' }}>
                  {q.trim() ? `No lot matches “${q.trim().toUpperCase()}”.` : (data?.total_all ? 'No lots with this status.' : 'No lots yet.')}
                </td>
              </tr>
            ) : (
              rows.map((x) => (
                <tr key={x.id} className="click" onClick={openIfNotSelecting(() => onOpenLot(x.id))}>
                  <td className="ct-h"><span className="mono">{x.code}</span><div className="sub">{x.name}</div></td>
                  <td data-label="Part no."><span className="mono">{x.part_no || '—'}</span><div className="sub">{x.part_name || ''}</div></td>
                  <td data-label="Operator">{opName(x)}</td>
                  <td data-label="Supervisor">{supName(x)}</td>
                  <td className="n" data-label="Part items">{x.qty}</td>
                  <td className="n" data-label="Bad">{x.status === 'registered' ? '—' : x.operator_ng}</td>
                  <td data-label="Status">
                    <span className={`pill ${ST_CLS[x.status]}`}>{ST_LBL[x.status]}</span>
                    {x.rev > 1 && <> <span className="pill neutral sm">Rev {x.rev}</span></>}
                    {x.reopened && <div><span className="pill ng sm">Reopened</span></div>}
                  </td>
                  <td className="sub" data-label="Updated">{updated(x)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        <Pager {...pager} />
      </div>
    </div>
  );
};

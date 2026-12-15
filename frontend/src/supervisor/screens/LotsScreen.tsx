import { openIfNotSelecting } from '../../lib/selection';
import React from 'react';
import { supervisorService, type Lot, type Workspace } from '../data';
import { protoTime, shortName, shortTime, waitTxt } from '../logic/format';
import { REVIEWABLE_STATUSES, nSamples, stats, svProgress, svStatusOf } from '../logic/rules';
import type { SupervisorController } from '../hooks/useSupervisorController';
import { Pager, PAGE_SIZE } from '../../components/Pager';
import { useLiveFetch } from '../../components/useLiveFetch';

/**
 * Prototype svLots(). One page at a time from GET /api/supervisor/lots: the server filters (dashboard card,
 * operator, search), sorts (new and pending first, oldest at the top; completed newest first) and pages; the
 * page's lots arrive in full, so each row is still worked out here with the usual rules.
 */
export const LotsScreen: React.FC<{ ws: Workspace; c: SupervisorController }> = ({ c }) => {
  const [page, setPage] = React.useState(1);
  // Search is sent 300 ms after typing stops.
  const [q, setQ] = React.useState(c.supQ);
  React.useEffect(() => { const t = window.setTimeout(() => setQ(c.supQ), 300); return () => window.clearTimeout(t); }, [c.supQ]);
  const filterKey = `${q}|${c.svPre}|${c.svOp}`;
  React.useEffect(() => { setPage(1); }, [filterKey]);
  const { data } = useLiveFetch(
    () => supervisorService.listLots({ page, page_size: PAGE_SIZE, pre: c.svPre, operator_id: c.svOp, q }),
    `${filterKey}|${page}`,
  );
  const pageWs = data;
  const rows = data?.lots ?? [];
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  React.useEffect(() => { if (data && page > pages) setPage(pages); }, [data, page, pages]);
  const cur = Math.min(page, pages);
  const operators = data?.operators ?? [];
  const qShown = c.supQ.trim().toUpperCase();

  return (
    <div className="sv-page">
      <div className="sv-hello"><h2>Lots</h2></div>
      <div className="sv-tools">
        <input
          id="supq"
          className="mono search"
          placeholder="Search or scan barcode"
          value={c.supQ}
          onChange={(e) => c.setSupQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void c.openFromSearch();
            }
          }}
          autoComplete="off"
          aria-label="Search lots by barcode"
        />
        <select id="svop" aria-label="Filter by operator" value={c.svOp} onChange={(e) => c.setSvOp(e.target.value)}>
          <option value="">All operators</option>
          {operators.map((u) => <option key={u.id} value={String(u.id)}>{shortName(u.name)}</option>)}
        </select>
      </div>
      {c.svPre && (
        <div className="prefilter">
          Showing {c.svPre === 'returned' ? 'lots reopened by admin' : c.svPre === 'onhold' ? 'lots on hold' : 'lots with out-of-spec readings'}{' '}
          <button className="linkbtn" onClick={c.svclearpre}>Show all lots</button>
        </div>
      )}
      {c.supMsg && <div className="listmsg" style={{ margin: '0 0 10px' }}>{c.supMsg}</div>}
      <div className="sv-card flush">
        <table className="vt sv-table">
          <thead>
            <tr>
              <th>Lot barcode</th><th>Operator</th><th className="n">Part items</th><th className="n">Bad</th>
              <th>Review</th><th>Submitted / saved</th><th>Status</th>
            </tr>
          </thead>
          <tbody id="convlist">
            {!pageWs ? (
              <tr><td colSpan={7} className="sub" style={{ padding: 22, textAlign: 'center' }}>Loading lots…</td></tr>
            ) : !rows.length ? (
              <tr>
                <td colSpan={7} className="sub" style={{ padding: 22, textAlign: 'center' }}>
                  {qShown ? `No lot matches “${qShown}”.` : 'No lots with this status.'}
                </td>
              </tr>
            ) : rows.map((x) => <LotRow key={x.id} ws={pageWs} x={x} onOpen={() => void c.openFromList(x)} />)}
          </tbody>
        </table>
        <Pager
          page={cur} pages={pages} total={total}
          from={total === 0 ? 0 : (cur - 1) * PAGE_SIZE + 1} to={Math.min(total, cur * PAGE_SIZE)}
          onPage={setPage}
        />
      </div>
      <p className="sub" style={{ marginTop: 8 }}>New and pending lots first, oldest at the top. Tap a lot to open it.</p>
    </div>
  );
};

const LotRow: React.FC<{ ws: Workspace; x: Lot; onOpen: () => void }> = ({ ws, x, onOpen }) => {
  const ng = x.parts.filter((p) => p && p.r === 'NG').length;
  const stt = svStatusOf(x);
  const pr = svProgress(ws, x);
  const ss = stats(ws, x);
  const reviewable = REVIEWABLE_STATUSES.includes(x.status);
  const lockedByOther = !!x.lockBy && x.lockBy.id !== ws.me.id && reviewable;

  let review: React.ReactNode;
  if (reviewable) {
    review = <>{pr.dec}/{pr.bad} decided<br /><span className="sub">{pr.samp}/{nSamples(ws, x)} samples</span></>;
  } else {
    const v = ss.bad.length ? ['ng', 'Out of spec'] : ss.warn.length ? ['warn', 'Near limit'] : ['ok', 'In spec'];
    review = <><span className={`pill ${v[0]} sm`}>{v[1]}</span><br /><span className="sub">{x.rev > 1 ? `Revision ${x.rev}` : 'Final'}</span></>;
  }

  let when: React.ReactNode;
  if (x.status === 'onhold') when = <>{shortTime(protoTime(x.sup?.at))}<br /><span className="wait">Held part items open</span></>;
  else if (x.status !== 'completed') when = <>{shortTime(protoTime(x.op?.at))}<br /><span className="wait">{waitTxt(x.ts)}</span></>;
  else when = <>{shortTime(protoTime(x.sup?.at))}<br /><span className="sub">Saved</span></>;

  return (
    <tr className="click" onClick={openIfNotSelecting(onOpen)}>
      <td><span className="mono">{x.code}</span><div className="sub">{x.name}</div></td>
      <td data-label="Operator">{shortName(x.op?.by?.name)}</td>
      <td className="n" data-label="Part items">{x.qty}</td>
      <td className="n" data-label="Bad">{ng ? <span className="pill ng">{ng}</span> : '0'}</td>
      <td data-label="Review">{review}</td>
      <td data-label="Submitted / saved">{when}</td>
      <td data-label="Status">
        <span className={`pill ${stt === 'New' ? 'info' : stt === 'Completed' ? 'ok' : 'warn'}`}>{stt}</span>
        {x.status === 'supervisor' && x.returnNote && <div><span className="pill ng sm">Reopened by admin</span></div>}
        {lockedByOther && x.lockBy && <div className="sub">Being reviewed by {shortName(x.lockBy.name)}</div>}
      </td>
    </tr>
  );
};

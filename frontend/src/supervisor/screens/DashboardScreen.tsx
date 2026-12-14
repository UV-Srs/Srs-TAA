import React from 'react';
import { todayLabel } from '../../lib/time';
import type { SupervisorDashboard, Workspace } from '../data';
import { shortName, waitTxt } from '../logic/format';
import type { SvPre } from '../hooks/useSupervisorController';
import { ScanScreen } from './ScanScreen';
import { Pager, usePagination } from '../../components/Pager';

interface DashboardScreenProps {
  ws: Workspace;
  /** Dashboard numbers from GET /api/supervisor/dashboard (loaded by SupervisorApp, refreshed live). */
  summary: SupervisorDashboard | null;
  onGo: (v: 'pending' | Exclude<SvPre, ''>) => void;
  /** Look up and open the scanned lot; resolves with the error to show, or '' when it opened. */
  onScan: (code: string) => Promise<{ error: string }>;
  /** Confirmation after a lot was saved (e.g. "LOT-123 completed."). */
  msg?: string;
}

/** Prototype svDashboard(): greeting, scan bar, attention cards, operators now, your work / failed checks. */
export const DashboardScreen: React.FC<DashboardScreenProps> = ({ ws, summary, onGo, onScan, msg }) => {
  const me = shortName(ws.me.name);
  // Numbers come from the server (GET /api/supervisor/dashboard); no lot list is downloaded.
  const d = summary;
  const pendN = d?.waiting ?? 0;
  const onHold = d?.on_hold ?? 0;
  const retN = d?.reopened ?? 0;
  const oosN = d?.out_of_spec ?? 0;
  const ops = d?.operators ?? [];
  const opsPg = usePagination(ops);
  const top = d?.failed_checks ?? [];
  const mx = top.length ? top[0].count : 1;

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';

  return (
    <div className="sv-page">
      <div className="sv-hello">
        <h2>Good {greeting}, {me.split(' ')[0]}</h2>
        <span className="sub">{todayLabel()}</span>
      </div>

      {msg && <div className="listmsg" role="status" style={{ margin: "0 0 12px" }}>{msg}</div>}

      {/* Scanning lives here only (the left nav has no Scan item), as in the reference */}
      <ScanScreen onScan={onScan} />

      <div className="sv-label">Needs your attention</div>
      <div className="sv-att four">
        <button className={`att ${pendN ? 'warn' : ''}`} onClick={() => onGo('pending')}>
          <b>{pendN}</b><span>Lots waiting for review</span>
          <small>{pendN ? `Oldest ${waitTxt(d?.oldest_wait_ts ?? null).replace('waiting ', '')}` : 'All caught up'}</small>
        </button>
        <button className={`att ${onHold ? 'warn' : ''}`} onClick={() => onGo('onhold')}>
          <b>{onHold}</b><span>Lots on hold</span><small>Approve or reject held part items</small>
        </button>
        <button className={`att ${retN ? 'bad' : ''}`} onClick={() => onGo('returned')}>
          <b>{retN}</b><span>Reopened by admin</span><small>{retN ? 'Reason shown in the lot' : 'None'}</small>
        </button>
        <button className={`att ${oosN ? 'bad' : ''}`} onClick={() => onGo('oos')}>
          <b>{oosN}</b><span>Out-of-spec readings</span><small>{oosN ? 'Action needed before saving' : 'None'}</small>
        </button>
      </div>

      <div className="sv-label">Operators now <span className="live"><i></i>Live</span></div>
      <div className="sv-card">
        <table className="vt ctable">
          <thead>
            <tr>
              <th>Operator</th><th>Now inspecting</th><th>Progress</th>
              <th className="n">Lots today</th><th className="n">Part items today</th><th className="n">Bad today</th>
            </tr>
          </thead>
          <tbody>
            {opsPg.pageItems.map((o) => {
              const done = o.current?.done ?? 0;
              const total = o.current?.total ?? 0;
              const bad = o.bad_today;
              const n = o.name || '?';
              return (
                <tr key={o.id}>
                  <td className="ct-h"><span className="av">{n[0]}</span><b>{n}</b></td>
                  <td data-label="Now inspecting">{o.current ? <span className="mono">{o.current.code}</span> : <span className="sub">Idle</span>}</td>
                  <td data-label="Progress">
                    {o.current ? (
                      <><span className="pbar"><i style={{ width: `${total ? (done / total) * 100 : 0}%` }}></i></span> {done} / {total}</>
                    ) : '—'}
                  </td>
                  <td className="n" data-label="Lots today">{o.lots_today}</td>
                  <td className="n" data-label="Part items today">{o.items_today}</td>
                  <td className="n" data-label="Bad today">{bad ? <span className="pill ng">{bad}</span> : '0'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <Pager page={opsPg.page} pages={opsPg.pages} total={opsPg.total} from={opsPg.from} to={opsPg.to} onPage={opsPg.setPage} />
      </div>

      <div className="sv-two">
        <div className="sv-card">
          <h3>Your work today</h3>
          <div className="kpis k3">
            <div><b>{d?.reviewed_today ?? 0}</b><span>Lots reviewed</span></div>
            <div><b>{d?.readings_today ?? 0}</b><span>Readings entered</span></div>
            <div><b>{d?.reviewed_total ?? 0}</b><span>Reviewed in total</span></div>
          </div>
        </div>
        <div className="sv-card">
          <h3>Most failed checks</h3>
          {top.length ? top.map(({ id, name, count: n }) => (
            <div className="prob" key={id}>
              <span>{name ?? '—'}</span>
              <span className="bar"><i style={{ width: `${(n / mx) * 100}%` }}></i></span>
              <b>{n}</b>
            </div>
          )) : <p className="sub">No failed checks yet.</p>}
        </div>
      </div>
    </div>
  );
};

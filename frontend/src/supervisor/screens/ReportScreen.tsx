import React from 'react';
import { clearanceLabel } from '../../lib/terms';
import { Download } from 'lucide-react';
import { OOS_ACTIONS, type Lot, type Workspace } from '../data';
import { protoTime, shortName } from '../logic/format';
import { DEC, badIdx, checkValue, dimStatusSV, effAns, fmt, itemDecision, nSamples, paramsOf, spotsOf, st, stats, supChecksOf, supRejected, supSummary, templateOf } from '../logic/rules';
import type { SupervisorController } from '../hooks/useSupervisorController';
import { LotBar } from '../components/LotBar';

const PER = 30;

/** Prototype svReport(L, readOnly): the report preview (before Save) and the saved read-only report. */
export const ReportScreen: React.FC<{ ws: Workspace; c: SupervisorController; lot: Lot; readOnly: boolean }> = ({ ws, c, lot: L, readOnly }) => {
  const tpl = templateOf(ws, L);
  const ITEMS = tpl?.items ?? [];
  const GROUPS = tpl?.groups ?? [];
  const PARAMS = paramsOf(ws, L);
  const SUPCHECKS = supChecksOf(ws, L);
  const S = nSamples(ws, L);
  // Sample columns shown: the template's own, plus every other item the supervisor measured.
  const cols = (() => {
    const set = new Set<number>();
    [...PARAMS, ...SUPCHECKS].forEach((q) => { for (let j = 0; j < (q.base ?? q.samples.length); j++) set.add(j); });
    PARAMS.filter((q) => q.editable).forEach((q) => (L.dims[q.id] || []).forEach((v, j) => { if (v != null) set.add(j); }));
    SUPCHECKS.forEach((x) => x.samples.forEach((_, j) => { if (checkValue(L, x, j) != null) set.add(j); }));
    return [...set].sort((a, b) => a - b);
  })();
  const lastCol = cols.length ? cols[cols.length - 1] + 1 : 0;
  const ss = stats(ws, L);
  // Summary after the supervisor's review (decisions, items found bad, the supervisor's readings).
  const sum = supSummary(ws, L);
  const bad = badIdx(L);
  const cnt = { Approved: 0, 'On hold': 0, Rejected: 0 } as Record<string, number>;
  // Decisions on every bad item: the operator's bad items and good items the supervisor found bad.
  L.parts.forEach((_p, i) => { const d = itemDecision(L, i); if (d) cnt[d]++; });
  // parts has one entry per item of the lot (1..qty), as in the prototype.
  const nIt = L.parts.length;
  // Every bad part item the supervisor decided, and every check they changed: one row per check that was
  // changed from the operator's answer, or is still Not OK on a decided item (e.g. Conditionally OK with
  // no check changed), with the item's decision and the remark.
  const changes = L.parts.flatMap((p, k) => {
    if (!p) return [];
    const sup = effAns(L, k);
    const d = itemDecision(L, k);
    return ITEMS.flatMap((x) => {
      const opNo = p.r === 'NG' && p.ng.some((n) => n.id === x.id);
      const supNo = sup.has(x.id);
      if (supNo === opNo && !(d && supNo)) return [];
      return [{
        k, id: x.id, title: x.t, opNo, supNo,
        decision: d ? (d === 'Approved' ? 'Conditionally OK' : d) : 'Not decided',
        remark: L.cRemarks?.[String(k)]?.[x.id] ?? '',
      }];
    });
  });
  const foundBad = L.parts.filter((p, k) => p && p.r === 'OK' && supRejected(L, k)).length;
  const pages = Math.ceil(nIt / PER);
  const me = shortName(ws.me.name);
  const needOos = !!ss.bad.length && !L.oos && !readOnly;
  const lotDate = L.date ? new Date(L.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  // Right-hand columns for the supervisor's spot checks: one per spot check (the template's Rules set
  // how many), at least 3 as in the prototype, at most 10.
  const sps = spotsOf(L);
  const spCols = Array.from({ length: Math.min(Math.max(3, sps.length), 10) }, (_, j) => j);
  const spotOf = (j: number) => (sps[j] != null ? L.spot[String(sps[j])] : undefined);

  const blocks = Array.from({ length: pages }, (_, k) => {
    const idx: number[] = [];
    for (let i = k * PER; i < Math.min(nIt, (k + 1) * PER); i++) idx.push(i);
    const pad = PER - idx.length;
    const padCells = (tag: 'td' | 'th') => Array.from({ length: pad }, (_, j) => (tag === 'th' ? <th key={`p${j}`} className="c"></th> : <td key={`p${j}`} className="c"></td>));
    // The supervisor's answers (where changed), else the operator's; changed cells are outlined.
    const cell = (i: number, id: string) => {
      const p = L.parts[i];
      if (!p) return <td key={i} className="c"></td>;
      const no = effAns(L, i).has(id);
      const opNo = p.r === 'NG' && p.ng.some((n) => n.id === id);
      const chg = no !== opNo;
      return (
        <td key={i} className={`c ${no ? 'ng' : 'ok'} ${chg ? 'chg' : ''}`} title={chg ? `Operator: ${opNo ? 'No' : 'Yes'}, changed by supervisor` : undefined}>
          {no ? '✕' : '✓'}
        </td>
      );
    };
    return (
      <section key={k} className="rblock">
        <div className="rb-head"><b>Part items {idx[0] + 1} – {idx[idx.length - 1] + 1}</b><span><i className="spkey"></i>Right columns: supervisor spot checks · Page {k + 1} of {pages}</span></div>
        <div className="rb-scroll">
          <table className="rt svrt">
            <colgroup>
              <col style={{ width: 30 }} /><col style={{ width: 120 }} /><col style={{ width: 150 }} /><col style={{ width: 66 }} />
              {Array.from({ length: PER }, (_, j) => <col key={j} />)}
              <col style={{ width: 6 }} />{spCols.map((j) => <col key={`spc${j}`} style={{ width: 34 }} />)}
            </colgroup>
            <thead>
              <tr>
                <th>S.No</th><th>Control item</th><th>Content</th><th>Method</th>
                {idx.map((i) => <th key={i} className="c">{i + 1}</th>)}{padCells('th')}
                <th className="rbar"></th>
                {spCols.map((j) => <th key={`sp${j}`} className="c sp" title="Supervisor check">{sps[j] != null ? sps[j] + 1 : ''}</th>)}
              </tr>
            </thead>
            <tbody>
              {GROUPS.map((g) => (
                <React.Fragment key={g}>
                  <tr className="rg"><td colSpan={4 + PER}>{g}</td><td className="rbar"></td><td colSpan={spCols.length} className="sphd"></td></tr>
                  {ITEMS.filter((x) => x.g === g).map((x) => (
                    <tr key={x.id}>
                      <td className="c">{ITEMS.indexOf(x) + 1}</td><td><b>{x.t}</b></td><td className="ds">{x.desc}</td><td className="ds">{x.method}</td>
                      {idx.map((i) => cell(i, x.id))}{padCells('td')}
                      <td className="rbar"></td>
                      {spCols.map((j) => {
                        const v = spotOf(j);
                        if (!v) return <td key={`sp${j}`} className="c sp"></td>;
                        return v.r === 'NG' && v.ng.includes(x.id) ? <td key={`sp${j}`} className="c sp ng">✕</td> : <td key={`sp${j}`} className="c sp ok">✓</td>;
                      })}
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={4}>Operator result</td>
                {idx.map((i) => { const p = L.parts[i]; return p ? (p.r === 'NG' ? <td key={i} className="c ng">✕</td> : <td key={i} className="c ok">✓</td>) : <td key={i} className="c"></td>; })}
                {padCells('td')}
                <td className="rbar"></td>
                {spCols.map((j) => {
                  const v = spotOf(j);
                  if (!v) return <td key={`sp${j}`} className="c sp"></td>;
                  return v.r === 'NG' ? <td key={`sp${j}`} className="c sp ng">✕</td> : <td key={`sp${j}`} className="c sp ok">✓</td>;
                })}
              </tr>
              <tr className="decrow">
                <td colSpan={4}>Supervisor decision</td>
                {idx.map((i) => {
                  const p = L.parts[i];
                  if (p && p.r === 'OK' && supRejected(L, i)) {
                    // Found bad by the supervisor: their decision on it.
                    const fd = L.svd?.[String(i)]?.d;
                    return <td key={i} className={`c ${fd ? DEC[fd] : ''}`} title={`Found bad by the supervisor${fd ? `: ${fd === 'Approved' ? 'Conditionally OK' : fd}` : ''}`}>{fd === 'Approved' ? 'A' : fd === 'On hold' ? 'H' : fd === 'Rejected' ? 'R' : '—'}</td>;
                  }
                  if (!p || p.r !== 'NG') return <td key={i} className="c"></td>;
                  const d = p.disp;
                  return <td key={i} className={`c ${d ? DEC[d] : ''}`} title={d === 'Approved' ? 'Conditionally OK' : d || ''}>{d === 'Approved' ? 'A' : d === 'On hold' ? 'H' : d === 'Rejected' ? 'R' : '—'}</td>;
                })}
                {padCells('td')}
                <td className="rbar"></td>
                {spCols.map((j) => {
                  // Spot check verdict, styled like the bad-item decisions: A = agree, good; R = found a problem.
                  const v = spotOf(j);
                  if (!v) return <td key={`sp${j}`} className="c sp"></td>;
                  return v.r === 'NG'
                    ? <td key={`sp${j}`} className={`c sp ${DEC.Rejected}`} title="Found a problem">R</td>
                    : <td key={`sp${j}`} className={`c sp ${DEC.Approved}`} title="Agree, good">A</td>;
                })}
              </tr>
            </tfoot>
          </table>
        </div>
      </section>
    );
  });

  /** One sample table: the given dimensions, then the given supervisor checks. */
  const dimTable = (key: string, title: string, list: typeof PARAMS, checks: typeof SUPCHECKS) => {
    const meth = [...new Set(list.map((p) => p.method).filter(Boolean))].join(' / ');
    return (
      <section key={key} className="rblock">
        <div className="rb-head"><b>{title}, samples (part items 1 – {lastCol})</b><span>{meth}</span></div>
        <div className="rb-scroll">
          <table className="rt dimt">
            <colgroup>
              <col style={{ width: 200 }} /><col style={{ width: 120 }} />
              {cols.map((j) => <col key={j} />)}
              <col style={{ width: 100 }} />
            </colgroup>
            <thead>
              <tr><th>{list.length ? 'Dimension' : 'Check'}</th><th>Spec</th>{cols.map((j) => <th key={j} className="c">{j + 1}</th>)}<th>Result</th></tr>
            </thead>
            <tbody>
              {list.map((q) => {
                const vals = cols.map((j) => (j < q.samples.length ? (L.dims[q.id] || [])[j] ?? null : null));
                const [cls, t] = dimStatusSV(q, cols.filter((j) => j < q.samples.length).map((j) => vals[cols.indexOf(j)]));
                return (
                  <tr key={q.id}>
                    <td><b>{q.t}</b></td><td className="ds">{q.spec}</td>
                    {cols.map((j, ci) => {
                      const v = vals[ci];
                      const s = st(q, v);
                      return <td key={j} className={`c ${s === 'bad' ? 'ng' : s === 'warn' ? 'warn' : ''}`}>{v != null ? fmt(v) : ''}</td>;
                    })}
                    <td><span className={`pill ${cls} sm`}>{t}</span></td>
                  </tr>
                );
              })}
              {checks.length > 0 && list.length > 0 && <tr className="rg"><td colSpan={cols.length + 3}>Supervisor checks</td></tr>}
              {checks.map((x) => {
                const vals = cols.map((j) => (j < x.samples.length ? checkValue(L, x, j) : null));
                const filled = vals.filter((v) => v != null).length;
                const [cls, t] = vals.includes('NG') ? ['ng', 'Bad'] : filled < vals.length ? ['neutral', `${filled}/${vals.length}`] : ['ok', '✓'];
                return (
                  <tr key={`sc-${x.id}`}>
                    <td><b>{x.t}</b></td><td className="ds">{x.desc}</td>
                    {cols.map((j, ci) => {
                      const v = vals[ci];
                      return <td key={j} className={`c ${v === 'NG' ? 'ng' : v === 'OK' ? 'ok' : ''}`}>{v === 'NG' ? '✕' : v === 'OK' ? '✓' : ''}</td>;
                    })}
                    <td><span className={`pill ${cls} sm`}>{t}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    );
  };

  // The child part's dimensions (stage name mentions "child") and the main part's, in separate tables.
  const childDims = PARAMS.filter((q) => /child/i.test(q.grp));
  const mainDims = PARAMS.filter((q) => !childDims.includes(q));
  const childName = childDims.length ? childDims[0].grp.replace(/^child part,?\s*/i, '') : '';
  const dims = S > 0 && (childDims.length ? (
    <>
      {dimTable('child', `Child part dimensions${childName ? `: ${childName}` : ''}`, childDims, [])}
      {(mainDims.length > 0 || SUPCHECKS.length > 0) && dimTable('main', mainDims.length ? 'Main part dimensions' : 'Supervisor checks', mainDims, SUPCHECKS)}
    </>
  ) : dimTable('all', PARAMS.length ? 'Dimension check' : 'Supervisor checks', PARAMS, SUPCHECKS));

  const held = cnt['On hold'];
  const actionbar = (
    <div className="actionbar">
      {readOnly ? (
        <>
          <span className="hint">Read-only. {L.status === 'onhold' ? 'On hold.' : 'Completed.'}</span>
          <button className="btn big" onClick={c.svlots}>‹ Back to lots</button>
          <button className="btn big primary" onClick={() => void c.download()} disabled={c.downloading}><Download className="w-4 h-4" aria-hidden="true" />{c.downloading ? 'Preparing PDF…' : 'Download PDF'}</button>
        </>
      ) : (
        <>
          <span className="hint">
            {needOos ? <><b>Say what was done</b> about the out-of-spec readings.</>
              : held ? <><b>{held} part item{held > 1 ? 's' : ''} on hold.</b> The lot stays on hold until you approve or reject them.</>
                : <><b>Report correct?</b> Save completes the lot.</>}
          </span>
          <button className="btn big" onClick={c.svback}>‹ Back to review</button>
          <button className="btn big" onClick={() => void c.download()} disabled={c.downloading}><Download className="w-4 h-4" aria-hidden="true" />{c.downloading ? 'Preparing PDF…' : 'Download PDF'}</button>
          <button className="btn big primary" onClick={() => void c.sign()} disabled={needOos || c.saving}>{held ? 'Save, keep on hold' : 'Save'}</button>
        </>
      )}
    </div>
  );

  return (
    <div className="opshell">
      <LotBar lot={L} onBack={c.svlots} />
      {c.errMsg && <div className="listmsg sv-ban">{c.errMsg}</div>}
      <section className="pvwrap svpv">
        <div className="pvhead">
          <div>
            <h2>{readOnly ? 'Lot report' : 'Preview the lot report'}</h2>
            <p className="sub">{readOnly
              ? `Saved by ${shortName(L.sup?.by?.name)}, ${protoTime(L.sup?.at)}.`
              : 'Visual results with your decisions, and the sample dimensions. Read it through, then save.'}</p>
          </div>
          <div className="pvsum">
            <span><b>{sum.items}</b>Part items</span>
            <span className="g"><b>{sum.good}</b>Good</span>
            <span className={sum.bad ? 'r' : ''}><b>{sum.bad}</b>Bad</span>
            <span title="Your readings: supervisor dimensions, supervisor checks and spot check readings"><b>{sum.filled}/{sum.total}</b>Readings</span>
          </div>
        </div>
        <div className="card rmeta">
          <dl className="dl pv">
            <div><dt>Part no.</dt><dd>{tpl?.sheet.part ?? '—'}</dd></div>
            <div><dt>Part name</dt><dd>{tpl?.sheet.partName ?? '—'}</dd></div>
            <div><dt>Lot barcode</dt><dd className="mono">{L.code}</dd></div>
            <div><dt>Lot</dt><dd>{L.name}, {lotDate}</dd></div>
            <div><dt>Inspected by</dt><dd>{shortName(L.op?.by?.name)}</dd></div>
            <div><dt>Operator clearance</dt><dd>{L.clearance ? clearanceLabel(L.clearance.d) : '—'}</dd></div>
            <div><dt>Bad part item decisions</dt><dd>{cnt.Approved} conditionally OK, {cnt['On hold']} on hold, {cnt.Rejected} rejected</dd></div>
            {foundBad > 0 && <div><dt>Found bad by you</dt><dd>{foundBad} part item{foundBad > 1 ? 's' : ''} the operator marked good</dd></div>}
            <div><dt>Reviewed by</dt><dd>{readOnly ? shortName(L.sup?.by?.name) : me}</dd></div>
          </dl>
        </div>
        {changes.length > 0 && (
          <div className="card">
            <h3>Bad part items and supervisor changes ({changes.length})</h3>
            <div className="rb-scroll">
              <table className="rt chgtbl">
                <thead>
                  <tr><th>Part item</th><th>Check</th><th>Operator</th><th>Supervisor</th><th>Part item decision</th><th>Remark</th></tr>
                </thead>
                <tbody>
                  {changes.map((r) => (
                    <tr key={`${r.k}-${r.id}`}>
                      <td className="c">{r.k + 1}</td>
                      <td><b>{r.title}</b></td>
                      <td className={`c ${r.opNo ? 'ng' : 'ok'}`}>{r.opNo ? 'Not OK' : 'OK'}</td>
                      <td className={`c ${r.supNo ? 'ng' : 'ok'}`}>{r.supNo ? 'Not OK' : 'OK'}{r.supNo === r.opNo ? ' (kept)' : ''}</td>
                      <td className="c">{r.decision}</td>
                      <td className="ds">{r.remark || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {dims}
        {ss.bad.length > 0 && (
          <div className={`card ${needOos ? 'warnblock2' : ''}`}>
            <h3>{ss.bad.length} reading{ss.bad.length > 1 ? 's' : ''} out of spec</h3>
            <p className="sub">
              {ss.bad.map((b) => `${b.p.t} ${fmt(b.v)} on part item ${b.j + 1}`).join('; ')}.
              {readOnly ? ` Action: ${L.oos || '—'}` : ' What was done?'}
            </p>
            {!readOnly && (
              <div className="rowbtns" style={{ margin: '10px 0 0' }}>
                {OOS_ACTIONS.map((v) => <button key={v} className={`chip ${L.oos === v ? 'sel' : ''}`} onClick={() => c.oos(v)}>{v}</button>)}
              </div>
            )}
          </div>
        )}
        {blocks}
        {readOnly ? (L.supComment && (
          <div className="card"><h3>Supervisor comments</h3><p style={{ margin: '6px 0 0', whiteSpace: 'pre-wrap' }}>{L.supComment}</p></div>
        )) : (
          // Prototype v2: comments are written on the report preview.
          <div className="card">
            <h3>Supervisor comments</h3>
            <textarea
              id="svcomment"
              placeholder="Anything the report should note about this lot (optional)"
              value={L.supComment ?? ''}
              onChange={(e) => c.setComment(e.target.value)}
              style={{ marginTop: 6 }}
            />
          </div>
        )}
        <div className="card signoff">
          <table className="vt"><tbody>
            <tr><th>Prepared by</th><td>{shortName(L.admin?.by?.name) || '—'} <span className="sub">Admin</span></td></tr>
            <tr><th>Checked by</th><td>{shortName(L.op?.by?.name) || '—'} <span className="sub">Operator, {protoTime(L.op?.at)}</span></td></tr>
            <tr><th>Approved by</th><td>{readOnly && L.sup
              ? <>{shortName(L.sup.by?.name)} <span className="sub">Supervisor, {protoTime(L.sup.at)}</span></>
              : <>{me} <span className="sub">Supervisor, on saving</span></>}</td></tr>
          </tbody></table>
        </div>
        {actionbar}
      </section>
    </div>
  );
};

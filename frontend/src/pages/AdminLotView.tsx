import React, { useEffect, useRef, useState } from 'react';
import { apiRequest } from '../api';
import { User } from '../types';
import { onBatchUpdated as onLiveBatchUpdated, onCellUpdated } from '../liveSync';
import type { Workspace } from '../supervisor/data/types';
import { apiSupervisorService } from '../supervisor/data/apiSupervisorService';
import type { SupervisorController } from '../supervisor/hooks/useSupervisorController';
import { ReportScreen } from '../supervisor/screens/ReportScreen';
import { LotBar } from '../supervisor/components/LotBar';
import { ChecksheetView } from './ChecksheetView';
import '../admin/lots.css';

/**
 * One lot, opened from the admin Lots list (reference admLot):
 * - a completed lot shows its lot report (lot bar, report, Download PDF), the same report the
 *   supervisor saved, read-only;
 * - any other lot shows the lot bar and the lot's checksheet (status, results, release hold).
 * Lot data: /api/supervisor/workspace (read-only), refreshed live.
 */
interface AdminLotViewProps {
  batchId: number;
  currentUser: User;
  onBack: () => void;
  onBatchUpdated: () => void;
}

export const AdminLotView: React.FC<AdminLotViewProps> = ({ batchId, currentUser, onBack, onBatchUpdated }) => {
  const [ws, setWs] = useState<Workspace | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [errMsg, setErrMsg] = useState('');
  const seq = useRef(0);

  const load = async () => {
    const my = ++seq.current;
    try {
      // Only this lot (and its template), not every lot.
      const data = await apiRequest<Workspace>(`/api/supervisor/workspace?lot_id=${batchId}`);
      if (my === seq.current) setWs(data);
    } catch {
      /* keep what is shown; the checksheet below still works */
    } finally {
      if (my === seq.current) setLoaded(true);
    }
  };

  useEffect(() => {
    load();
    let timer: number | undefined;
    const soon = () => { window.clearTimeout(timer); timer = window.setTimeout(load, 600); };
    const unsubs = [onLiveBatchUpdated(soon), onCellUpdated(soon)];
    return () => { window.clearTimeout(timer); unsubs.forEach((u) => u()); };
  }, [batchId]);

  const lot = ws?.lots.find((l) => l.id === batchId);

  if (!loaded) {
    return (
      <div className="sv-page">
        <div className="adm-loading"><div className="adm-spin" />Loading lot…</div>
      </div>
    );
  }

  if (ws && lot && lot.status === 'completed') {
    // The report only needs these from the supervisor controller when it is read-only.
    const c = {
      svlots: onBack,
      downloading,
      errMsg,
      download: async () => {
        if (downloading) return;
        setDownloading(true);
        setErrMsg('');
        try {
          await apiSupervisorService.downloadReportPdf(lot.id, lot.code);
        } catch (e: any) {
          setErrMsg(e?.message || 'Could not download the report.');
        } finally {
          setDownloading(false);
        }
      },
    } as unknown as SupervisorController;
    return <ReportScreen ws={ws} c={c} lot={lot} readOnly />;
  }

  return (
    <div className="adm-lotview">
      {lot ? (
        <LotBar lot={lot} onBack={onBack} />
      ) : (
        <div className="sv-page" style={{ paddingBottom: 0 }}>
          <button type="button" className="backlink" onClick={onBack}>‹ Lots</button>
        </div>
      )}
      <div className="sv-page adm-lotdetail">
        <div className="adm-sheet">
          <ChecksheetView key={batchId} batchId={batchId} currentUser={currentUser} onBatchUpdated={onBatchUpdated} />
        </div>
      </div>
    </div>
  );
};

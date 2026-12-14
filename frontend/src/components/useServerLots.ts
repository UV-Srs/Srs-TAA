import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchLots, type LotPage, type LotQuery } from '../api';
import { onBatchCreated, onBatchUpdated, onCellUpdated, onSheetUpdated } from '../liveSync';

/**
 * One page of lots from the server (GET /api/lots), for the lot tables.
 *
 * - Changing a filter goes back to page 1. The search text is sent 300 ms after typing stops.
 * - Live: lot / cell / template changes reload the current page (bursts merged), plus a 30 s safety-net
 *   refresh while the tab is visible. Background reloads keep what is shown if they fail.
 * - Out-of-order replies are ignored, so a slow old request never overwrites a newer page.
 * - Returns the props the shared <Pager> takes.
 */
export function useServerLots(filters: Omit<LotQuery, 'page' | 'page_size'>, pageSize: number) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<LotPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  // Debounce the search text only; other filters apply at once.
  const [q, setQ] = useState(filters.q ?? '');
  useEffect(() => {
    const t = window.setTimeout(() => setQ(filters.q ?? ''), 300);
    return () => window.clearTimeout(t);
  }, [filters.q]);

  const key = `${filters.status ?? ''}|${filters.part ?? ''}|${filters.sort ?? ''}|${q}`;
  useEffect(() => { setPage(1); }, [key]);

  const load = useCallback(async (silent: boolean) => {
    const my = ++seq.current;
    if (!silent) { setLoading(true); setError(null); }
    try {
      const res = await fetchLots({ ...filters, q, page, page_size: pageSize });
      if (my !== seq.current) return;
      // The list shrank under the current page (live change): go to the last page that exists.
      const pages = Math.max(1, Math.ceil(res.total / pageSize));
      if (page > pages) { setPage(pages); return; }
      setData(res);
    } catch (e: any) {
      if (my === seq.current && !silent) setError(e?.message || 'Could not load the lots.');
    } finally {
      if (my === seq.current && !silent) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, page, pageSize]);

  useEffect(() => { void load(false); }, [load]);

  // Live refresh of the page being shown.
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    let timer: number | undefined;
    const soon = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void loadRef.current(true), 600); };
    const unsubs = [onBatchCreated(soon), onBatchUpdated(soon), onCellUpdated(soon), onSheetUpdated(soon)];
    const poll = window.setInterval(() => { if (!document.hidden) void loadRef.current(true); }, 30000);
    const onVisible = () => { if (!document.hidden) void loadRef.current(true); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      unsubs.forEach((u) => u());
    };
  }, []);

  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const cur = Math.min(page, pages);
  return {
    data,
    rows: data?.items ?? [],
    loading,
    error,
    reload: () => load(false),
    pager: {
      page: cur,
      pages,
      total,
      from: total === 0 ? 0 : (cur - 1) * pageSize + 1,
      to: Math.min(total, cur * pageSize),
      onPage: setPage,
    },
  };
}

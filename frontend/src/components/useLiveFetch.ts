import { useEffect, useRef, useState } from 'react';
import { onBatchCreated, onBatchUpdated, onCellUpdated, onSheetUpdated } from '../liveSync';

/**
 * Loads one server endpoint and keeps it fresh: again whenever `key` changes (filters, page), on live lot /
 * cell / template changes (bursts merged into one reload), every 30 s while the tab is visible, and when
 * the tab comes back. Background reloads keep the last good data if they fail; out-of-order replies are
 * ignored. `enabled: false` skips the request (e.g. a section the screen does not show).
 */
export function useLiveFetch<T>(fetcher: () => Promise<T>, key: string, enabled = true) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const load = async (silent: boolean) => {
    if (!enabledRef.current) return;
    const my = ++seq.current;
    if (!silent) { setLoading(true); setError(null); }
    try {
      const res = await fetchRef.current();
      if (my === seq.current) setData(res);
    } catch (e: any) {
      if (my === seq.current && !silent) setError(e?.message || 'Could not load this section.');
    } finally {
      if (my === seq.current && !silent) setLoading(false);
    }
  };
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => { void loadRef.current(false); }, [key, enabled]);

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

  return { data, loading, error, reload: () => loadRef.current(false) };
}

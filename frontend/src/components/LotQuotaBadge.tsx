import React, { useEffect, useState } from 'react';
import { fetchMyQuota, type LotQuota } from '../api';

/**
 * Daily lot allowance ("Lots created today 3/50"). Loaded once, then refreshed after a lot is opened or
 * created (the 'taa:quota' event) and when the tab comes back into view; it does not poll.
 */
export function useLotQuota(userId: number | undefined): LotQuota | null {
  const [quota, setQuota] = useState<LotQuota | null>(null);
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const load = () => { fetchMyQuota().then((q) => { if (!cancelled) setQuota(q); }).catch(() => {}); };
    const onVisible = () => { if (!document.hidden) load(); };
    load();
    window.addEventListener('taa:quota', load);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener('taa:quota', load);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [userId]);
  return quota;
}

export const quotaLabel = (q: LotQuota) => (q.action === 'CREATE' ? 'Lots created today' : 'Lots opened today');
export const quotaTitle = (q: LotQuota) =>
  `${q.action === 'CREATE' ? 'Lots you can create' : 'Lots you can open'} per day. Resets at midnight (IST).`;

/** Bottom of the left sidebar (admin Sidebar and supervisor nav). On the icon rail only "3/50" shows. */
export const LotQuotaBadge: React.FC<{ userId: number | undefined }> = ({ userId }) => {
  const quota = useLotQuota(userId);
  if (!quota || quota.limit == null) return null;
  return (
    <div
      className={`nv-quota ${quota.remaining === 0 ? 'warn' : ''}`}
      title={quotaTitle(quota)}
      aria-label={`${quotaLabel(quota)}: ${quota.used} of ${quota.limit}`}
    >
      <span className="nvq-l">{quotaLabel(quota)}</span>
      <b>{quota.used}/{quota.limit}</b>
    </div>
  );
};

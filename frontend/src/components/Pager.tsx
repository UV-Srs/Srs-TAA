import React, { useEffect, useMemo, useState } from 'react';

/** Maximum rows shown in any table / list in the app. */
export const PAGE_SIZE = 25;
/** Lot lists in the Admin and Super Admin portal (dashboard Lots table, Lots page) show 10 lots per page. */
export const LOTS_PAGE_SIZE = 10;

/**
 * Client-side pagination for a list that is already loaded.
 * `resetKey` goes back to page 1 when it changes (e.g. a search or filter value).
 * The page is clamped, so a list that shrinks (live updates, deletes) never shows an empty page.
 */
export function usePagination<T>(items: T[], resetKey?: unknown, size: number = PAGE_SIZE) {
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [resetKey]);

  const total = items.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const cur = Math.min(page, pages);
  const pageItems = useMemo(() => items.slice((cur - 1) * size, cur * size), [items, cur, size]);

  return {
    page: cur,
    pages,
    total,
    from: total === 0 ? 0 : (cur - 1) * size + 1,
    to: Math.min(total, cur * size),
    pageItems,
    setPage,
  };
}

interface PagerProps {
  page: number;
  pages: number;
  total: number;
  from: number;
  to: number;
  onPage: (p: number) => void;
  disabled?: boolean;
  className?: string;
}

/** Footer pager: "Showing 1–25 of 80 · Previous · Page 1 of 4 · Next". */
export const Pager: React.FC<PagerProps> = ({ page, pages, total, from, to, onPage, disabled, className }) => {
  if (total === 0) return null;
  return (
    <div className={`pager ${className || ''}`}>
      <span className="sub">Showing {from}–{to} of {total}</span>
      <button type="button" className="btn" disabled={disabled || page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <span className="sub pg">Page {page} of {pages}</span>
      <button type="button" className="btn" disabled={disabled || page >= pages} onClick={() => onPage(page + 1)}>Next</button>
    </div>
  );
};

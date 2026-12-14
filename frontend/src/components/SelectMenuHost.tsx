import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * App-drawn list for every <select> in the app.
 *
 * The browser's own drop-down list uses the system highlight (bright blue on Windows), which CSS
 * can't change in most browsers. This host stops that list from opening and shows its own list
 * under the select instead, with the sidebar's light blue (accent-soft + primary) on hover.
 *
 * The <select> elements themselves are unchanged: they keep their styling, value and onChange.
 * Picking an option sets the select's value and fires a normal `change` event, so React's
 * onChange handlers run as before. Mount once, near the root.
 */

type Row =
  | { kind: 'group'; label: string }
  | { kind: 'opt'; value: string; label: string; disabled: boolean };

interface Place { left: number; top?: number; bottom?: number; minWidth: number; maxWidth: number; maxHeight: number }

const isPlainSelect = (el: Element | null): el is HTMLSelectElement =>
  el instanceof HTMLSelectElement && !el.multiple && el.size <= 1;

function readRows(sel: HTMLSelectElement): Row[] {
  const rows: Row[] = [];
  const addOpt = (o: HTMLOptionElement, groupDisabled = false) => {
    if (o.hidden) return;
    rows.push({ kind: 'opt', value: o.value, label: o.text, disabled: o.disabled || groupDisabled });
  };
  Array.from(sel.children).forEach((ch) => {
    if (ch instanceof HTMLOptGroupElement) {
      rows.push({ kind: 'group', label: ch.label });
      Array.from(ch.children).forEach((o) => { if (o instanceof HTMLOptionElement) addOpt(o, ch.disabled); });
    } else if (ch instanceof HTMLOptionElement) {
      addOpt(ch);
    }
  });
  return rows;
}

/** Set the value the way a user pick would, so React's onChange fires. */
function commit(sel: HTMLSelectElement, value: string) {
  if (sel.value === value) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  if (setter) setter.call(sel, value); else sel.value = value;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
}

function placeFor(sel: HTMLSelectElement): Place {
  const r = sel.getBoundingClientRect();
  const vh = window.innerHeight;
  const below = vh - r.bottom - 8;
  const above = r.top - 8;
  const up = below < 200 && above > below;
  const left = Math.max(8, r.left);
  return {
    left,
    top: up ? undefined : r.bottom + 4,
    bottom: up ? vh - r.top + 4 : undefined,
    minWidth: r.width,
    maxWidth: Math.max(r.width, window.innerWidth - left - 8),
    maxHeight: Math.max(120, Math.min(320, (up ? above : below) - 4)),
  };
}

/** Theme colours come from the select's own page (admin, supervisor or operator), with fallbacks. */
function themeFor(sel: HTMLSelectElement): React.CSSProperties {
  const cs = getComputedStyle(sel);
  const v = (name: string, fb: string) => cs.getPropertyValue(name).trim() || fb;
  return {
    ['--sm-soft' as string]: v('--accent-soft', '#E7EFF8'),
    ['--sm-primary' as string]: v('--primary', '#2D5B8C'),
    ['--sm-surface' as string]: v('--surface', '#FFFFFF'),
    ['--sm-ink' as string]: v('--ink', '#1F2937'),
    ['--sm-line' as string]: v('--line', '#E2E8F0'),
    ['--sm-muted' as string]: v('--muted', '#6A7684'),
    fontFamily: cs.fontFamily,
  };
}

export const SelectMenuHost: React.FC = () => {
  const [sel, setSel] = useState<HTMLSelectElement | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [active, setActive] = useState(-1);
  const [place, setPlace] = useState<Place | null>(null);
  const [theme, setTheme] = useState<React.CSSProperties>({});
  const listRef = useRef<HTMLDivElement | null>(null);

  // Latest state for the document listeners (added once).
  const st = useRef({ sel, rows, active });
  st.current = { sel, rows, active };

  useEffect(() => {
    const open = (s: HTMLSelectElement) => {
      const r = readRows(s);
      setRows(r);
      setActive(r.findIndex((x) => x.kind === 'opt' && x.value === s.value));
      setPlace(placeFor(s));
      setTheme(themeFor(s));
      setSel(s);
    };
    const close = (refocus: boolean) => {
      const s = st.current.sel;
      setSel(null);
      if (refocus && s && s.isConnected) s.focus();
    };
    const choose = (i: number) => {
      const s = st.current.sel;
      const row = st.current.rows[i];
      if (!s || !row || row.kind !== 'opt' || row.disabled) return;
      commit(s, row.value);
      close(true);
    };
    const step = (from: number, dir: 1 | -1) => {
      const rs = st.current.rows;
      for (let i = from + dir; i >= 0 && i < rs.length; i += dir) {
        const r = rs[i];
        if (r.kind === 'opt' && !r.disabled) return i;
      }
      return from;
    };

    const onDown = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (listRef.current && t && listRef.current.contains(t)) return; // clicks in the list
      const s = t?.closest?.('select') ?? null;
      if (isPlainSelect(s) && e.button === 0) {
        e.preventDefault(); // stops the browser's own list
        if (s.disabled) return;
        s.focus();
        if (st.current.sel === s) close(false); else open(s);
        return;
      }
      if (st.current.sel) close(false);
    };

    const onKey = (e: KeyboardEvent) => {
      const cur = st.current.sel;
      if (cur) {
        const { active: a, rows: rs } = st.current;
        switch (e.key) {
          case 'ArrowDown': setActive(step(a, 1)); break;
          case 'ArrowUp': setActive(step(a, -1)); break;
          case 'Home': setActive(step(-1, 1)); break;
          case 'End': setActive(step(rs.length, -1)); break;
          case 'PageDown': { let i = a; for (let k = 0; k < 8; k++) i = step(i, 1); setActive(i); break; }
          case 'PageUp': { let i = a; for (let k = 0; k < 8; k++) i = step(i, -1); setActive(i); break; }
          case 'Enter': case ' ': choose(a); break;
          case 'Escape': close(true); break;
          case 'Tab': close(false); return; // let focus move on
          default: return;
        }
        e.preventDefault();
        e.stopPropagation(); // e.g. Escape must not also close a dialog behind
        return;
      }
      const t = e.target as Element | null;
      if (isPlainSelect(t) && !t.disabled &&
          (e.key === ' ' || e.key === 'Enter' || e.key === 'F4' || (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')))) {
        e.preventDefault();
        open(t);
      }
    };

    const onScroll = (e: Event) => {
      const s = st.current.sel;
      if (!s) return;
      if (listRef.current && e.target instanceof Node && listRef.current.contains(e.target)) return;
      if (!s.isConnected) { setSel(null); return; }
      setPlace(placeFor(s));
    };
    const onResize = () => { if (st.current.sel) close(false); };

    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  // Keep the highlighted option in view.
  useEffect(() => {
    listRef.current?.querySelector('.act')?.scrollIntoView({ block: 'nearest' });
  }, [active, sel]);

  if (!sel || !place) return null;

  return createPortal(
    <div
      ref={listRef}
      className="selmenu"
      role="listbox"
      aria-label={sel.getAttribute('aria-label') || undefined}
      style={{ ...theme, left: place.left, top: place.top, bottom: place.bottom, minWidth: place.minWidth, maxWidth: place.maxWidth, maxHeight: place.maxHeight }}
    >
      {rows.map((r, i) => r.kind === 'group' ? (
        <div key={`g${i}`} className="selmenu-grp" role="presentation">{r.label}</div>
      ) : (
        <div
          key={`o${i}`}
          role="option"
          aria-selected={r.value === sel.value}
          aria-disabled={r.disabled || undefined}
          className={`selmenu-opt${r.value === sel.value ? ' on' : ''}${i === active ? ' act' : ''}${r.disabled ? ' dis' : ''}`}
          onMouseDown={(e) => e.preventDefault()}
          onMouseEnter={() => { if (!r.disabled) setActive(i); }}
          onClick={() => {
            if (r.disabled) return;
            commit(sel, r.value);
            setSel(null);
            sel.focus();
          }}
        >
          {r.label}
        </div>
      ))}
    </div>,
    document.body,
  );
};

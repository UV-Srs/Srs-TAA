import React, { useEffect, useRef, useState } from 'react';
import { PackagePlus, X } from 'lucide-react';
import { startLot } from '../api';
import type { NewLotInfo } from '../types';

interface NewLotDialogProps {
  /** The scanned lot barcode and its part (from the first scan, type NEW_LOT). */
  info: NewLotInfo;
  onClose: () => void;
  /** The lot was created (or already existed): open its sheet. */
  onStarted: (batchId: number) => void;
}

/**
 * Operator: first scan of a lot barcode. Shows the lot and its part, and asks for the number of parts in the
 * lot (required, no pre-filled value, 1 to the template's maximum). Starting it creates the lot sheet and
 * opens the inspection. Cancelling creates nothing.
 */
export const NewLotDialog: React.FC<NewLotDialogProps> = ({ info, onClose, onStarted }) => {
  const [qty, setQty] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const max = info.max_lot_quantity || 5000;

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const check = (text: string): number | string => {
    const t = text.trim();
    if (!t) return 'Enter the number of parts in the lot.';
    if (!/^\d+$/.test(t)) return 'Enter a whole number (digits only).';
    const n = Number(t);
    if (n < 1 || n > max) return `Enter a number from 1 to ${max}.`;
    return n;
  };

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    const n = check(qty);
    if (typeof n === 'string') { setError(n); inputRef.current?.focus(); return; }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setError('Connect to the network to start a new lot.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await startLot(info.lot_number, n);
      onStarted(res.batch_id);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      setError(/failed to fetch|network/i.test(msg)
        ? "Couldn't reach the server. Connect to the network and try again."
        : msg || 'The lot could not be started. Try again.');
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm no-print"
         role="dialog" aria-modal="true" aria-labelledby="new-lot-title">
      <form onSubmit={submit} noValidate
            className="bg-white border border-slate-200 rounded-2xl w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto shadow-xl">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <PackagePlus className="w-5 h-5 text-slate-700 shrink-0" aria-hidden="true" />
            <h3 id="new-lot-title" className="font-bold text-base text-slate-900">New lot</h3>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Cancel"
                  className="text-slate-400 hover:text-slate-700 disabled:opacity-40">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-slate-500">Lot</dt>
            <dd className="font-mono font-semibold text-slate-900 break-all">{info.lot_number}</dd>
            <dt className="text-slate-500">Part no.</dt>
            <dd className="font-mono text-slate-900">{info.part_no}</dd>
            <dt className="text-slate-500">Sheet</dt>
            <dd className="text-slate-900">{info.document_title}{info.part_name ? ` (${info.part_name})` : ''}</dd>
          </dl>

          <div className="space-y-1.5">
            <label htmlFor="new-lot-qty" className="block text-sm font-semibold text-slate-800">
              Number of parts in lot <span className="text-red-600" aria-hidden="true">*</span>
            </label>
            <input
              id="new-lot-qty"
              ref={inputRef}
              inputMode="numeric"
              autoComplete="off"
              value={qty}
              onChange={(e) => { setQty(e.target.value); if (error) setError(null); }}
              placeholder={`1 to ${max}`}
              aria-invalid={!!error}
              aria-describedby="new-lot-qty-help"
              className={`w-full border rounded-xl px-3 py-3 text-lg font-semibold tabular-nums focus:outline-none focus:ring-2 ${
                error ? 'border-red-400 focus:ring-red-300' : 'border-slate-300 focus:ring-slate-900'}`}
            />
            <p id="new-lot-qty-help" className={`text-xs ${error ? 'text-red-700' : 'text-slate-500'}`}>
              {error || `Count the parts in this lot. Maximum ${max} for this part.`}
            </p>
          </div>
        </div>

        <div className="px-5 py-4 border-t border-slate-100 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy}
                  className="px-4 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            Cancel
          </button>
          <button type="submit" disabled={busy}
                  className="px-4 py-2.5 rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 disabled:opacity-60">
            {busy ? 'Starting…' : 'Start inspection'}
          </button>
        </div>
      </form>
    </div>
  );
};

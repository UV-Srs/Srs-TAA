import React, { useState } from 'react';
import type { DraftItem } from './templateModel';

interface RulesTabProps {
  items: DraftItem[];
  onItemChange: (uid: string, patch: Partial<DraftItem>) => void;
}

const box = 'w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-2 text-sm font-normal normal-case tracking-normal text-[var(--ink)] focus:outline-none focus:border-[var(--primary)]';
const lab = 'flex flex-col gap-1.5 text-xs font-semibold text-[var(--muted)]';

export const RulesTab: React.FC<RulesTabProps> = ({ items: _items, onItemChange: _onItemChange }) => {
  const [freq, setFreq] = useState('Visual: 100% (IFM 200%). Dimensions: 5 per lot (IFM 10).');

  return (
    <section className="space-y-3">
      <h3 className="text-base font-semibold text-[var(--ink)]">Rules</h3>
      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
        <label className={lab}>Frequency
          <input className={box} value={freq} onChange={(e) => setFreq(e.target.value)} />
        </label>
      </div>
    </section>
  );
};

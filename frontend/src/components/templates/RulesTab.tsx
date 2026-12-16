import React from 'react';
import type { DraftTemplate, FieldErrors } from './templateModel';
import { DEFAULT_MAX_LOT_QUANTITY, DEFAULT_SPOT_COUNT, MAX_LOT_QUANTITY_LIMIT, SAMPLE_MAX, SPOT_COUNT_MAX } from './templateModel';

type RuleField = 'max_lot_quantity' | 'samples_per_lot' | 'spot_check_count' | 'frequency';

interface RulesTabProps {
  draft: DraftTemplate;
  errors: FieldErrors;
  onChange: (field: RuleField, value: string) => void;
}

/**
 * "Rules" section (reference section.ts + .tp-rules.four), saved with the template:
 * - Max quantity allowed in lot: the most parts an operator can enter as a lot's quantity when they start a lot
 *   by scanning its lot barcode (new templates start at 5000).
 * - Samples measured per lot: the number of sample readings for every supervisor dimension (empty: each
 *   dimension keeps its own number).
 * - Supervisor spot checks per lot: measured spot checks the supervisor must do before saving a lot.
 * - Frequency: free text for the checksheet.
 */
export const RulesTab: React.FC<RulesTabProps> = ({ draft, errors, onChange }) => {
  const box = (field: RuleField, label: string, input: React.ReactNode, hint: string) => (
    <label className={`rule ${field === 'frequency' ? 'freq' : ''}`}>
      <span className="rl">{label}</span>
      {input}
      {errors[field] ? <span className="err">{errors[field]}</span> : <small>{hint}</small>}
    </label>
  );

  return (
    <section className="ts">
      <h3>Rules</h3>
      <p className="sub">How each lot of this part is inspected. Saved with the template.</p>
      <div className="tp-rules four">
        {box('max_lot_quantity', 'Max quantity allowed in lot', (
          <input
            className={`ti tnum ${errors.max_lot_quantity ? 'bad' : ''}`}
            inputMode="numeric"
            placeholder={String(DEFAULT_MAX_LOT_QUANTITY)}
            value={draft.max_lot_quantity}
            onChange={(e) => onChange('max_lot_quantity', e.target.value)}
          />
        ), `Most parts an operator can enter for a lot (1 to ${MAX_LOT_QUANTITY_LIMIT}).`)}
        {box('samples_per_lot', 'Samples measured per lot', (
          <input
            className={`ti tnum ${errors.samples_per_lot ? 'bad' : ''}`}
            inputMode="numeric"
            placeholder="Each dimension's own"
            value={draft.samples_per_lot}
            onChange={(e) => onChange('samples_per_lot', e.target.value)}
          />
        ), `Readings for every supervisor dimension (1 to ${SAMPLE_MAX}). Empty keeps each dimension's own.`)}
        {box('spot_check_count', 'Supervisor spot checks per lot', (
          <input
            className={`ti tnum ${errors.spot_check_count ? 'bad' : ''}`}
            inputMode="numeric"
            placeholder={String(DEFAULT_SPOT_COUNT)}
            value={draft.spot_check_count}
            onChange={(e) => onChange('spot_check_count', e.target.value)}
          />
        ), `Measured spot checks needed before a lot can be saved (1 to ${SPOT_COUNT_MAX}).`)}
        {box('frequency', 'Frequency', (
          <input
            className={`ti ${errors.frequency ? 'bad' : ''}`}
            placeholder="e.g. Visual: 100% (IFM 200%)"
            value={draft.frequency}
            maxLength={500}
            onChange={(e) => onChange('frequency', e.target.value)}
          />
        ), 'Shown on the template.')}
      </div>
    </section>
  );
};

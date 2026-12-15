/**
 * "Create template" after a scan. When the Admin scans a lot barcode whose part number has no template yet,
 * the scan error carries a button that opens Templates with a new template holding that part number.
 * Scan screens call requestCreateTemplate(); App listens and opens the template builder.
 */

const EVENT = 'taa:create-template';

/** The part number to create a template for, when this scan error is "no template" and the user is the Admin
 *  (only the Admin creates templates). Otherwise null. */
export const missingTemplatePart = (err: unknown, role?: string | null): string | null => {
  if (role !== 'admin') return null;
  const d = (err as { detail?: { code?: string; part_no?: string } } | null)?.detail;
  return d && typeof d === 'object' && d.code === 'NO_TEMPLATE_FOR_PART' && d.part_no ? d.part_no : null;
};

export const requestCreateTemplate = (partNo: string): void => {
  window.dispatchEvent(new CustomEvent<string>(EVENT, { detail: partNo }));
};

/** App: run `open(partNo)` whenever a scan screen asks to create a template. Returns the unsubscribe. */
export const onCreateTemplateRequest = (open: (partNo: string) => void): (() => void) => {
  const h = (e: Event) => { const p = (e as CustomEvent<string>).detail; if (p) open(p); };
  window.addEventListener(EVENT, h);
  return () => window.removeEventListener(EVENT, h);
};

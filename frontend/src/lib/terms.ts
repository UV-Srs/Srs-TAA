/**
 * Wording for the physical pieces in a lot. On screen a piece is a "part item" ("Part item 5", "Part items 1 – 30"),
 * so it is never confused with the template's part ("Part no.", "Part name"). Code, API and database names
 * (lot.parts, items, item_id) are unchanged.
 */

/**
 * The operator's lot clearance as shown on screen. The stored value stays "Cleared, NG items segregated"
 * (validated by the server and kept on existing lots); only the wording shown changes.
 */
export const clearanceLabel = (c?: string | null): string => (c ? c.replace('NG items', 'NG part items') : '');

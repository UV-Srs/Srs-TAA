/** Runs `fn` for a row click, unless the user was selecting text (e.g. to copy a barcode). */
export const openIfNotSelecting = (fn: () => void) => () => {
  if (window.getSelection()?.toString()) return;
  fn();
};

/**
 * Role helpers. The Super Admin has everything the Admin has (same portal, same dashboard) and is
 * the only role that can add, edit, activate / deactivate or delete team members.
 */
export const isAdminRole = (role?: string | null): boolean => role === 'admin' || role === 'super_admin';

export const isSuperAdmin = (role?: string | null): boolean => role === 'super_admin';

/** Only the Admin creates / edits templates (and gets a template back when scanning one). The Super Admin
 *  only views them. Lots are created by operators, by scanning the lot barcode. */
export const canCreateLotsAndTemplates = (role?: string | null): boolean => role === 'admin';

/** What the Super Admin sees after scanning a code that has no lot yet. */
export const lotNotCreatedMessage = (code: string): string => `Lot not yet created for “${code}”.`;

/** True when a scan failed because there is no lot for the code (unknown code, or template without a lot). */
export const isLotMissingError = (err: unknown): boolean => {
  const e = err as { message?: string; detail?: { code?: string } } | null;
  const code = e?.detail && typeof e.detail === 'object' ? e.detail.code : undefined;
  const msg = e?.message || '';
  return code === 'BATCH_NOT_CREATED' || code === 'NOT_REGISTERED'
    || msg.includes('NOT_REGISTERED') || msg.includes("isn't registered") || /batch not created/i.test(msg);
};

/**
 * What to show when a scan finds no lot to open. Lots are created only by operators, by scanning the lot
 * barcode (25 letters and digits) on the lot. Other errors (no template for the part, sheet in progress,
 * daily limit) already carry the server's own message.
 */
export const scanErrorMessage = (err: unknown, code: string, role?: string | null): string => {
  const e = err as { message?: string; detail?: { code?: string } } | null;
  const kind = e?.detail && typeof e.detail === 'object' ? e.detail.code : undefined;
  const msg = e?.message || '';
  // No connection: a scan is looked up on the server (a new lot is created there too).
  if ((typeof navigator !== 'undefined' && navigator.onLine === false) || /failed to fetch|networkerror|load failed/i.test(msg)) {
    return role === 'operator'
      ? 'You are offline. Connect to the network to open or start a lot. Readings already entered stay saved on this device.'
      : 'You are offline. Connect to the network and scan again.';
  }
  const notRegistered = kind === 'NOT_REGISTERED' || msg.includes('NOT_REGISTERED') || msg.includes("isn't registered");
  const notCreated = kind === 'BATCH_NOT_CREATED' || /batch not created/i.test(msg);
  if (notRegistered || notCreated) {
    if (role === 'operator') {
      return notCreated
        ? `No lot for “${code}”. Scan the lot barcode on the lot (25 letters and digits) to start it.`
        : `“${code}” is not a lot barcode. Scan the lot barcode on the lot (25 letters and digits).`;
    }
    if (isAdminRole(role)) {
      return `No template or lot found for “${code}”. If this is a new part, create a template for it first.`;
    }
    return lotNotCreatedMessage(code);
  }
  return msg || 'Could not find a checksheet for this code.';
};

export const roleLabel = (role?: string | null): string => {
  switch (role) {
    case 'super_admin': return 'Super Admin';
    case 'admin': return 'Admin';
    case 'supervisor': return 'Supervisor';
    case 'operator': return 'Operator';
    default: return role || '';
  }
};

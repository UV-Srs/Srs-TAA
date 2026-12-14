/**
 * Role helpers. The Super Admin has everything the Admin has (same portal, same dashboard) and is
 * the only role that can add, edit, activate / deactivate or delete team members.
 */
export const isAdminRole = (role?: string | null): boolean => role === 'admin' || role === 'super_admin';

export const isSuperAdmin = (role?: string | null): boolean => role === 'super_admin';

/** Only the Admin creates lots and creates / edits templates. The Super Admin only views them. */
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

export const roleLabel = (role?: string | null): string => {
  switch (role) {
    case 'super_admin': return 'Super Admin';
    case 'admin': return 'Admin';
    case 'supervisor': return 'Supervisor';
    case 'operator': return 'Operator';
    default: return role || '';
  }
};

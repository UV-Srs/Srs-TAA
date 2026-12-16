import React, { useCallback, useEffect, useRef, useState } from 'react';
import '../admin/team.css';
import '../admin/templates.css'; // compact confirmation popup (.cd-modal)
import { ConfirmDialog } from '../components/templates/ui';
import { User, UserRole } from '../types';
import {
  createUser, updateUser, deactivateUser, activateUser, deleteUser, fetchTeamPage,
  type TeamMember, type TeamOperatorStats, type TeamSupervisorStats,
} from '../api';
import { CheckCircle2, AlertCircle, X, Pencil, Trash2, Download, Plus } from 'lucide-react';
import { Pager, PAGE_SIZE } from '../components/Pager';
import { useLiveFetch } from '../components/useLiveFetch';
import { isSuperAdmin } from '../lib/roles';

/**
 * Admin Team page, as the reference design's admTeam(): Operators, Supervisors and Admins tables, each
 * loaded one page at a time from GET /api/admin/team with each person's all-time numbers (worked out on the
 * server), the add / edit form, the delete confirmation popup, and the team Excel (CSV) download.
 *
 * Only the Super Admin (canManage) can add, edit, activate / deactivate or delete team members,
 * including Admins. An Admin sees the same page read-only: the whole team and its numbers, no actions.
 * The Super Admin's own account is not listed here and can't be changed from the app.
 */

/** Full name: letters and single spaces between words, 2-30 characters. */
const NAME_RE = /^(?=.{2,30}$)\p{L}+(?: \p{L}+)*$/u;
const NAME_MAX = 30;
const CODE_MAX = 10;
const USERNAME_MAX = 20;
const PASSWORD_MAX = 20;
/** Employee ID: letters, numbers, "_" and "-", with at least one letter (not only numbers). */
const CODE_RE = /^(?=.*[A-Za-z])[A-Za-z0-9_-]{1,10}$/;
const CODE_MSG = 'Employee ID can only contain letters, numbers, "_" and "-", and must include at least one letter. Maximum 10 characters.';
/** Username: 3-20 characters, starts with a letter, then letters, numbers, "_", "." or "-". */
const USERNAME_RE = /^[A-Za-z][A-Za-z0-9_.-]{2,19}$/;
const USERNAME_MSG = 'Username must be 3-20 characters, start with a letter, and use only letters, numbers, "_", "." or "-".';

const opStats = (u: TeamMember) => u.stats as TeamOperatorStats | null;
const supStats = (u: TeamMember) => u.stats as TeamSupervisorStats | null;

interface AdminUserManagementProps {
  /** True for the Super Admin: add / edit / delete team members. False: view only. */
  canManage: boolean;
}

export const AdminUserManagement: React.FC<AdminUserManagementProps> = ({ canManage }) => {
  // One page per table, loaded from the server; reloadKey re-reads all three after a change.
  const [opPage, setOpPage] = useState(1);
  const [supPage, setSupPage] = useState(1);
  const [admPage, setAdmPage] = useState(1);
  const [reloadKey, setReloadKey] = useState(0);
  const opQ = useLiveFetch(() => fetchTeamPage('operator', opPage, PAGE_SIZE), `op|${opPage}|${reloadKey}`);
  const supQ = useLiveFetch(() => fetchTeamPage('supervisor', supPage, PAGE_SIZE), `sup|${supPage}|${reloadKey}`);
  const admQ = useLiveFetch(() => fetchTeamPage('admin', admPage, PAGE_SIZE), `adm|${admPage}|${reloadKey}`);
  const isLoading = !opQ.data && !supQ.data && !admQ.data && (opQ.loading || supQ.loading || admQ.loading);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'info' | 'error'; text: string } | null>(null);
  // Add / Edit Form State
  const [isFormOpen, setIsFormOpen] = useState<boolean>(false);
  const [editingUserId, setEditingUserId] = useState<number | null>(null);
  const [fullName, setFullName] = useState<string>('');
  const [empId, setEmpId] = useState<string>('');
  const [employeeId, setEmployeeId] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [role, setRole] = useState<UserRole>('operator');
  const [isActive, setIsActive] = useState<boolean>(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  // Opening the form (Add or Edit) scrolls up to it and puts the cursor in the first box.
  const formRef = useRef<HTMLFormElement | null>(null);
  const [formShowKey, setFormShowKey] = useState(0);
  useEffect(() => {
    if (!formShowKey) return;
    const form = formRef.current;
    if (!form) return;
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    form.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
  }, [formShowKey]);

  // Delete confirmation popup: the person being deleted, and whether the delete is running.
  const [deletingUser, setDeletingUser] = useState<User | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const loadUsers = async () => { setReloadKey((k) => k + 1); };

  const handleOpenAdd = () => {
    if (!canManage) return;
    setEditingUserId(null);
    setFullName('');
    setEmpId('');
    setEmployeeId('');
    setPassword('');
    setRole('operator');
    setIsActive(true);
    setFormError(null);
    setIsFormOpen(true);
    setFormShowKey((k) => k + 1);
  };

  const handleOpenEdit = (u: User) => {
    if (!canManage || isSuperAdmin(u.role)) return;
    setEditingUserId(u.user_id);
    setFullName(u.full_name);
    setEmpId(u.username);
    setEmployeeId(u.employee_id || '');
    setPassword('');
    setRole(u.role as UserRole);
    setIsActive(u.is_active);
    setFormError(null);
    setIsFormOpen(true);
    setFormShowKey((k) => k + 1);
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim()) {
      setFormError('Enter the full name.');
      return;
    }
    // empId holds the Username box.
    if (!empId.trim()) {
      setFormError('Enter the username.');
      return;
    }

    const cleanUsername = empId.trim().toLowerCase();
    const cleanName = fullName.trim().replace(/\s+/g, ' ');
    const cleanEmpNo = employeeId.trim();

    // Allowed characters. When editing, only changed values are checked, so older accounts
    // (e.g. a name with a ".") can still be edited. The server checks the same rules.
    const original = editingUserId ? [...operators, ...supervisors, ...admins].find((u) => u.user_id === editingUserId) : undefined;
    const changed = (now: string, before?: string | null) => !original || now.toLowerCase() !== (before || '').toLowerCase();
    if (changed(cleanName, original?.full_name) && !NAME_RE.test(cleanName)) {
      setFormError('Full name can only contain letters and spaces, 2 to 30 characters.');
      return;
    }
    if (cleanEmpNo && changed(cleanEmpNo, original?.employee_id) && !CODE_RE.test(cleanEmpNo)) {
      setFormError(CODE_MSG);
      return;
    }
    if (changed(cleanUsername, original?.username) && !USERNAME_RE.test(cleanUsername)) {
      setFormError(USERNAME_MSG);
      return;
    }

    // Quick check against the rows on screen; the server refuses a duplicate username anyway.
    const exists = [...operators, ...supervisors, ...admins].some((u) => u.user_id !== editingUserId && u.username.toLowerCase() === cleanUsername);
    if (exists) {
      setFormError(`Username "${cleanUsername}" is already taken.`);
      return;
    }

    try {
      setIsSubmitting(true);
      setFormError(null);

      if (editingUserId) {
        await updateUser(editingUserId, {
          username: cleanUsername,
          employee_id: employeeId.trim(),
          full_name: fullName.trim(),
          password: password.trim() || undefined,
          role: role,
        });
        // Toggle active status if changed
        const existing = [...operators, ...supervisors, ...admins].find((u) => u.user_id === editingUserId);
        if (existing && existing.is_active !== isActive) {
          if (isActive) await activateUser(editingUserId);
          else await deactivateUser(editingUserId);
        }
        setStatusMsg({ type: 'success', text: `${fullName} updated.` });
      } else {
        await createUser({
          username: cleanUsername,
          employee_id: employeeId.trim() || undefined,
          full_name: fullName.trim(),
          password: password.trim(),
          role: role,
        });
        setStatusMsg({ type: 'success', text: `${fullName} added as ${role}.` });
      }

      setIsFormOpen(false);
      await loadUsers();
    } catch (err: any) {
      setFormError(err.message || 'Failed to save user.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const closeDelete = useCallback(() => setDeletingUser(null), []);

  const handleConfirmDelete = async (u: User) => {
    try {
      setIsDeleting(true);
      await deleteUser(u.user_id);
      setDeletingUser(null);
      setStatusMsg({ type: 'info', text: `${u.full_name} deleted.` });
      await loadUsers();
    } catch (err: any) {
      setDeletingUser(null);
      setStatusMsg({ type: 'error', text: err.message || 'Failed to delete user.' });
    } finally {
      setIsDeleting(false);
    }
  };

  // The page of each table (the Super Admin's own account is not listed on the Team page).
  const operators = opQ.data?.items ?? [];
  const supervisors = supQ.data?.items ?? [];
  const admins = admQ.data?.items ?? [];
  const colCount = canManage ? 9 : 8;
  const pagerOf = (data: { total: number } | null, page: number, onPage: (p: number) => void) => {
    const total = data?.total ?? 0;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const cur = Math.min(page, pages);
    return { page: cur, pages, total, from: total === 0 ? 0 : (cur - 1) * PAGE_SIZE + 1, to: Math.min(total, cur * PAGE_SIZE), onPage };
  };
  const opPg = pagerOf(opQ.data, opPage, setOpPage);
  const supPg = pagerOf(supQ.data, supPage, setSupPage);
  const admPg = pagerOf(admQ.data, admPage, setAdmPage);

  // Download Excel (CSV), reference admTeamCsv
  const handleDownloadExcel = async () => {
    // The whole team (not just the pages on screen), with the same numbers.
    const [allOps, allSups] = await Promise.all([
      fetchTeamPage('operator', 1, 1000).catch(() => null),
      fetchTeamPage('supervisor', 1, 1000).catch(() => null),
    ]);
    if (!allOps || !allSups) { setStatusMsg({ type: 'error', text: 'Could not download the team. Please try again.' }); return; }
    const rows: (string | number)[][] = [['Role', 'Name', 'Username', 'Employee ID', 'Lots', 'Part items checked', 'Bad part items', 'Bad rate %', 'Approved', 'On hold', 'Rejected', 'Out of spec']];
    allOps.items.forEach((u) => {
      const r = opStats(u);
      rows.push(['Operator', u.full_name, u.username, u.employee_id || '', r?.lots ?? 0, r?.items ?? 0, r?.bad ?? 0, (r?.rate ?? 0).toFixed(2), '', '', '', '']);
    });
    allSups.items.forEach((u) => {
      const r = supStats(u);
      rows.push(['Supervisor', u.full_name, u.username, u.employee_id || '', r?.lots ?? 0, '', '', '', r?.approved ?? 0, r?.on_hold ?? 0, r?.rejected ?? 0, r?.out_of_spec ?? 0]);
    });
    const csvContent = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'lotsure-team.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  // Status + actions cells (reference admTeam acts()). Delete opens a confirmation popup.
  // View only (Admin): just the status. The Super Admin's own row never gets actions.
  const renderActs = (u: User) => {
    const status = (
      <td data-label="Status">
        <span className={`pill ${u.is_active ? 'ok' : 'neutral'}`}>{u.is_active ? 'Active' : 'Inactive'}</span>
      </td>
    );
    if (!canManage) return status;
    if (isSuperAdmin(u.role)) {
      return (
        <>
          {status}
          <td className="acts"><span className="sub">-</span></td>
        </>
      );
    }
    return (
      <>
        {status}
        <td className="acts">
          <button type="button" className="ibtn" onClick={() => handleOpenEdit(u)} title="Edit" aria-label={`Edit ${u.full_name}`}>
            <Pencil className="w-4 h-4" />
          </button>
          <button
            type="button"
            className="ibtn del"
            onClick={() => setDeletingUser(u)}
            title="Delete"
            aria-label={`Delete ${u.full_name}`}
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </td>
      </>
    );
  };

  const personCell = (u: User) => (
    <td className="ct-h">
      <div className="person">
        <span className="av">{u.full_name.charAt(0).toUpperCase()}</span>
        <span>
          <b>{u.full_name}</b>
          {u.employee_id && <small>{u.employee_id}</small>}
        </span>
      </div>
    </td>
  );
  const userCell = (u: User) => <td data-label="Username"><span className="sub">{u.username}</span></td>;

  // Team sections. The Super Admin sees Admins, Supervisors, Operators; the Admin sees Operators,
  // Supervisors, Admins.
  const operatorsSection = (
    <>
          {/* Operators */}
          <div className="sv-label">Operators</div>
          <div className="sv-card flush">
            <table className="vt sv-table ctable">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Username</th>
                  <th className="n">Lots</th>
                  <th className="n">Part items</th>
                  <th className="n">Bad</th>
                  <th className="n">Bad rate</th>
                  <th>Now</th>
                  <th>Status</th>
                  {canManage && <th className="acts">Action</th>}
                </tr>
              </thead>
              <tbody>
                {operators.length === 0 ? (
                  <tr><td colSpan={colCount} className="sub">No operators yet.</td></tr>
                ) : (
                  operators.map((u) => {
                    const r = opStats(u);
                    return (
                      <tr key={u.user_id}>
                        {personCell(u)}
                        {userCell(u)}
                        <td className="n" data-label="Lots">{r?.lots ?? 0}</td>
                        <td className="n" data-label="Part items">{(r?.items ?? 0).toLocaleString('en-IN')}</td>
                        <td className="n" data-label="Bad">{r?.bad ?? 0}</td>
                        <td className="n" data-label="Bad rate">{(r?.rate ?? 0).toFixed(2)}%</td>
                        <td data-label="Now">{r?.current ? <span className="pill info sm">Inspecting {r.current.done}/{r.current.qty}</span> : <span className="sub">Idle</span>}</td>
                        {renderActs(u)}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
            <Pager {...opPg} />
          </div>
    </>
  );

  const supervisorsSection = (
    <>
          {/* Supervisors */}
          <div className="sv-label">Supervisors</div>
          <div className="sv-card flush">
            <table className="vt sv-table ctable">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Username</th>
                  <th className="n">Lots</th>
                  <th className="n">Approved</th>
                  <th className="n">Rejected</th>
                  <th className="n">Out of spec</th>
                  <th>Now</th>
                  <th>Status</th>
                  {canManage && <th className="acts">Action</th>}
                </tr>
              </thead>
              <tbody>
                {supervisors.length === 0 ? (
                  <tr><td colSpan={colCount} className="sub">No supervisors yet.</td></tr>
                ) : (
                  supervisors.map((u) => {
                    const r = supStats(u);
                    return (
                      <tr key={u.user_id}>
                        {personCell(u)}
                        {userCell(u)}
                        <td className="n" data-label="Lots">{r?.lots ?? 0}</td>
                        <td className="n" data-label="Approved">{r?.approved ?? 0}</td>
                        <td className="n" data-label="Rejected">{r?.rejected ?? 0}</td>
                        <td className="n" data-label="Out of spec">{r?.out_of_spec ?? 0}</td>
                        <td data-label="Now">{r?.reviewing ? <span className="pill info sm">Reviewing</span> : <span className="sub">Idle</span>}</td>
                        {renderActs(u)}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
            <Pager {...supPg} />
          </div>
    </>
  );

  const adminsSection = (
    <>
          {/* Admins. The Super Admin can edit or delete them; an Admin sees them read-only. */}
          <div className="sv-label">Admins</div>
          <div className="sv-card flush">
            <table className="vt sv-table ctable">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Username</th>
                  <th>Status</th>
                  {canManage && <th className="acts">Action</th>}
                </tr>
              </thead>
              <tbody>
                {admins.length === 0 ? (
                  <tr><td colSpan={canManage ? 4 : 3} className="sub">No admins yet.</td></tr>
                ) : (
                  admins.map((u) => (
                    <tr key={u.user_id}>
                      {personCell(u)}
                      {userCell(u)}
                      {renderActs(u)}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            <Pager {...admPg} />
          </div>
    </>
  );

  if (isLoading) {
    return (
      <div className="sv-page team-page">
        <div className="adm-loading">
          <div className="adm-spin" />
          Loading team members...
        </div>
      </div>
    );
  }

  return (
    <div className="sv-page team-page">
      {/* Title + Download Excel + Add user (reference .sv-hello) */}
      <div className="sv-hello">
        <h2>Team</h2>
        <div className="rowbtns">
          <button type="button" className="btn" onClick={handleDownloadExcel}><Download className="w-4 h-4" /> Download Excel</button>
          {canManage && !isFormOpen && (
            <button type="button" className="btn primary" onClick={handleOpenAdd}><Plus className="w-4 h-4" /> Add User</button>
          )}
        </div>
      </div>

      {/* Add / edit form (reference .sv-card.uform with .ugrid) */}
      {canManage && isFormOpen && (
        <form ref={formRef} className="sv-card uform" style={{ scrollMarginTop: 96 }} onSubmit={handleSaveUser}>
          <div className="ugrid">
            <label>
              Full name
              <input type="text" required maxLength={NAME_MAX} value={fullName} onChange={(e) => setFullName(e.target.value.replace(/[^\p{L} ]/gu, ''))} placeholder="e.g. Kiran Rao" />
            </label>
            <label>
              Employee ID
              <input type="text" maxLength={CODE_MAX} value={employeeId} onChange={(e) => setEmployeeId(e.target.value.replace(/[^A-Za-z0-9_-]/g, '').toUpperCase())} placeholder="e.g. EMP-1042" />
            </label>
            <label>
              Role
              <select value={role} onChange={(e) => setRole(e.target.value as UserRole)}>
                <option value="operator">Operator</option>
                <option value="supervisor">Supervisor</option>
                <option value="admin">Admin</option>
              </select>
            </label>
            <label>
              Status
              <select value={isActive ? 'active' : 'inactive'} onChange={(e) => setIsActive(e.target.value === 'active')}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </label>
            <label>
              Username
              <input type="text" required maxLength={USERNAME_MAX} value={empId} onChange={(e) => setEmpId(e.target.value.replace(/[^A-Za-z0-9_.-]/g, ''))} placeholder="e.g. kiran.rao" />
            </label>
            <label>
              {editingUserId ? 'New password' : 'Password'}
              <input
                type="text"
                required={!editingUserId}
                value={password}
                maxLength={PASSWORD_MAX}
                onChange={(e) => setPassword(e.target.value.replace(/\s/g, ''))}
                placeholder={editingUserId ? 'Leave blank to keep current' : 'Set a password'}
              />
            </label>
          </div>

          {formError && <p className="err">{formError}</p>}

          <div className="rowbtns">
            <button type="button" className="btn" onClick={() => setIsFormOpen(false)}>Cancel</button>
            <button type="submit" className="btn primary" disabled={isSubmitting}>
              {isSubmitting ? 'Saving...' : editingUserId ? 'Save changes' : 'Create'}
            </button>
          </div>
        </form>
      )}

      {/* Status message (reference .listmsg) */}
      {statusMsg && (
        <div className={statusMsg.type === 'error' ? 'errmsg' : `listmsg ${statusMsg.type === 'info' ? 'info' : ''}`} role="status">
          {statusMsg.type === 'success' && <CheckCircle2 className="w-4 h-4" />}
          {statusMsg.type === 'error' && <AlertCircle className="w-4 h-4" />}
          <span>{statusMsg.text}</span>
          <button type="button" className="msgx" onClick={() => setStatusMsg(null)} aria-label="Dismiss">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {canManage ? (
        <>{adminsSection}{supervisorsSection}{operatorsSection}</>
      ) : (
        <>{operatorsSection}{supervisorsSection}{adminsSection}</>
      )}

      <p className="sub foot">
        All-time numbers. Only active users can sign in.
        {!canManage && ' View only: team members are added and changed by the Super Admin.'}
      </p>

      {/* Delete confirmation popup */}
      {deletingUser && (
        <ConfirmDialog
          title={`Delete ${deletingUser.full_name}?`}
          confirmLabel="Delete"
          danger
          busy={isDeleting}
          onConfirm={() => handleConfirmDelete(deletingUser)}
          onCancel={closeDelete}
        >
          <b>{deletingUser.full_name}</b> ({deletingUser.username}{deletingUser.employee_id ? ` · ${deletingUser.employee_id}` : ''}) will be removed from the team
          and won't be able to sign in. This can't be undone.
        </ConfirmDialog>
      )}
    </div>
  );
};

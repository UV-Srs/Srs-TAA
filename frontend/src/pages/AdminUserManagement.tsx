import React, { useState, useEffect, useMemo } from 'react';
import '../admin/team.css';
import { User, UserRole } from '../types';
import { apiRequest, fetchUsers, createUser, updateUser, deactivateUser, activateUser, deleteUser } from '../api';
import { CheckCircle2, AlertCircle, X, Pencil, Trash2, Download, Plus } from 'lucide-react';
import type { Lot, Workspace } from '../supervisor/data/types';
import { doneN, stats } from '../supervisor/logic/rules';
import { Pager, usePagination } from '../components/Pager';
import { isSuperAdmin } from '../lib/roles';

/**
 * Admin Team page, as the reference design's admTeam(): Operators and Supervisors tables with
 * all-time numbers from the live lot data (/api/supervisor/workspace, read-only), the add / edit
 * form, inline delete confirmation, and the team Excel (CSV) download.
 *
 * Only the Super Admin (canManage) can add, edit, activate / deactivate or delete team members,
 * including Admins. An Admin sees the same page read-only: the whole team and its numbers, no actions.
 * The Super Admin's own account is not listed here and can't be changed from the app.
 */

const isBadPart = (p: Lot['parts'][number]): p is Extract<NonNullable<Lot['parts'][number]>, { r: 'NG' }> => !!p && p.r === 'NG';

interface OpNums { lots: number; items: number; bad: number; rate: number; cur: Lot | undefined }
interface SupNums { lots: number; ap: number; oh: number; rj: number; oos: number; cur: Lot | undefined }

interface AdminUserManagementProps {
  /** True for the Super Admin: add / edit / delete team members. False: view only. */
  canManage: boolean;
}

export const AdminUserManagement: React.FC<AdminUserManagementProps> = ({ canManage }) => {
  const [users, setUsers] = useState<User[]>([]);
  const [ws, setWs] = useState<Workspace | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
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

  // Inline delete confirmation state (user_id)
  const [deletingUserId, setDeletingUserId] = useState<number | null>(null);

  useEffect(() => {
    loadUsers();
  }, []);

  const loadUsers = async () => {
    try {
      setIsLoading(true);
      const [res, wsp] = await Promise.all([
        fetchUsers(),
        apiRequest<Workspace>('/api/supervisor/workspace').catch(() => null),
      ]);
      setUsers(res);
      setWs(wsp);
    } catch (err: any) {
      console.error('Failed to load users:', err);
    } finally {
      setIsLoading(false);
    }
  };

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
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim()) {
      setFormError('Enter the full name.');
      return;
    }
    if (!empId.trim()) {
      setFormError('Enter the employee ID.');
      return;
    }

    const cleanUsername = empId.trim().toLowerCase();

    const exists = users.some((u) => u.user_id !== editingUserId && u.username.toLowerCase() === cleanUsername);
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
        const existing = users.find((u) => u.user_id === editingUserId);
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

  const handleConfirmDelete = async (u: User) => {
    try {
      await deleteUser(u.user_id);
      setDeletingUserId(null);
      setStatusMsg({ type: 'info', text: `${u.full_name} deleted.` });
      await loadUsers();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to delete user.' });
    }
  };

  // Split users by role
  const operators = useMemo(() => users.filter((u) => u.role === 'operator'), [users]);
  const supervisors = useMemo(() => users.filter((u) => u.role === 'supervisor'), [users]);
  // Admins only: the Super Admin's own account is not listed on the Team page.
  const admins = useMemo(() => users.filter((u) => u.role === 'admin'), [users]);
  const colCount = canManage ? 8 : 7;
  const opPg = usePagination(operators);
  const supPg = usePagination(supervisors);
  const admPg = usePagination(admins);

  /* All-time numbers per person (reference teamNums(true)), keyed by user id. */
  const nums = useMemo(() => {
    const lots = ws?.lots ?? [];
    const insp = lots.filter((l) => l.op);
    const rev = lots.filter((l) => l.sup && (l.status === 'completed' || l.status === 'onhold'));
    const ng = (l: Lot) => l.parts.filter(isBadPart).length;
    const dec = (ls: Lot[], v: string) => ls.reduce((a, l) => a + l.parts.filter((p) => isBadPart(p) && p.disp === v).length, 0);
    const op: Record<number, OpNums> = {};
    const sup: Record<number, SupNums> = {};
    users.forEach((u) => {
      if (u.role === 'operator') {
        const ls = insp.filter((l) => l.op?.by?.id === u.user_id);
        const items = ls.reduce((a, l) => a + l.qty, 0);
        const bad = ls.reduce((a, l) => a + ng(l), 0);
        op[u.user_id] = {
          lots: ls.length, items, bad, rate: items ? (bad / items) * 100 : 0,
          cur: lots.find((l) => l.status === 'operator' && l.opBy?.id === u.user_id),
        };
      } else if (u.role === 'supervisor') {
        const ls = rev.filter((l) => l.sup?.by?.id === u.user_id);
        sup[u.user_id] = {
          lots: ls.length, ap: dec(ls, 'Approved'), oh: dec(ls, 'On hold'), rj: dec(ls, 'Rejected'),
          oos: ws ? ls.reduce((a, l) => a + stats(ws, l).bad.length, 0) : 0,
          cur: lots.find((l) => l.lockBy?.id === u.user_id && (l.status === 'supervisor' || l.status === 'onhold')),
        };
      }
    });
    return { op, sup };
  }, [ws, users]);

  // Download Excel (CSV), reference admTeamCsv
  const handleDownloadExcel = () => {
    const rows: (string | number)[][] = [['Role', 'Name', 'Employee ID', 'Lots', 'Part items checked', 'Bad part items', 'Bad rate %', 'Approved', 'On hold', 'Rejected', 'Out of spec']];
    operators.forEach((u) => {
      const r = nums.op[u.user_id];
      rows.push(['Operator', u.full_name, u.employee_id || u.username, r?.lots ?? 0, r?.items ?? 0, r?.bad ?? 0, (r?.rate ?? 0).toFixed(2), '', '', '', '']);
    });
    supervisors.forEach((u) => {
      const r = nums.sup[u.user_id];
      rows.push(['Supervisor', u.full_name, u.employee_id || u.username, r?.lots ?? 0, '', '', '', r?.ap ?? 0, r?.oh ?? 0, r?.rj ?? 0, r?.oos ?? 0]);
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

  // Status + actions cells, with the inline delete confirmation (reference admTeam acts()).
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
    if (deletingUserId === u.user_id) {
      return (
        <td className="acts" colSpan={2}>
          <span className="sub">Delete {u.full_name}?</span>{' '}
          <button type="button" className="btn" onClick={() => setDeletingUserId(null)}>Cancel</button>
          <button type="button" className="btn danger" onClick={() => handleConfirmDelete(u)}>Delete</button>
        </td>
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
            onClick={() => setDeletingUserId(u.user_id)}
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
          <small>{u.employee_id || u.username}</small>
        </span>
      </div>
    </td>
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
        <form className="sv-card uform" onSubmit={handleSaveUser}>
          <div className="ugrid">
            <label>
              Full name
              <input type="text" required value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="e.g. Kiran Rao" />
            </label>
            <label>
              Employee ID
              <input type="text" value={employeeId} onChange={(e) => setEmployeeId(e.target.value.toUpperCase())} placeholder="e.g. EMP-1042" />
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
              <input type="text" required value={empId} onChange={(e) => setEmpId(e.target.value)} placeholder="e.g. kiran.rao" />
            </label>
            <label>
              {editingUserId ? 'New password' : 'Password'}
              <input
                type="text"
                required={!editingUserId}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={editingUserId ? 'Leave blank to keep current' : 'Set a password'}
              />
            </label>
          </div>

          {formError && <p className="err">{formError}</p>}

          <div className="rowbtns">
            <button type="button" className="btn" onClick={() => setIsFormOpen(false)}>Cancel</button>
            <button type="submit" className="btn primary" disabled={isSubmitting}>
              {isSubmitting ? 'Saving...' : editingUserId ? 'Save changes' : 'Add user'}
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

      {/* Operators */}
      <div className="sv-label">Operators</div>
      <div className="sv-card flush">
        <table className="vt sv-table ctable">
          <thead>
            <tr>
              <th>Name</th>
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
              opPg.pageItems.map((u) => {
                const r = nums.op[u.user_id];
                return (
                  <tr key={u.user_id}>
                    {personCell(u)}
                    <td className="n" data-label="Lots">{r?.lots ?? 0}</td>
                    <td className="n" data-label="Part items">{(r?.items ?? 0).toLocaleString('en-IN')}</td>
                    <td className="n" data-label="Bad">{r?.bad ?? 0}</td>
                    <td className="n" data-label="Bad rate">{(r?.rate ?? 0).toFixed(2)}%</td>
                    <td data-label="Now">{r?.cur ? <span className="pill info sm">Inspecting {doneN(r.cur)}/{r.cur.qty}</span> : <span className="sub">Idle</span>}</td>
                    {renderActs(u)}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
        <Pager page={opPg.page} pages={opPg.pages} total={opPg.total} from={opPg.from} to={opPg.to} onPage={opPg.setPage} />
      </div>

      {/* Supervisors */}
      <div className="sv-label">Supervisors</div>
      <div className="sv-card flush">
        <table className="vt sv-table ctable">
          <thead>
            <tr>
              <th>Name</th>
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
              supPg.pageItems.map((u) => {
                const r = nums.sup[u.user_id];
                return (
                  <tr key={u.user_id}>
                    {personCell(u)}
                    <td className="n" data-label="Lots">{r?.lots ?? 0}</td>
                    <td className="n" data-label="Approved">{r?.ap ?? 0}</td>
                    <td className="n" data-label="Rejected">{r?.rj ?? 0}</td>
                    <td className="n" data-label="Out of spec">{r?.oos ?? 0}</td>
                    <td data-label="Now">{r?.cur ? <span className="pill info sm">Reviewing</span> : <span className="sub">Idle</span>}</td>
                    {renderActs(u)}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
        <Pager page={supPg.page} pages={supPg.pages} total={supPg.total} from={supPg.from} to={supPg.to} onPage={supPg.setPage} />
      </div>

      {/* Admins. The Super Admin can edit or delete them; an Admin sees them read-only. */}
      <div className="sv-label">Admins</div>
      <div className="sv-card flush">
        <table className="vt sv-table ctable">
          <thead>
            <tr>
              <th>Name</th>
              <th>Status</th>
              {canManage && <th className="acts">Action</th>}
            </tr>
          </thead>
          <tbody>
            {admins.length === 0 ? (
              <tr><td colSpan={canManage ? 3 : 2} className="sub">No admins yet.</td></tr>
            ) : (
              admPg.pageItems.map((u) => (
                <tr key={u.user_id}>
                  {personCell(u)}
                  {renderActs(u)}
                </tr>
              ))
            )}
          </tbody>
        </table>
        <Pager page={admPg.page} pages={admPg.pages} total={admPg.total} from={admPg.from} to={admPg.to} onPage={admPg.setPage} />
      </div>

      <p className="sub foot">
        All-time numbers. Only active users can sign in.
        {!canManage && ' View only: team members are added and changed by the Super Admin.'}
      </p>
    </div>
  );
};

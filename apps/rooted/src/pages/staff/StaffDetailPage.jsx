import { useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { useAuth } from '../../contexts/useAuth.js';
import { Badge } from '../../components/ui/Badge.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { Input } from '../../components/ui/Input.jsx';
import { LoginBadge } from '../../components/ui/LoginBadge.jsx';
import TeachesList from '../../components/academic/TeachesList.jsx';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '../../components/ui/dialog.jsx';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import { formatDate } from '../../utils/intl.js';

const selectCls =
  'h-9 w-full rounded-lg border border-input bg-transparent px-3 py-1 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50';

function statusVariant(status) {
  if (status === 'active') return 'success';
  if (status === 'on_leave') return 'warning';
  if (status === 'resigned' || status === 'terminated') return 'danger';
  return 'default';
}

function getStaffStatusTransitions(t) {
  return {
    active: [
      { to: 'on_leave', label: t('staff.detail.transitions.markOnLeave') },
      { to: 'resigned', label: t('staff.detail.transitions.markResigned') },
      { to: 'terminated', label: t('staff.detail.transitions.terminate') },
    ],
    on_leave: [
      { to: 'active', label: t('staff.detail.transitions.markActive') },
      { to: 'resigned', label: t('staff.detail.transitions.markResigned') },
      { to: 'terminated', label: t('staff.detail.transitions.terminate') },
    ],
    resigned: [{ to: 'active', label: t('staff.detail.transitions.reactivate') }],
    terminated: [{ to: 'active', label: t('staff.detail.transitions.reactivate') }],
  };
}

function EditStaffModal({ open, onOpenChange, staff }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    firstName: staff.firstName || '',
    lastName: staff.lastName || '',
    employeeId: staff.employeeId || '',
    designation: staff.designation || '',
    department: staff.department || '',
    phone: staff.phone || '',
    address: staff.address || '',
    dateOfBirth: staff.dateOfBirth ? staff.dateOfBirth.slice(0, 10) : '',
    gender: staff.gender || '',
  });
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: (data) => api.patch(`/staff/members/${staff._id}`, data).then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['staff-member', staff._id] });
      queryClient.invalidateQueries({ queryKey: ['staff-members'] });
      onOpenChange(false);
      setError('');
    },
    onError: (err) => setError(err.response?.data?.error || t('staff.detail.updateFailed')),
  });

  function update(field) {
    return (e) => setForm((f) => ({ ...f, [field]: e.target.value }));
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('staff.detail.editModalTitle')}</DialogTitle>
        </DialogHeader>
        <form
          id="edit-staff"
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate(form);
          }}
          className="flex flex-col gap-4"
        >
          <Input
            label={t('staff.detail.firstName')}
            value={form.firstName}
            onChange={update('firstName')}
            required
          />
          <Input
            label={t('staff.detail.lastName')}
            value={form.lastName}
            onChange={update('lastName')}
            required
          />
          <Input
            label={t('staff.detail.employeeId')}
            value={form.employeeId}
            onChange={update('employeeId')}
          />
          <Input
            label={t('staff.detail.designation')}
            value={form.designation}
            onChange={update('designation')}
          />
          <Input
            label={t('staff.detail.department')}
            value={form.department}
            onChange={update('department')}
          />
          <Input label={t('staff.detail.phone')} value={form.phone} onChange={update('phone')} />
          <Input
            label={t('staff.detail.address')}
            value={form.address}
            onChange={update('address')}
          />
          <Input
            label={t('staff.detail.dateOfBirth')}
            type="date"
            value={form.dateOfBirth}
            onChange={update('dateOfBirth')}
          />
          <div className="flex flex-col gap-1.5">
            <label className="text-sm font-medium">{t('staff.detail.gender')}</label>
            <select value={form.gender} onChange={update('gender')} className={selectCls}>
              <option value="">{t('staff.detail.selectPlaceholder')}</option>
              <option value="male">{t('staff.detail.male')}</option>
              <option value="female">{t('staff.detail.female')}</option>
              <option value="other">{t('staff.detail.other')}</option>
            </select>
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="edit-staff" disabled={mutation.isPending}>
            {mutation.isPending ? t('common.saving') : t('staff.detail.saveChanges')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StatusChangeDialog({ open, onOpenChange, staffId, targetStatus, label }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () =>
      api
        .patch(`/staff/members/${staffId}`, { employmentStatus: targetStatus })
        .then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['staff-member', staffId] });
      queryClient.invalidateQueries({ queryKey: ['staff-members'] });
      onOpenChange(false);
      setError('');
    },
    onError: (err) => setError(err.response?.data?.error || t('staff.detail.updateStatusFailed')),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{label}?</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          {t('staff.detail.statusChangeDescription')} <strong>{targetStatus}</strong>.
        </p>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => mutation.mutate()} disabled={mutation.isPending}>
            {mutation.isPending ? t('common.saving') : t('common.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DocumentsPanel({ staff, canWrite }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const fileRef = useRef(null);
  const [error, setError] = useState('');

  const uploadMutation = useMutation({
    mutationFn: (file) => {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('name', file.name);
      return api
        .post(`/staff/members/${staff._id}/documents`, fd, {
          headers: { 'Content-Type': 'multipart/form-data' },
        })
        .then((r) => r.data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['staff-member', staff._id] });
      setError('');
    },
    onError: (err) => setError(err.response?.data?.error || t('staff.detail.uploadFailed')),
  });

  async function download(index) {
    setError('');
    try {
      const { data } = await api.get(`/staff/members/${staff._id}/documents/${index}/download`);
      window.open(data.url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setError(err.response?.data?.error || t('staff.detail.downloadLinkFailed'));
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {staff.documents?.length > 0 ? (
        staff.documents.map((doc, i) => (
          <div key={i} className="flex items-center justify-between text-sm">
            <span>{doc.name}</span>
            <Button variant="outline" size="sm" onClick={() => download(i)}>
              {t('staff.detail.download')}
            </Button>
          </div>
        ))
      ) : (
        <p className="text-sm text-muted-foreground">{t('staff.detail.noDocuments')}</p>
      )}
      {canWrite && (
        <>
          <input
            ref={fileRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.[0]) uploadMutation.mutate(e.target.files[0]);
              e.target.value = '';
            }}
          />
          <Button
            variant="outline"
            size="sm"
            className="self-start mt-1"
            onClick={() => fileRef.current?.click()}
            disabled={uploadMutation.isPending}
          >
            {uploadMutation.isPending
              ? t('staff.detail.uploading')
              : t('staff.detail.uploadDocument')}
          </Button>
        </>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

function LoginPanel({ staff }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const perms = user?.permissions ?? [];
  const canAssignRole = perms.includes('roles:write') && perms.includes('roles:read');
  const queryClient = useQueryClient();
  const [roleId, setRoleId] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const { data: roles = [] } = useQuery({
    queryKey: ['tenant-roles'],
    queryFn: () => api.get('/tenant/roles').then((r) => r.data),
    enabled: canAssignRole && staff.login === 'none',
  });
  // Teacher is what most staff are, so it is the starting choice.
  const chosen = roleId || roles.find((r) => r.templateKey === 'teacher')?._id || '';

  const give = useMutation({
    mutationFn: () => api.post(`/staff/members/${staff._id}/login`, { roleIds: [chosen] }),
    onSuccess: ({ data }) => {
      setError('');
      setMessage(t(data.pending ? 'staff.detail.loginCreated' : 'staff.detail.loginGiven'));
      queryClient.invalidateQueries({ queryKey: ['staff-member', staff._id] });
      queryClient.invalidateQueries({ queryKey: ['staff-members'] });
    },
    onError: (err) => setError(err.response?.data?.error || t('staff.detail.loginFailed')),
  });

  const sendLink = useMutation({
    mutationFn: () => api.post(`/staff/members/${staff._id}/login/send`),
    onSuccess: () => {
      setError('');
      setMessage(t('staff.detail.loginSent'));
    },
    onError: (err) => setError(err.response?.data?.error || t('staff.detail.sendFailed')),
  });
  const canSend = perms.includes('staff:write');

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <LoginBadge state={staff.login} />
        {staff.login === 'pending' && canSend && (
          <Button
            variant="outline"
            size="sm"
            disabled={sendLink.isPending}
            onClick={() => sendLink.mutate()}
          >
            {t('staff.detail.sendLoginEmail')}
          </Button>
        )}
      </div>
      {staff.login === 'none' &&
        (canAssignRole ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              give.mutate();
            }}
          >
            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-medium" htmlFor="staff-login-role">
                {t('staff.directory.loginRole')}
              </label>
              <select
                id="staff-login-role"
                value={chosen}
                onChange={(e) => setRoleId(e.target.value)}
                className={selectCls}
              >
                {roles.map((r) => (
                  <option key={r._id} value={r._id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
            <Button type="submit" size="sm" disabled={!chosen || give.isPending}>
              {t('staff.detail.giveLogin')}
            </Button>
          </form>
        ) : (
          <p className="text-xs text-muted-foreground">{t('staff.detail.loginNeedsRoles')}</p>
        ))}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

export default function StaffDetailPage() {
  const { t } = useTranslation();
  const { id } = useParams();
  const { user } = useAuth();
  const permissions = user?.permissions ?? [];
  const canWrite = permissions.includes('staff:write');
  const [showEdit, setShowEdit] = useState(false);
  const [statusTarget, setStatusTarget] = useState(null);

  const {
    data: staff,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['staff-member', id],
    queryFn: () => api.get(`/staff/members/${id}`).then((r) => r.data),
  });

  if (isLoading)
    return <p className="text-muted-foreground">{t('staff.detail.loadingStaffMember')}</p>;
  if (error || !staff)
    return <p className="text-destructive">{t('staff.detail.loadFailedStaffMember')}</p>;

  const transitions = getStaffStatusTransitions(t)[staff.employmentStatus] ?? [];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={`${staff.firstName} ${staff.lastName}`}
        description={staff.employeeId}
        backTo="/staff"
        backLabel={t('staff.detail.backToList')}
        action={
          canWrite && (
            <Button className="w-full sm:w-auto" onClick={() => setShowEdit(true)}>
              {t('common.edit')}
            </Button>
          )
        }
      />

      <div className="flex flex-wrap items-center gap-3">
        <Badge variant={statusVariant(staff.employmentStatus)}>{staff.employmentStatus}</Badge>
        <span className="text-sm text-muted-foreground">
          {staff.designation || '—'} · {staff.department || '—'}
        </span>
        {canWrite &&
          transitions.map((transition) => (
            <Button
              key={transition.to}
              variant="outline"
              size="sm"
              onClick={() => setStatusTarget(transition)}
            >
              {transition.label}
            </Button>
          ))}
      </div>

      <div className="grid gap-6 sm:grid-cols-2">
        <div className="rounded-lg border border-border p-4">
          <h2 className="mb-3 text-sm font-semibold">{t('staff.detail.profileHeading')}</h2>
          <div className="flex flex-col gap-1 text-sm">
            <p>{t('staff.detail.phoneLabel', { value: staff.phone || '—' })}</p>
            <p>{t('staff.detail.addressLabel', { value: staff.address || '—' })}</p>
            <p>
              {t('staff.detail.dateOfBirthLabel', {
                value: staff.dateOfBirth ? formatDate(staff.dateOfBirth) : '—',
              })}
            </p>
            <p>{t('staff.detail.genderLabel', { value: staff.gender || '—' })}</p>
            <p>
              {t('staff.detail.joiningDateLabel', {
                value: staff.joiningDate ? formatDate(staff.joiningDate) : '—',
              })}
            </p>
            {canWrite && (
              <>
                <p>{t('staff.detail.governmentIdLabel', { value: staff.governmentId || '—' })}</p>
                <p>{t('staff.detail.bankAccountLabel', { value: staff.bankAccount || '—' })}</p>
              </>
            )}
          </div>
        </div>

        {canWrite && staff.login && (
          <div className="rounded-lg border border-border p-4">
            <h2 className="mb-3 text-sm font-semibold">{t('staff.detail.loginHeading')}</h2>
            <LoginPanel staff={staff} />
          </div>
        )}
        {staff.userId && permissions.includes('students:read') && (
          <div className="rounded-lg border border-border p-4">
            <h2 className="mb-3 text-sm font-semibold">{t('staff.detail.teachesHeading')}</h2>
            <TeachesList userId={staff.userId} />
          </div>
        )}
        <div className="rounded-lg border border-border p-4">
          <h2 className="mb-3 text-sm font-semibold">{t('staff.detail.documentsHeading')}</h2>
          <DocumentsPanel staff={staff} canWrite={canWrite} />
        </div>
      </div>

      {showEdit && <EditStaffModal open={showEdit} onOpenChange={setShowEdit} staff={staff} />}
      {statusTarget && (
        <StatusChangeDialog
          open={Boolean(statusTarget)}
          onOpenChange={(v) => !v && setStatusTarget(null)}
          staffId={id}
          targetStatus={statusTarget.to}
          label={statusTarget.label}
        />
      )}
    </div>
  );
}

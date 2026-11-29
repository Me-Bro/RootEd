import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Check, ChevronRight, Circle } from 'lucide-react';
import { hasSeats, isModuleEnabled } from '@rooted/shared/utils';
import api from '../../lib/api.js';
import { useAuth } from '../../contexts/useAuth.js';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../ui/Card.jsx';
import { Button } from '../ui/Button.jsx';
import { setupSteps } from '../../utils/setupSteps.js';

const get = (url, params) => api.get(url, { params }).then((r) => r.data);

// Per user and tenant, per device. localStorage can be unavailable (private mode): then the
// card just comes back next visit.
const dismissKey = (userId, tenantId) => `setup-checklist-dismissed:${userId}:${tenantId}`;

function readDismissed(key) {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function useSetupQuery(key, url, params, enabled) {
  return useQuery({ queryKey: ['setup', key], queryFn: () => get(url, params), enabled });
}

/**
 * What a new school (or study center) still has to set up, in order, for tenant admins. Once every
 * step is done it collapses to one line the admin can expand again; "Dismiss" hides it for good on
 * this device. A failed or slow query hides the card: it is a nudge, never a blocker.
 */
export default function SetupChecklist() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const storageKey = dismissKey(user?._id, user?.tenantId);
  const [dismissedKey, setDismissedKey] = useState(() =>
    readDismissed(storageKey) ? storageKey : null
  );
  const [expanded, setExpanded] = useState(false);
  const dismissed = dismissedKey === storageKey;
  const dismiss = () => {
    setDismissedKey(storageKey);
    try {
      localStorage.setItem(storageKey, '1');
    } catch {
      // not persisted; hidden until the next visit
    }
  };
  const isAdmin = (user?.permissions ?? []).includes('tenant:admin');
  const staffEnabled = isModuleEnabled(user, 'staff');
  const feeEnabled = isModuleEnabled(user, 'fee');
  // A study center has its own steps (shift, seats, plan, members): no terms, subjects or
  // teaching, and its academic year is created for it.
  const seats = hasSeats(user?.orgType);
  const school = isAdmin && !seats;
  const centre = isAdmin && seats;

  const years = useSetupQuery('years', '/academic/years', undefined, school);
  const terms = useSetupQuery('terms', '/academic/terms', undefined, school);
  const classes = useSetupQuery('classes', '/academic/classes', { includeSections: true }, isAdmin);
  const subjects = useSetupQuery('subjects', '/academic/subjects', undefined, school);
  const staff = useSetupQuery('staff', '/staff/members', { limit: 1 }, school && staffEnabled);
  const assignments = useSetupQuery('teaching', '/academic/subject-teachers', undefined, school);
  const students = useSetupQuery('students', '/academic/students', { limit: 1 }, isAdmin);
  const seatList = useSetupQuery('seats', '/academic/seats', undefined, centre);
  const plans = useSetupQuery('plans', '/fee/structures', undefined, centre && feeEnabled);
  const allocations = useSetupQuery('allocations', '/academic/seat-allocations', undefined, centre);
  // One row is enough: the step only asks whether any member is on a monthly or weekly plan.
  const assignedPlans = useSetupQuery(
    'assignedPlans',
    '/fee/assignments',
    { hasPlan: true, limit: 1 },
    centre && feeEnabled
  );
  const payments = useSetupQuery('payments', '/fee/payments', { limit: 1 }, centre && feeEnabled);

  const required = seats
    ? [
        classes,
        seatList,
        students,
        allocations,
        ...(feeEnabled ? [plans, assignedPlans, payments] : []),
      ]
    : [years, terms, classes, subjects, assignments, students, ...(staffEnabled ? [staff] : [])];
  if (!isAdmin || required.some((q) => !q.isSuccess)) return null;

  const steps = setupSteps({
    seats,
    years: years.data ?? [],
    terms: terms.data ?? [],
    classes: classes.data,
    subjects: subjects.data ?? [],
    staffTotal: staffEnabled && !seats ? staff.data.total : undefined,
    assignments: assignments.data ?? [],
    studentsTotal: students.data.total,
    seatCount: seatList.data?.length ?? 0,
    planCount: feeEnabled ? plans.data?.filter((f) => f.plan || f.cycle).length : undefined,
    allocationCount: allocations.data?.length ?? 0,
    assignedPlanCount: feeEnabled ? assignedPlans.data?.length : undefined,
    paymentCount: feeEnabled ? payments.data?.length : undefined,
  });
  const doneCount = steps.filter((s) => s.done).length;
  if (dismissed) return null;
  const complete = doneCount === steps.length;
  const open = !complete || expanded;

  return (
    <Card data-testid="setup-checklist">
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {complete
            ? t('dashboard.setup.complete')
            : t(seats ? 'dashboard.setup.titleCentre' : 'dashboard.setup.title')}
        </CardTitle>
        <CardDescription>
          {t('dashboard.setup.progress', { done: doneCount, total: steps.length })}
        </CardDescription>
        <CardAction className="flex gap-1">
          {complete && (
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={open}
              onClick={() => setExpanded((e) => !e)}
            >
              {t(open ? 'dashboard.setup.hide' : 'dashboard.setup.show')}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={dismiss}>
            {t('dashboard.setup.dismiss')}
          </Button>
        </CardAction>
      </CardHeader>
      {open && (
        <CardContent>
          <ol className="flex flex-col gap-3">
            {steps.map(({ key, done, to }) => {
              const hintId = `setup-step-${key}-hint`;
              return (
                <li key={key} className="text-sm">
                  <Link
                    to={to}
                    aria-describedby={done ? undefined : hintId}
                    className="-mx-2 flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    {done ? (
                      <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                    ) : (
                      <Circle
                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <span className={done ? 'text-muted-foreground line-through' : 'font-medium'}>
                        {t(`dashboard.setup.${key}.title`)}
                      </span>
                      <span className="sr-only">
                        {done ? t('dashboard.setup.done') : t('dashboard.setup.todo')}
                      </span>
                      {!done && (
                        <p id={hintId} className="text-xs text-muted-foreground">
                          {t(`dashboard.setup.${key}.hint`)}
                        </p>
                      )}
                    </div>
                    <ChevronRight
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  </Link>
                </li>
              );
            })}
          </ol>
        </CardContent>
      )}
    </Card>
  );
}

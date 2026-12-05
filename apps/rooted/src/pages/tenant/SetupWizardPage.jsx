import { useState } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { hasOneTierBatches, isBatchOrgType } from '@rooted/shared/utils';
import { createStaffMemberSchema } from '@rooted/shared/schemas';
import api from '../../lib/api.js';
import { useAuth } from '../../contexts/useAuth.js';
import { Button } from '../../components/ui/Button.jsx';
import { Input } from '../../components/ui/Input.jsx';
import { formResolver, applyServerErrors } from '../../lib/formValidation.js';

const STEPS = [
  { id: 1, label: 'School Details' },
  { id: 2, label: 'Academic Year' },
  { id: 3, label: 'Class & Section' },
  { id: 4, label: 'Invite Staff' },
];

function ProgressBar({ currentStep, total }) {
  const pct = ((currentStep - 1) / (total - 1)) * 100;
  return (
    <div className="w-full mb-8">
      <div className="flex justify-between mb-2">
        {STEPS.map((step) => (
          <span
            key={step.id}
            className={`text-xs font-medium ${
              step.id <= currentStep ? 'text-blue-600 dark:text-blue-400' : 'text-gray-400'
            }`}
          >
            {step.label}
          </span>
        ))}
      </div>
      <div className="h-2 w-full rounded-full bg-gray-200 dark:bg-gray-700">
        <div
          className="h-2 rounded-full bg-blue-500 transition-all duration-300"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

// Each wizard step is its own small form: checked when a field is left, re-checked as it
// is fixed, and the server's field errors land on the fields (the rest as one message).
function useStepForm({ defaultValues, resolver, fields, fallback }) {
  const form = useForm({ mode: 'onTouched', defaultValues, resolver });
  const [general, setGeneral] = useState('');
  const onServerError = (err) => {
    const { general: message } = applyServerErrors(err, form.setError, {
      stepOfField: Object.fromEntries(fields.map((f) => [f, 0])),
      fallback,
    });
    setGeneral(message);
  };
  return { form, general, setGeneral, onServerError };
}

// A text field that must not be blank (spaces do not count).
const requiredRule = (t) => ({
  validate: (v) => String(v ?? '').trim() !== '' || t('common.validation.required'),
});

// Step 1: School Details
function StepSchoolDetails({ onNext }) {
  const { t } = useTranslation();
  const { form, general, setGeneral, onServerError } = useStepForm({
    defaultValues: { name: '', timezone: 'Asia/Kolkata', locale: 'en', currency: 'INR' },
    fields: ['name', 'timezone', 'locale', 'currency'],
    fallback: 'Failed to save settings',
  });
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = form;
  const mutation = useMutation({
    mutationFn: (data) => api.patch('/tenant/settings', data),
    onSuccess: () => onNext(),
    onError: onServerError,
  });

  return (
    <form
      noValidate
      onSubmit={handleSubmit((data) => {
        setGeneral('');
        mutation.mutate(data);
      })}
      className="flex flex-col gap-4"
    >
      <h2 className="text-lg font-semibold">School Details</h2>
      <Input
        label="School Name"
        error={errors.name?.message}
        {...register('name', requiredRule(t))}
      />
      <Input
        label="Timezone"
        placeholder="Asia/Kolkata"
        error={errors.timezone?.message}
        {...register('timezone')}
      />
      <Input
        label="Locale"
        placeholder="en"
        error={errors.locale?.message}
        {...register('locale')}
      />
      <Input
        label="Currency"
        placeholder="INR"
        error={errors.currency?.message}
        {...register('currency')}
      />
      {general && <p className="text-sm text-red-500">{general}</p>}
      <Button type="submit" disabled={mutation.isPending}>
        {mutation.isPending ? 'Saving…' : 'Next'}
      </Button>
    </form>
  );
}

// Step 2: Academic Year
function StepAcademicYear({ onNext, onBack }) {
  const { t } = useTranslation();
  const { form, general, setGeneral, onServerError } = useStepForm({
    defaultValues: { name: '', startDate: '', endDate: '' },
    fields: ['name', 'startDate', 'endDate'],
    fallback: 'Failed to create year',
  });
  const {
    register,
    control,
    handleSubmit,
    getValues,
    formState: { errors, touchedFields },
  } = form;
  const mutation = useMutation({
    mutationFn: (data) => api.post('/academic/years', data),
    onSuccess: () => onNext(),
    onError: onServerError,
  });
  const dateRule = { validate: (v) => Boolean(v) || t('common.validation.required') };

  return (
    <form
      noValidate
      onSubmit={handleSubmit((data) => {
        setGeneral('');
        mutation.mutate(data);
      })}
      className="flex flex-col gap-4"
    >
      <h2 className="text-lg font-semibold">Academic Year</h2>
      <Input
        label="Year Name"
        placeholder="2024-25"
        error={errors.name?.message}
        {...register('name', requiredRule(t))}
      />
      <Controller
        name="startDate"
        control={control}
        rules={{
          ...dateRule,
          // Changing the start can make an already-typed end date wrong (or right).
          deps: touchedFields.endDate ? ['endDate'] : [],
        }}
        render={({ field }) => (
          <Input label="Start Date" type="date" error={errors.startDate?.message} {...field} />
        )}
      />
      <Controller
        name="endDate"
        control={control}
        rules={{
          validate: (v) => {
            if (!v) return t('common.validation.required');
            const start = getValues('startDate');
            return !start || v >= start || t('common.validation.endBeforeStart');
          },
        }}
        render={({ field }) => (
          <Input label="End Date" type="date" error={errors.endDate?.message} {...field} />
        )}
      />
      {general && <p className="text-sm text-red-500">{general}</p>}
      <div className="flex gap-2">
        <Button type="button" variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? 'Saving…' : 'Next'}
        </Button>
      </div>
    </form>
  );
}

// Step 3: Class + Section
function StepClassSection({ onNext, onBack }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const isBatch = isBatchOrgType(user?.orgType);
  // One tier (the batch comes with its one section): study, coaching and tuition centers.
  const oneTier = hasOneTierBatches(user?.orgType);
  const { form, general, setGeneral, onServerError } = useStepForm({
    defaultValues: { className: '', gradeLevel: '', sectionName: '' },
    fields: ['className', 'gradeLevel', 'sectionName'],
    fallback: 'Failed to create class/section',
  });
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = form;
  const [classId, setClassId] = useState(null);

  const classMutation = useMutation({
    mutationFn: (data) => api.post('/academic/classes', data),
    onSuccess: (res) => setClassId(res.data._id),
  });

  const sectionMutation = useMutation({
    mutationFn: (data) => api.post('/academic/sections', data),
    onSuccess: () => onNext(),
  });

  async function submit(values) {
    setGeneral('');
    try {
      let cid = classId;
      if (!cid) {
        const res = await classMutation.mutateAsync(
          isBatch
            ? { name: values.className }
            : { name: values.className, gradeLevel: Number(values.gradeLevel) || 1 }
        );
        cid = res.data._id;
      }
      // A one-tier batch comes with its one section; there is no group to add.
      if (values.sectionName && !oneTier) {
        await sectionMutation.mutateAsync({ classId: cid, name: values.sectionName });
      } else {
        onNext();
      }
    } catch (err) {
      onServerError(err);
    }
  }

  const isBusy = classMutation.isPending || sectionMutation.isPending;

  return (
    <form noValidate onSubmit={handleSubmit(submit)} className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">First Class & Section</h2>
      <Input
        label="Class Name"
        placeholder={isBatch ? 'e.g. Morning Batch' : 'Grade 1'}
        error={errors.className?.message}
        {...register('className', requiredRule(t))}
      />
      {!isBatch && (
        <Input
          label="Grade Level"
          type="number"
          placeholder="1"
          error={errors.gradeLevel?.message}
          {...register('gradeLevel')}
        />
      )}
      {!oneTier && (
        <Input
          label="Section Name"
          placeholder="A"
          error={errors.sectionName?.message}
          {...register('sectionName')}
        />
      )}
      {general && <p className="text-sm text-red-500">{general}</p>}
      <div className="flex gap-2">
        <Button type="button" variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button type="submit" disabled={isBusy}>
          {isBusy ? 'Saving…' : 'Next'}
        </Button>
      </div>
    </form>
  );
}

// Step 4: Invite Staff
function StepInviteStaff({ onBack, onComplete }) {
  const { t } = useTranslation();
  const { form, general, setGeneral, onServerError } = useStepForm({
    defaultValues: { firstName: '', lastName: '', email: '', designation: '', department: '' },
    resolver: formResolver(createStaffMemberSchema, t),
    fields: ['firstName', 'lastName', 'email', 'designation', 'department'],
    fallback: 'Failed to invite staff',
  });
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = form;

  const mutation = useMutation({
    mutationFn: (data) => api.post('/staff/members', data),
    onSuccess: () => onComplete(),
    onError: onServerError,
  });

  return (
    <form
      noValidate
      onSubmit={handleSubmit((data) => {
        setGeneral('');
        mutation.mutate(data);
      })}
      className="flex flex-col gap-4"
    >
      <h2 className="text-lg font-semibold">Invite First Staff Member</h2>
      <div className="grid grid-cols-2 gap-4">
        <Input label="First Name" error={errors.firstName?.message} {...register('firstName')} />
        <Input label="Last Name" error={errors.lastName?.message} {...register('lastName')} />
      </div>
      <Input label="Email" type="email" error={errors.email?.message} {...register('email')} />
      <Input
        label="Designation"
        placeholder="Teacher"
        error={errors.designation?.message}
        {...register('designation')}
      />
      <Input
        label="Department"
        placeholder="Science"
        error={errors.department?.message}
        {...register('department')}
      />
      {general && <p className="text-sm text-red-500">{general}</p>}
      <div className="flex gap-2">
        <Button type="button" variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? 'Inviting…' : 'Finish Setup'}
        </Button>
        <Button type="button" variant="ghost" onClick={onComplete}>
          Skip
        </Button>
      </div>
    </form>
  );
}

export default function SetupWizardPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState(1);

  const next = () => setStep((s) => Math.min(s + 1, STEPS.length));
  const back = () => setStep((s) => Math.max(s - 1, 1));
  const complete = () => navigate('/dashboard');

  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-50 dark:bg-gray-950 px-4">
      <div className="w-full max-w-lg rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 p-8 shadow-sm">
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Welcome to RootEd</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            Let's set up your school in 4 quick steps.
          </p>
        </div>

        <ProgressBar currentStep={step} total={STEPS.length} />

        {step === 1 && <StepSchoolDetails onNext={next} />}
        {step === 2 && <StepAcademicYear onNext={next} onBack={back} />}
        {step === 3 && <StepClassSection onNext={next} onBack={back} />}
        {step === 4 && <StepInviteStaff onBack={back} onComplete={complete} />}
      </div>
    </div>
  );
}

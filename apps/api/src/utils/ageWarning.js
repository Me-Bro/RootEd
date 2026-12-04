// The coaching guidelines advise against enrolling a learner under 16. It is advisory, so
// this only produces a warning the caller attaches to a successful response.
export const MIN_COACHING_AGE = 16;

/** Whole years between `dateOfBirth` and `onDate`; null when there is no usable date. */
export function ageOn(dateOfBirth, onDate = new Date()) {
  if (!dateOfBirth) return null;
  const born = new Date(dateOfBirth);
  if (Number.isNaN(born.getTime())) return null;
  let years = onDate.getUTCFullYear() - born.getUTCFullYear();
  const beforeBirthday =
    onDate.getUTCMonth() < born.getUTCMonth() ||
    (onDate.getUTCMonth() === born.getUTCMonth() && onDate.getUTCDate() < born.getUTCDate());
  if (beforeBirthday) years -= 1;
  return years;
}

/** True when a learner with this date of birth is under 16 on `onDate`. No date, no warning. */
export function isUnderCoachingAge(dateOfBirth, onDate = new Date()) {
  const age = ageOn(dateOfBirth, onDate);
  return age !== null && age < MIN_COACHING_AGE;
}

/** The warnings for enrolling a learner now: an array, empty when there is nothing to say. */
export function enrolmentWarnings({ dateOfBirth, coaching, onDate }) {
  return coaching && isUnderCoachingAge(dateOfBirth, onDate) ? ['under_16'] : [];
}

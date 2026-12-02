// "06:00–14:00", or just one end when only one is set, or '' when neither is.
export function formatShiftHours(startTime, endTime) {
  if (startTime && endTime) return `${startTime}–${endTime}`;
  return startTime || endTime || '';
}

// Learners enrolled in a shift who do not yet hold a seat in it, in name order.
// `heldStudentIds` are the learners the seat map shows as holding one.
export function learnersWithoutSeat(students, heldStudentIds) {
  const held = new Set(heldStudentIds.map(String));
  return students
    .filter((s) => !held.has(String(s._id)))
    .sort((a, b) => `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`));
}

// Mirrors the API's canApplyAdHocDiscount: the owner always may, and the tenant's
// discountPolicy decides who else. The server is the authority; this only decides
// whether to offer the choice at all.
export function canApplyDiscount(policy, permissions) {
  if (permissions.includes('tenant:admin')) return true;
  if (policy === 'staff') return permissions.includes('fees:write');
  if (policy === 'desk') return permissions.includes('fees:collect');
  return false;
}

// Plans and day passes that are on sale, by name.
export function sellablePlans(structures) {
  return structures
    .filter((s) => s.plan?.kind && s.isActive !== false)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Discounts the desk may pick: ones for everybody that are inside their dates. A
// discount set up for one learner is applied automatically by the server, so it is
// never offered as a choice.
export function pickableDiscounts(discounts, now = new Date()) {
  return discounts
    .filter((d) => d.applicableTo === 'all')
    .filter((d) => !d.validFrom || new Date(d.validFrom) <= now)
    .filter((d) => !d.validTo || new Date(d.validTo) >= now)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// 290 minutes -> { hours: 4, minutes: 50 }. The page picks the wording.
export function splitMinutes(total) {
  const rounded = Math.max(0, Math.round(total));
  return { hours: Math.floor(rounded / 60), minutes: rounded % 60 };
}

const pad = (n) => String(n).padStart(2, '0');

// Calendar day and month of a Date on the browser's own clock, as the report
// endpoints expect them ("2026-05-20", "2026-05").
export function localDayString(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
export function localMonthString(date = new Date()) {
  return localDayString(date).slice(0, 7);
}
// "2026-11" as "Nov 2026". Built in UTC so no timezone can shift it into another month.
export function formatMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-IN', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
export function daysAgoString(days, date = new Date()) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate() - days);
  return localDayString(d);
}

// The message to show for a failed request: the first field error of a validation
// failure, else the server's own message, else `fallback`.
export function apiError(err, fallback) {
  const details = err?.response?.data?.details;
  const first = details && Object.values(details).flat()[0];
  return first || err?.response?.data?.error || fallback;
}

// A number field's value for the API: blank or not a number is left out (undefined).
export const numberOrUndefined = (v) =>
  v === '' || Number.isNaN(Number(v)) ? undefined : Number(v);

// A coordinate as the centre settings store it: six decimals (about 10 cm).
export const roundCoord = (value) => Number(value.toFixed(6));

// The labels a run of seats will get. Mirrors the API's bulkLabels: prefix + number.
export function seatRunLabels({ prefix = '', count, start = 1 }) {
  const n = Number(count);
  if (!Number.isInteger(n) || n < 1) return [];
  const from = Number(start);
  return Array.from({ length: n }, (_, i) => `${prefix.trim()}${from + i}`);
}

// What adding seats would do, for the preview line: the labels, which of them
// already exist (case-insensitive, as the list is shown) and which are new.
export function seatAddPreview(labels, seats) {
  const have = new Set(seats.map((s) => s.label.toLowerCase()));
  const existing = labels.filter((l) => have.has(l.toLowerCase()));
  return { labels, existing, created: labels.length - existing.length };
}

// The number a new run with this prefix should continue from: one past the highest
// number already used with it, or 1.
export function nextSeatNumber(seats, prefix = '') {
  const p = prefix.trim().toLowerCase();
  let max = 0;
  for (const { label } of seats) {
    const l = label.toLowerCase();
    if (!l.startsWith(p)) continue;
    const rest = l.slice(p.length);
    if (/^\d+$/.test(rest)) max = Math.max(max, Number(rest));
  }
  return max + 1;
}

// Distinct zones in use, in name order.
export function seatZones(seats) {
  return [...new Set(seats.map((s) => s.zone).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

// Seats matching a search (label or zone), a zone ('' = all, NO_ZONE = none set)
// and a status: 'all', 'active', 'inactive', or (of the in-use seats, by their
// `holds`) 'held' and 'free'.
export const NO_ZONE = '__none__';
export function filterSeats(seats, { search = '', zone = '', status = 'all' } = {}) {
  const q = search.trim().toLowerCase();
  return seats.filter((s) => {
    if (q && !`${s.label} ${s.zone ?? ''}`.toLowerCase().includes(q)) return false;
    if (zone === NO_ZONE && s.zone) return false;
    if (zone && zone !== NO_ZONE && s.zone !== zone) return false;
    if (status === 'active' && !s.isActive) return false;
    if (status === 'inactive' && s.isActive) return false;
    if (status === 'held' && !(s.isActive && s.holds?.length)) return false;
    if (status === 'free' && !(s.isActive && !s.holds?.length)) return false;
    return true;
  });
}

// Counts for the chips above the seat list. A held seat is an in-use seat somebody
// holds in at least one shift; a seat out of use is never counted as held or free.
export function seatSummary(seats) {
  const active = seats.filter((s) => s.isActive);
  const held = active.filter((s) => s.holds?.length).length;
  return {
    total: seats.length,
    active: active.length,
    outOfUse: seats.length - active.length,
    held,
    free: active.length - held,
  };
}

// Seats grouped by zone, zone names in order with the seats that have none last.
// Each group is { zone, seats } (zone is null for the unzoned group).
export function groupSeatsByZone(seats) {
  const groups = new Map();
  for (const s of seats) {
    const key = s.zone || null;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === null) - (b === null) || String(a).localeCompare(String(b)))
    .map(([zone, list]) => ({ zone, seats: list }));
}

// A bulk seat action's skipped seats, by reason: labels of the held ones, labels of
// the ones with history (`used`), and how many ids no longer exist.
export function skippedSummary(skipped = []) {
  const labels = (reason) => skipped.filter((s) => s.reason === reason).map((s) => s.label);
  return {
    held: labels('held'),
    used: labels('used'),
    missing: skipped.filter((s) => s.reason === 'notFound').length,
  };
}

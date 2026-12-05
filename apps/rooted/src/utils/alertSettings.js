// The parent-alert switches of a coaching or tuition centre (TICKET-012 phase 5). Mirrors the
// server's rule (utils/alertRules.js alertEnabled): absence, result and fee are on unless
// switched off; the monthly progress note is off unless switched on and is tuition only.

export const ALERT_SWITCHES = [
  { key: 'absence', defaultOn: true },
  { key: 'result', defaultOn: true },
  { key: 'fee', defaultOn: true },
  { key: 'progress', defaultOn: false, profile: 'tuition' },
];

/** Whether a switch is on, given the saved `alerts` object (absent = the default). */
export function alertOn(alerts, key) {
  const saved = alerts?.[key];
  if (typeof saved === 'boolean') return saved;
  return ALERT_SWITCHES.find((s) => s.key === key)?.defaultOn ?? false;
}

/** The switches the profile shows. */
export function alertSwitchesFor(profile) {
  return ALERT_SWITCHES.filter((s) => !s.profile || s.profile === profile);
}

/** Every switch the profile shows as an explicit boolean, for PATCH /tenant/settings. */
export function alertsPayload(alerts, profile) {
  return Object.fromEntries(alertSwitchesFor(profile).map((s) => [s.key, alertOn(alerts, s.key)]));
}

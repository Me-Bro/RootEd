import { useTranslation } from 'react-i18next';
import { CENTRE_PROFILES } from '@rooted/shared/constants';

/** The Coaching / Tuition radio group, shared by the centre settings page and the first-run prompt. */
export default function CentreProfileChoice({ value, onChange, name = 'centre-profile' }) {
  const { t } = useTranslation();
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">{t('centre.profileTitle')}</legend>
      {CENTRE_PROFILES.map((profile) => (
        <label key={profile} className="flex items-start gap-2 text-sm">
          <input
            type="radio"
            name={name}
            value={profile}
            checked={value === profile}
            onChange={() => onChange(profile)}
            className="mt-1"
          />
          <span>
            {t(`centre.profile_${profile}`)}
            <span className="block text-xs text-muted-foreground">
              {t(`centre.profileHint_${profile}`)}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

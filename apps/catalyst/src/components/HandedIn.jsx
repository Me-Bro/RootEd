import { useTranslation } from 'react-i18next';
import { fmtDateTime } from '@/lib/format.js';
import { Badge } from '@/components/ui/Badge.jsx';

/** What a student handed in, for them and their trainer. The text is always plain text. */
export function HandedIn({ work, late }) {
  const { t, i18n } = useTranslation();
  if (!work?.handedInAt) return null;
  return (
    <div className="mt-1 flex max-w-md flex-col gap-1 text-sm font-normal" data-testid="handed-in">
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {t('training.assignments.handedInAt', {
          when: fmtDateTime(work.handedInAt, i18n.language),
        })}
        {late && <Badge variant="warning">{t('training.assignments.late')}</Badge>}
      </p>
      {work.linkUrl && (
        <a
          className="w-fit break-all text-primary underline"
          href={work.linkUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          {work.linkUrl}
        </a>
      )}
      {work.text && (
        <p
          // Scrolls, so a keyboard must be able to reach it.
          tabIndex={0}
          className="max-h-48 overflow-y-auto rounded-lg bg-muted p-2 break-words whitespace-pre-wrap"
        >
          {work.text}
        </p>
      )}
    </div>
  );
}

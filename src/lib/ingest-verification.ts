import type { TranslationFunction } from './i18n/translator';

/** 老版本或不完整的 SSE 记录回到原始消息，不能补造零次检索。 */
export function verificationMessage(data: Record<string, unknown>, t: TranslationFunction): string | undefined {
  const detail = verificationScope(data, t);
  const { acceptedEdits, rejectedEdits } = data;
  if (!detail || typeof acceptedEdits !== 'number' || typeof rejectedEdits !== 'number'
    || !Number.isSafeInteger(acceptedEdits) || !Number.isSafeInteger(rejectedEdits)
    || acceptedEdits <= 0 || rejectedEdits <= 0) return detail;
  return t('ingest.verify.partial', { detail, acceptedEdits, rejectedEdits });
}

function verificationScope(data: Record<string, unknown>, t: TranslationFunction): string | undefined {
  const { slug, outcome, flagged, searched, matched, cited } = data;
  if (typeof slug !== 'string') return;
  switch (outcome) {
    case 'self':
      return typeof searched === 'number' && matched === 0
        ? t('ingest.verify.empty', { slug, searched })
        : t('ingest.verify.self', { slug });
    case 'not-selected': return t('ingest.verify.notSelected', { slug });
    case 'unverified': {
      const kept = data.localRevised === true;
      return typeof searched === 'number' && typeof matched === 'number' && cited === 0
        ? t(kept ? 'ingest.verify.discardedAfterLocal' : 'ingest.verify.discarded', { slug, searched, matched, cited })
        : t(kept ? 'ingest.verify.keptLocal' : 'ingest.verify.unverified', { slug });
    }
    case 'searched':
      if (typeof flagged === 'number' && typeof searched === 'number'
        && typeof matched === 'number' && typeof cited === 'number') {
        return t('ingest.verify.searched', { slug, flagged, searched, matched, cited });
      }
  }
}

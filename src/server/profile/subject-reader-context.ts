import type { Subject } from '@/lib/contracts';

/** 仅手填描述可作为读者自述。自动简介只描述资料内容。 */
export function subjectReaderContext(subject: Pick<Subject, 'description' | 'descriptionGenerated'>) {
  return subject.descriptionGenerated ? undefined : subject.description?.trim() || undefined;
}

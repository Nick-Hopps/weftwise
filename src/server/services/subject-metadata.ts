import { normalizeSubjectSlug } from '@/lib/slug';
import { generateStructuredOutput } from '../llm/provider-registry';
import {
  SUBJECT_SLUG_SYSTEM,
  SubjectSlugSchema,
  SubjectDescriptionSchema,
  descriptionSystem,
} from '../llm/prompts/subject-metadata';

export async function generateSubjectSlug(name: string, signal: AbortSignal): Promise<string> {
  const result = await generateStructuredOutput(
    'subject:slug', SubjectSlugSchema, SUBJECT_SLUG_SYSTEM, JSON.stringify({ name }),
    { maxRetries: 0 }, { useDefaultRoute: true, abortSignal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]) },
  );
  return normalizeSubjectSlug(SubjectSlugSchema.parse(result).slug);
}

export async function generateSubjectDescription(
  subjectId: string,
  name: string,
  pages: { title: string; summary: string }[],
  language: string,
  signal: AbortSignal,
): Promise<string> {
  const result = await generateStructuredOutput(
    'subject:description', SubjectDescriptionSchema, descriptionSystem(language), JSON.stringify({ name, pages }),
    { maxRetries: 0 }, { useDefaultRoute: true, usageSubjectId: subjectId, abortSignal: signal },
  );
  return SubjectDescriptionSchema.parse(result).description.replace(/\s+/g, ' ');
}

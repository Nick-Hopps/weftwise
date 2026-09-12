import { z } from 'zod';
import type { ToolDef } from '../../types';

const ModeSchema = z.enum(['link', 'unlink', 'retarget']);
const InputSchema = z.object({
  sourceSlug: z.string().trim().min(1),
  targetSubjectSlug: z.string().trim().min(1).optional(),
  targetSlug: z.string().trim().min(1),
  oldString: z.string().min(1),
  displayText: z
    .string()
    .optional()
    .describe(
      'Display text for the link, quoted verbatim from oldString. Omit only when oldString itself '
      + 'already is a concept-name-sized anchor: when omitted the whole oldString becomes the anchor '
      + 'and must itself satisfy the mode-link anchor limits.',
    ),
  mode: ModeSchema,
}).strict();
const OutputSchema = z.object({
  ok: z.boolean(),
  updatedSlug: z.string().nullable(),
  mode: ModeSchema.nullable(),
  targetSubjectSlug: z.string().nullable(),
  targetSlug: z.string().nullable(),
  message: z.string(),
}).strict();

export const wikiLinkEnsureTool: ToolDef<
  z.infer<typeof InputSchema>,
  z.infer<typeof OutputSchema>
> = {
  name: 'wiki.link.ensure',
  source: 'builtin',
  description:
    'Maintain exactly one wikilink in one EXISTING source page using an existing, uniquely matched visible anchor. This CHANGES only the source page. ' +
    'Use mode link to wrap existing prose, unlink to remove one matching token, or retarget to preserve its display text while changing the verified target. ' +
    'In mode link the anchor must be a concept name, not a sentence: at most 40 characters, no line break, ' +
    'no CJK sentence punctuation (。！？；), no "!" "?" ";" that is followed by a space or ends the anchor, and none of "[", "]", "|". ' +
    'A period is fine — "Node.js" and "St. Petersburg paradox" are valid anchors. ' +
    'When the quoted prose is longer than that, pass displayText with the shortest phrase inside it that names the target. ' +
    'Do not rewrite surrounding prose, append Related sections, create targets, or use guessed anchor text.',
  inputSchema: InputSchema,
  outputSchema: OutputSchema,
  sideEffect: 'update',
  async handler(input, ctx) {
    if (!ctx.linkEnsure) {
      return {
        ok: false,
        updatedSlug: null,
        mode: null,
        targetSubjectSlug: null,
        targetSlug: null,
        message: 'Maintaining a wikilink is not available in this context.',
      };
    }
    try {
      const result = await ctx.linkEnsure(input);
      return {
        ok: true,
        ...result,
        message: `Maintained one link in "${result.updatedSlug}".`,
      };
    } catch (err) {
      return {
        ok: false,
        updatedSlug: null,
        mode: null,
        targetSubjectSlug: null,
        targetSlug: null,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  },
};

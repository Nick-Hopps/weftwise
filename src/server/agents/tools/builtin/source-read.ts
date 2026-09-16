import { z } from 'zod';
import type { ToolDef } from '../../types';

const InputSchema = z.object({
  sourceId: z.string().min(1),
  chunkId: z.string().min(1).optional(),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(20_000).optional(),
});
const OutputSchema = z.object({
  sourceId: z.string(),
  filename: z.string(),
  chunkId: z.string().nullable(),
  content: z.string().max(20_000),
  nextOffset: z.number().int().nonnegative().nullable(),
  truncated: z.boolean(),
});

export const sourceReadTool: ToolDef<
  z.infer<typeof InputSchema>,
  z.infer<typeof OutputSchema>
> = {
  name: 'source.read',
  source: 'builtin',
  description:
    'Read the parsed text of one raw source in the current subject. Pass a chunkId (from source.search) to read that chunk, '
    + 'or omit it to read the whole source text through an offset/limit window (8000 characters by default, 20000 at most). '
    + 'When truncated is true, continue from nextOffset. Use it to check what the original material actually says '
    + 'before correcting a page or deciding which side of a contradiction is right.',
  inputSchema: InputSchema,
  outputSchema: OutputSchema,
  sideEffect: 'none',
  async handler(input, ctx) {
    if (!ctx.readSource) {
      throw new Error('[TOOL_NOT_ALLOWED] source.read is unavailable in this runner.');
    }
    const result = await ctx.readSource(input);
    ctx.onSourceAccess?.({
      sourceId: result.sourceId,
      chunkId: result.chunkId ?? undefined,
    });
    return result;
  },
};

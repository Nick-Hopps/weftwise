import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { POST } from '../route';

const prompt = vi.fn<(input: unknown) => string>().mockReturnValue('test');
const card = { id: 'c', pageSlug: 'page', quote: '选区', section: null };
const finalize = vi.fn().mockReturnValue({ imageQueued: false });
const fail = vi.fn();
const stream = vi.fn();
vi.mock('@/server/middleware/auth', () => ({ requireAuth: () => null, requireCsrf: () => null }));
vi.mock('@/server/middleware/subject', () => ({ resolveSubjectFromRequest: () => ({ subject: { id: 's', description: '初学者' } }) }));
vi.mock('@/server/db/repos/settings-repo', () => ({ getWikiLanguage: () => 'zh' }));
vi.mock('@/server/db/repos/explain-cards-repo', () => ({ getCard: () => card }));
vi.mock('@/server/services/explain-card-service', () => ({
  prepareExplainCard: () => ({ card }),
  finalizeExplainCard: (data: unknown) => finalize(data),
  failExplainCard: (id: string) => fail(id),
}));
vi.mock('@/server/llm/prompts/explain-card-prompt', () => ({
  EXPLAIN_CARD_SYSTEM_PROMPT: 'test', buildExplainCardUserPrompt: (input: unknown) => prompt(input),
}));
vi.mock('@/server/llm/provider-registry', () => ({ streamTextResponse: () => stream() }));

it.each(['abort', 'error', 'truncated', 'finish'])('解释卡片收到部分正文后 %s', async terminal => {
  vi.clearAllMocks();
  stream.mockReturnValue({
    textStream: ['half'],
    fullStream: (async function* () {
      yield { type: 'text-delta', text: 'half' };
      if (terminal !== 'truncated') yield { type: terminal, error: new Error('failure') };
    })(),
  });
  const res = await POST(new NextRequest('http://localhost/api/explain-cards', {
    method: 'POST', body: JSON.stringify({ pageSlug: 'page', selection: {
      quote: '选区', section: null, blockStart: 0, blockEnd: 2,
    } }),
  }));
  const sse = await res.text();
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ readerContext: '初学者' }));
  expect(sse).toContain('event: delta');
  if (terminal === 'finish') {
    expect(sse).toContain('event: done');
    expect(finalize).toHaveBeenCalledWith(expect.objectContaining({ fullText: 'half' }));
    expect(fail).not.toHaveBeenCalled();
  } else {
    expect(sse).toContain('event: error');
    expect(sse).not.toContain('event: done');
    expect(fail).toHaveBeenCalledWith('c');
    expect(finalize).not.toHaveBeenCalled();
  }
});

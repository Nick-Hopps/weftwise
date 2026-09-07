import { beforeEach, describe, expect, it, vi } from 'vitest';

const genMock = vi.hoisted(() => ({ generateStructuredOutput: vi.fn() }));
vi.mock('@/server/llm/provider-registry', () => genMock);
vi.mock('@/server/db/repos/settings-repo', () => ({ getWikiLanguage: vi.fn(() => '中文') }));

import { generateResearchBriefs, ResearchBriefError } from '../research-brief-service';

const SUBJECT = { id: 's1', slug: 'general', name: 'General', description: 'demo' };

beforeEach(() => {
  genMock.generateStructuredOutput.mockReset();
});

describe('generateResearchBriefs', () => {
  it('为每个主题返回顺序对应的 brief，并把主题与语言带进 prompt', async () => {
    genMock.generateStructuredOutput.mockResolvedValueOnce({
      briefs: ['brief for grpc', 'brief for backpressure'],
    });

    const briefs = await generateResearchBriefs({
      subject: SUBJECT,
      topics: ['gRPC streaming', 'Reactive backpressure'],
    });

    expect(briefs).toEqual(['brief for grpc', 'brief for backpressure']);
    const [task, , , userPrompt, , options] = genMock.generateStructuredOutput.mock.calls[0];
    expect(task).toBe('research:brief');
    expect(userPrompt).toContain('1. gRPC streaming');
    expect(userPrompt).toContain('2. Reactive backpressure');
    expect(userPrompt).toContain('中文');
    expect(options).toMatchObject({ usageSubjectId: 's1' });
  });

  it('LLM 返回条数不匹配时按位置补空串而不是抛错', async () => {
    genMock.generateStructuredOutput.mockResolvedValueOnce({ briefs: ['only one'] });

    const briefs = await generateResearchBriefs({ subject: SUBJECT, topics: ['a', 'b'] });

    expect(briefs).toEqual(['only one', '']);
  });

  it('LLM 失败时抛出 ResearchBriefError', async () => {
    genMock.generateStructuredOutput.mockRejectedValueOnce(new Error('llm down'));

    await expect(generateResearchBriefs({ subject: SUBJECT, topics: ['a'] }))
      .rejects.toBeInstanceOf(ResearchBriefError);
  });
});

import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { fnv1a } from '@/lib/stable-hash';
import { POST } from '../route';

const auth = vi.fn(), csrf = vi.fn(), resolve = vi.fn(), generate = vi.fn(), read = vi.fn();
vi.mock('@/server/middleware/auth', () => ({ requireAuth: () => auth(), requireCsrf: () => csrf() }));
vi.mock('@/server/middleware/subject', () => ({ resolveSubjectFromRequest: (...args: unknown[]) => resolve(...args) }));
vi.mock('@/server/db/repos/pages-repo', () => ({ getPageBySlug: () => ({ title: '距离', tags: [] }), isMetaPage: () => false }));
vi.mock('@/server/wiki/wiki-store', () => ({ readPageInSubject: (...args: unknown[]) => read(...args) }));
vi.mock('@/server/llm/provider-registry', () => ({ generateStructuredOutput: (...args: unknown[]) => generate(...args) }));
vi.mock('@/server/db/repos/settings-repo', () => ({ getWikiLanguage: () => 'Chinese' }));

const block = '> [!quiz] 自测\n> 2 × 3 是多少？\n>\n> ---\n>\n> 6';
const body = block + '\n\n不相关的内容';
const valid = { subjectSlug: 'demo', pageSlug: 'speed', blockStart: 0, blockEnd: block.length, fingerprint: fnv1a(block) };
const call = (args = valid) => POST(new NextRequest('http://localhost/api/quiz-variant', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args),
}));

beforeEach(() => {
  vi.resetAllMocks();
  resolve.mockReturnValue({ subject: { id: 's', slug: 'demo' } });
  read.mockReturnValue({ body });
  generate.mockResolvedValue({ question: '换成 3 × 3 呢？', answer: '9' });
});

it('只从服务端的当前主题读取原题，复用解释模型，不携带其他正文', async () => {
  const res = await call();
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ question: '换成 3 × 3 呢？', answer: '9' });
  expect(resolve).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ required: true }));
  expect(read).toHaveBeenCalledWith('demo', 'speed');
  expect(generate).toHaveBeenCalledTimes(1);
  const [task, , , prompt, , opts] = generate.mock.calls[0];
  expect(task).toBe('explain:card');
  expect(prompt).toContain('2 × 3');
  expect(prompt).not.toContain('不相关的内容');
  expect(opts.usageSubjectId).toBe('s');
  expect(opts.abortSignal).toBeInstanceOf(AbortSignal);
});

it('鉴权、CSRF、主题或原题边界失败时不发请求', async () => {
  auth.mockReturnValueOnce(NextResponse.json({}, { status: 401 }));
  expect((await call()).status).toBe(401);
  csrf.mockReturnValueOnce(NextResponse.json({}, { status: 403 }));
  expect((await call()).status).toBe(403);
  resolve.mockReturnValueOnce({ error: NextResponse.json({}, { status: 404 }) });
  expect((await call()).status).toBe(404);
  for (const args of [
    { ...valid, subjectSlug: '' }, { ...valid, pageSlug: '../hidden' },
    { ...valid, fingerprint: '00000000' }, { ...valid, blockEnd: body.length, fingerprint: fnv1a(body) },
    { ...valid, blockStart: block.length + 2, blockEnd: body.length, fingerprint: fnv1a('不相关的内容') },
  ]) expect((await call(args)).status).toBeGreaterThanOrEqual(400);
  read.mockReturnValueOnce(null);
  expect((await call()).status).toBe(404);
  expect(generate).not.toHaveBeenCalled();
});

it('空结果与模型错误可重试，不暴露内部错误', async () => {
  generate.mockResolvedValueOnce({ question: ' ', answer: '9' });
  expect((await call()).status).toBe(502);
  generate.mockRejectedValueOnce(new Error('internal detail'));
  const res = await call();
  expect(res.status).toBe(502);
  expect(await res.text()).not.toContain('internal detail');
});

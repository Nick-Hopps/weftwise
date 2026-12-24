import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('DATABASE_PATH', ':memory:');
  vi.stubEnv('WIKI_API_KEY', '');
});
afterEach(() => vi.unstubAllEnvs());

async function setup() {
  const subjects = await import('@/server/db/repos/subjects-repo');
  const profiles = await import('@/server/db/repos/profiles-repo');
  const { GET, PUT } = await import('../route');
  const a = subjects.create({ slug: 'math', name: '数学', description: '旧手填描述' });
  const b = subjects.create({ slug: 'physics', name: '物理', description: '自动简介', descriptionGenerated: true });
  const url = 'http://localhost/api/profile?subjectId=' + b.id;
  const read = async () => (await GET(new NextRequest(url))).json();
  const save = (body: unknown) => PUT(new NextRequest(url, { method: 'PUT', body: JSON.stringify(body) }));
  return { a, b, subjects, profiles, read, save };
}

it('起点初始皆空，按用户与主题独立修改、清空、删除，不改描述或全局画像', async () => {
  const { a, b, subjects, profiles, read, save } = await setup();
  expect((await read()).teachingStarts).toEqual(expect.arrayContaining([
    expect.objectContaining({ subjectId: a.id, startingPoint: '' }),
    expect.objectContaining({ subjectId: b.id, startingPoint: '' }),
  ]));
  const changes = [
    { subjectId: a.id, startingPoint: '  熟悉微积分  ' },
    { subjectId: b.id, startingPoint: '从牛顿定律开始' },
  ];
  expect((await save({ teachingStarts: changes })).status).toBe(200);
  expect(profiles.getProfile('local')).toBeNull();
  expect(profiles.getTeachingStart('local', a.id)).toBe('熟悉微积分');
  expect(profiles.getTeachingStart('other', a.id)).toBeUndefined();
  expect(subjects.getById(a.id)).toEqual(a);
  expect(subjects.getById(b.id)).toEqual(b);
  subjects.rename(a.id, { description: '新的简介' });
  const saved = await (await save({ backgroundSummary: '全局' })).json();
  expect(saved.teachingStarts).toContainEqual(expect.objectContaining({ subjectId: a.id, startingPoint: '熟悉微积分' }));
  await save({ teachingStarts: [{ subjectId: a.id, startingPoint: '  ' }] });
  expect(profiles.getTeachingStart('local', a.id)).toBeUndefined();
  expect(profiles.getTeachingStart('local', b.id)).toBe('从牛顿定律开始');
  expect((await read()).profile).toMatchObject({ backgroundSummary: '全局', version: 1 });
  subjects.deleteWithContents(b.id);
  expect(profiles.getTeachingStart('local', b.id)).toBeUndefined();
});

it('拒绝重复、超长或已删除的主题，整次保存不部分生效', async () => {
  const { a, b, subjects, profiles, save } = await setup();
  const row = { subjectId: a.id, startingPoint: '入门' };
  expect((await save({ teachingStarts: [row, row] })).status).toBe(400);
  expect((await save({ teachingStarts: [{ ...row, startingPoint: 'x'.repeat(2001) }] })).status).toBe(400);
  subjects.deleteWithContents(b.id);
  const response = await save({ backgroundSummary: '全局', teachingStarts: [row, { ...row, subjectId: b.id }] });
  expect(response.status).toBe(404);
  expect(profiles.getTeachingStart('local', a.id)).toBeUndefined();
  expect(profiles.getProfile('local')).toBeNull();
});

it('个人背景纯空白时清空，普通文本保留原格式', async () => {
  const { read, save } = await setup();
  const text = '  第一行\n  第二行  ';
  await save({ backgroundSummary: text });
  expect((await read()).profile.backgroundSummary).toBe(text);
  const response = await save({ backgroundSummary: '  \n\t　' });
  expect((await response.json()).profile.backgroundSummary).toBe('');
  expect((await read()).profile.backgroundSummary).toBe('');
});

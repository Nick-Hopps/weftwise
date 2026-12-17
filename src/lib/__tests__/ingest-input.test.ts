// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { classifyInput, validLinkList } from '../ingest-input';
import { readIngestDraft, saveIngestDraft, settleIngestDraft } from '../ingest-draft';

it('只把整行有效网址识别为链接，混合正文保持文本，Markdown 识别不会执行输入', () => {
  expect(classifyInput('  ')).toBe('auto');
  expect(classifyInput(' https://a.example\n\nHTTP://x.test/p?z=2 ')).toBe('url');
  expect(classifyInput('https://example.org 这是一段说明')).toBe('text');
  expect(classifyInput('前言\nhttps://a.example')).toBe('text');
  expect(classifyInput('# 计划\n\n- 一')).toBe('markdown');
  expect(classifyInput('看[说明](https://a.example)')).toBe('markdown');
  expect(classifyInput('正文里的 **强调**')).toBe('markdown');
  expect(validLinkList('http://')).toBe(false);
  expect(validLinkList('file:///a')).toBe(false);
  expect(validLinkList('https://a.test\n说明')).toBe(false);
});
it('自动输入草稿与四种独立草稿并存，晚到回执只清本轮输入', () => {
  const draft = {
    mode: 'auto',
    input: 'https://a.example',
    kind: 'url',
    filename: 'draft',
    text: 'note',
    urls: 'other',
    topic: 'topic',
    target: 'b',
    reselect: false,
  } as const;
  expect(saveIngestDraft('a', draft)).toBe(true);
  expect(readIngestDraft('a')).toEqual(draft);
  settleIngestDraft('a', draft, 'https://b.example');
  expect(readIngestDraft('a')).toMatchObject({ ...draft, input: 'https://b.example' });
  settleIngestDraft('a', draft);
  expect(readIngestDraft('a')?.input).toBe('https://b.example');
  settleIngestDraft('a', readIngestDraft('a')!);
  expect(readIngestDraft('a')).toMatchObject({ ...draft, input: '', kind: 'auto', target: 'a' });
});

import { describe, expect, it } from 'vitest';
import { createI18n } from '../i18n/translator';
import { verificationMessage } from '../ingest-verification';

describe('采集时间线的核查说明', () => {
  const zh = createI18n('zh-CN').t;
  it('本地修订保留时如实说明，不推断缺失的检索统计', () => {
    const event = { slug: 'a', outcome: 'unverified', localRevised: true };
    const en = createI18n('en').t;
    expect(verificationMessage(event, zh)).toContain('已保留本地修订');
    expect(verificationMessage(event, zh)).not.toMatch(/检索|原稿|已核实/);
    expect(verificationMessage(event, en)).toMatch(/kept the local edits/i);
    for (const matched of [0, 2]) {
      const data = { ...event, flagged: 5, searched: 3, matched, cited: 0 };
      const message = verificationMessage(data, zh);
      expect(message).toMatch(new RegExp('3.*' + matched + '.*0.*已保留本地修订'));
      expect(message).not.toMatch(/未采纳修改|原稿|已核实/);
      expect(verificationMessage(data, en)).toMatch(new RegExp('3.*' + matched + '.*0.*kept the local edits', 'i'));
      expect(verificationMessage({ ...data, localRevised: false }, zh)).not.toContain('本地修订');
    }
  });
  it('未采纳检索后的改稿也展示查询、命中及本轮新增引用数', () => {
    const event = { slug: 'a', outcome: 'unverified', flagged: 5, searched: 3, matched: 2, cited: 0 };
    expect(verificationMessage(event, zh)).toMatch(/3.*2.*0.*保留/);
    expect(verificationMessage(event, createI18n('en').t)).toMatch(/3.*2.*0.*kept/i);
  });
  it('按实际检索范围显示，不暗示已纠正或整页核实', () => {
    const event = { slug: 'a', outcome: 'searched', flagged: 5, searched: 3, matched: 2, cited: 1 };
    expect(verificationMessage(event, zh)).toMatch(/a.*5.*3.*2.*1/);
    expect(verificationMessage(event, zh)).not.toMatch(/已核实|修正|通过/);
    expect(verificationMessage(event, createI18n('en').t)).toMatch(/a.*5.*3.*2.*1/);
  });
  it('区分自检、未选中和未采纳，缺字段的历史事件仍有原始文案', () => {
    expect(verificationMessage({ slug: 'a', outcome: 'self' }, zh)).toContain('自检');
    expect(verificationMessage({ slug: 'a', outcome: 'self', searched: 3, matched: 0 }, zh)).toMatch(/3.*未获得.*自检/);
    expect(verificationMessage({ slug: 'a', outcome: 'not-selected' }, zh)).toContain('未发起');
    expect(verificationMessage({ slug: 'a', outcome: 'unverified' }, zh)).toContain('保留');
    expect(verificationMessage({ slug: 'a', outcome: 'searched' }, zh)).toBeUndefined();
    expect(verificationMessage({}, zh)).toBeUndefined();
  });
});

it('自检不暗示全页核实，也不再限定于辅助块', () => {
  const event = { slug: 'a', outcome: 'self' };
  for (const data of [event, { ...event, searched: 2, matched: 0 }]) {
    const zh = verificationMessage(data, createI18n('zh-CN').t);
    const en = verificationMessage(data, createI18n('en').t);
    expect(zh).not.toContain('学习辅助');
    expect(en).toMatch(/self-check/i);
    expect(en).not.toMatch(/learning aids/i);
  }
  expect(verificationMessage(event, createI18n('zh-CN').t)).toContain('未发起外部检索');
});

it('部分采用单列实际数量，保留原核查范围和缺少计数的旧事件', () => {
  const event = { slug: 'a', outcome: 'searched', flagged: 4, searched: 3, matched: 2, cited: 1 };
  const partial = { ...event, acceptedEdits: 13, rejectedEdits: 2 };
  const zh = createI18n('zh-CN').t;
  expect(verificationMessage(partial, zh)).toMatch(/引用 1 个来源.*采纳 13 .*未采纳 2 /);
  expect(verificationMessage(partial, createI18n('en').t)).toMatch(/cited 1.*accepted 13.*rejected 2/i);
  for (const extra of [{ rejectedEdits: 2 }, { acceptedEdits: -1, rejectedEdits: 2 }, { acceptedEdits: 1, rejectedEdits: 0 }]) {
    expect(verificationMessage({ ...event, ...extra }, zh)).toBe(verificationMessage(event, zh));
  }
});

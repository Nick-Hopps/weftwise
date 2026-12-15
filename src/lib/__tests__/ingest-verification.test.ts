import { describe, expect, it } from 'vitest';
import { createI18n } from '../i18n/translator';
import { verificationMessage } from '../ingest-verification';

describe('采集时间线的核查说明', () => {
  const zh = createI18n('zh-CN').t;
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

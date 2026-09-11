import { describe, expect, it } from 'vitest';
import {
  VERIFICATION_ERROR_REASON_MARKER,
  type PostconditionReport,
} from '@/lib/contracts';
import {
  buildPostconditionNotice,
  extractPostconditionReport,
} from '../postcondition-summary';
import { createI18n } from '@/lib/i18n/translator';

const { t } = createI18n('zh-CN');

const cleanReport: PostconditionReport = {
  status: 'clean',
  checkedAt: '2026-07-12T08:00:00.000Z',
  scope: {
    jobId: 'job-1',
    subjectId: 's1',
    createdSlugs: [],
    updatedSlugs: ['a'],
    deletedSlugs: [],
    touchedSlugs: ['a'],
    operationIds: ['op-1'],
  },
  residualFindings: [],
  semanticStatus: 'clean',
  verificationError: null,
};

const residualReport: PostconditionReport = {
  ...cleanReport,
  status: 'residual',
  semanticStatus: 'residual',
  residualFindings: [
    {
      type: 'broken-link',
      severity: 'warning',
      pageSlug: 'a',
      description: 'a 仍链接到不存在的页面',
    },
    {
      type: 'orphan-page',
      severity: 'info',
      pageSlug: 'b',
      description: 'b 没有任何入链',
    },
  ],
};

describe('extractPostconditionReport', () => {
  it('从 verify:complete 的嵌套 data 中解析报告', () => {
    expect(
      extractPostconditionReport({
        type: 'fix:verify:complete',
        data: { message: 'done', data: { postcondition: cleanReport } },
      }),
    ).toEqual(cleanReport);
  });

  it('非法或不完整数据返回 null', () => {
    expect(extractPostconditionReport(undefined)).toBeNull();
    expect(
      extractPostconditionReport({
        type: 'fix:verify:complete',
        data: { data: { postcondition: { status: 'clean' } } },
      }),
    ).toBeNull();
  });
});

describe('buildPostconditionNotice', () => {
  it('clean 映射为成功提示', () => {
    expect(buildPostconditionNotice(cleanReport, t)).toEqual({
      tone: 'success',
      title: '后置校验通过',
      details: ['未发现残留问题。'],
    });
  });

  it('residual 映射为警告并最多展示三个有界摘要', () => {
    const longText = '很长的残留说明'.repeat(40);
    const report: PostconditionReport = {
      ...residualReport,
      residualFindings: [
        ...residualReport.residualFindings,
        { ...residualReport.residualFindings[0], pageSlug: 'c', description: longText },
        { ...residualReport.residualFindings[0], pageSlug: 'd', description: '第四条' },
      ],
    };
    const original = structuredClone(report);

    const notice = buildPostconditionNotice(report, t);

    expect(notice.tone).toBe('warning');
    expect(notice.title).toBe('发现 4 个残留问题');
    expect(notice.details).toHaveLength(3);
    expect(notice.details[2].length).toBeLessThanOrEqual(180);
    expect(report).toEqual(original);
  });

  it('semantic failed 优先显示语义复检未完成', () => {
    const notice = buildPostconditionNotice({
      ...residualReport,
      semanticStatus: 'failed',
      verificationError: 'Fix 语义后置复检未完成。',
    }, t);

    expect(notice.tone).toBe('warning');
    expect(notice.title).toBe('语义复检未完成');
    expect(notice.details.join(' ')).toContain('结构校验已完成');
  });

  // 服务端已把脱敏后的真实原因写进 verificationError（≤300 字、凭证已遮蔽）。
  // 不上屏的话「为什么没验成」就只有翻 worker 终端才知道，等于没修可见性。
  it('semantic failed 时把脱敏后的真实原因一并展示', () => {
    const notice = buildPostconditionNotice({
      ...residualReport,
      semanticStatus: 'failed',
      verificationError: 'Fix 语义后置复检未完成。原因：gateway 524 timeout',
    }, t);

    expect(notice.details.join(' ')).toContain('gateway 524 timeout');
  });

  it('只有固定文案（无真实原因）时不重复展示', () => {
    const notice = buildPostconditionNotice({
      ...residualReport,
      semanticStatus: 'failed',
      verificationError: 'Fix 语义后置复检未完成。',
    }, t);

    expect(notice.details.filter((line) => line.includes('复检未完成'))).toHaveLength(0);
  });

  // 把两侧真正接起来：断言用的不是手写字面量，而是与服务端同一个共享常量拼出的串。
  // 任一边改掉标记，这条会红。
  it('服务端按共享标记拼出的文案能被解析出原因', () => {
    const notice = buildPostconditionNotice({
      ...residualReport,
      semanticStatus: 'failed',
      verificationError:
        `Fix 语义后置复检未完成。${VERIFICATION_ERROR_REASON_MARKER}gateway 524 timeout`,
    }, t);

    expect(notice.details).toContain('gateway 524 timeout');
  });

  it('过长的真实原因按同一有界规则截断', () => {
    const notice = buildPostconditionNotice({
      ...residualReport,
      semanticStatus: 'failed',
      verificationError: `Fix 语义后置复检未完成。原因：${'很长的报错'.repeat(60)}`,
    }, t);

    const reasonLine = notice.details.find((line) => line.includes('很长的报错'));
    expect(reasonLine).toBeDefined();
    expect(reasonLine!.length).toBeLessThanOrEqual(180);
  });
});

import { describe, expect, it } from 'vitest';
import { normalizeMathDelimiters } from '@/lib/math-delimiters';
import { applyVerificationEdits } from '../verification-edits';
import { uniqueExcerptStart, VerificationExcerpts } from '../verification-excerpts';

const url = 'https://example.org/report';
const evidence = (excerpt: string, snippet: string) => [{
  excerpt, reason: '核对数字', query: '样本统计', results: [{ url, title: '报告', snippet }],
}];

describe('核对 Markdown 源码和可见数字', () => {
  it.each([
    '$-{25\\%}$', '$-\\mathrm{25\\%}$', '$-\\textbf{25\\%}$', '$-{{25\\%}}$',
    '${-}{25\\%}$', '$\\mathrm{-}\\mathrm{25\\%}$', '$-\\textcolor{red}{25\\%}$',
    '$-\\color{red}{25\\%}$', '$-\\displaystyle 25\\%$',
    '$-\\,\\mathbf{25\\%}$', '-\\(25\\%\\)', '−\\[25\\%\\]', '\\(-\\mathrm{25\\%}\\)',
    '![收益率$-\\mathrm{25\\%}$](/api/assets/s/p.webp)',
  ])('公式分组或原生定界符不能把负数 %s 摘为正值', value => {
    const snippet = '收益率为' + value + '。';
    const before = '20%', after = '25%', quote = '25\\%';
    const content = '本期收益率为20%。';
    expect(uniqueExcerptStart(snippet, quote)).toBe(-1);
    expect(uniqueExcerptStart(snippet, value)).toBe(snippet.indexOf(value));
    expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: snippet }] },
      [{ kind: 'source', before, after, quote }], 'self')).toThrow(/evidence/);
    expect(() => applyVerificationEdits({ content }, [{ before, after, citations: [{ url, quote }] }],
      evidence(before, snippet))).toThrow(/Citation/);
  });

  it.each([
    '~', '\\small ', '\\large ', '\\medspace ', '\\thickspace ', '\\negthinspace ', '\\negmedspace ',
    '\\negthickspace ', '\\enskip ', '\\nobreakspace ', '\\space ', '\\>', '\\tiny', '\\Huge',
    '\\hskip 1em ', '\\hskip25pt', '\\hspace{25pt}', '\\hspace*{.5em}', '\\kern.3em', '\\mkern 3mu',
    '\\mskip{2mu}', '\\quad', '\\sf ', '\\scriptsize ', '\\footnotesize ', '\\normalsize ',
  ])('公式中的排版 %s 不能拆开符号和百分比，也不能占用原稿位置', layout => {
    const token = '25\\%', sign = '-' + layout + token;
    const before = '20%', content = '本期收益率20%。';
    const negative = '本期收益率为$' + sign + '$。';
    const positive = '本期收益率为$' + layout + token + '$。';
    expect(uniqueExcerptStart(negative, token)).toBe(-1);
    expect(uniqueExcerptStart(negative, sign)).toBe(negative.indexOf(sign));
    expect(uniqueExcerptStart(positive, token)).toBe(positive.indexOf(token));
    expect(uniqueExcerptStart('$25' + layout + '\\%$', '25')).toBe(-1);
    for (const web of [false, true]) {
      const apply = (text: string, quote: string, after = '25%') => applyVerificationEdits(
        { content, relevantChunks: web ? [] : [{ text }] },
        [{ kind: 'source', before, after, quote, citations: [{ url, quote }] }], web ? evidence(before, text) : 'triage');
      expect(() => apply(negative, token)).toThrow(/Citation|evidence/);
      expect(apply(negative, sign, '-25%').content).toBe('本期收益率-25%。');
      expect(apply(positive, token).content).toBe('本期收益率25%。');
    }
  });

  it('公式间距、颜色参数与相邻运算数的边界不混淆', () => {
    const view = new VerificationExcerpts();
    expect(view.find('$\\hspace{25pt}30\\%$', '25')).toBe(-1);
    expect(view.find('$\\color{#222222}30$', '222222')).toBe(-1);
    const ratio = '比值为 $\\frac{25}{100}$。';
    for (const operand of ['25', '100']) expect(view.find(ratio, operand)).toBe(ratio.indexOf(operand));
  });

  it.each(['$\\mathrm{25\\%}$', '\\(25\\%\\)', '\\[25\\%\\]', '$+{25\\%}$'])(
    '可以按原始坐标选择带完整排版的正值 %s', value => {
      const text = '本期为' + value + '，上期另计。';
      expect(uniqueExcerptStart(text, value)).toBe(text.indexOf(value));
      expect(uniqueExcerptStart(text, '上期另计')).toBe(text.indexOf('上期另计'));
    });

  it.each([
    ['$$\n- 25\\%\n$$', '25\\%'], ['$$\n- 25\\%\n$$', ' 25\\%'],
    ['> $$\n> - 25\\%\n> $$', '25\\%'], ['~~~text\n- 25%\n~~~', '25%'],
  ])('公式与围栏中的负号不作为列表标记 %s', (block, quote) => {
    const snippet = '收益率如下。\n\n' + block + '\n\n结论。';
    const before = '20%', after = '25%';
    const content = '本期收益率为20%。';
    expect(uniqueExcerptStart(snippet, quote)).toBe(-1);
    expect(uniqueExcerptStart(snippet, '- ' + quote.trim())).toBe(snippet.indexOf('- '));
    expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: snippet }] },
      [{ kind: 'source', before, after, quote }], 'self')).toThrow(/evidence/);
    expect(() => applyVerificationEdits({ content }, [{ before, after, citations: [{ url, quote }] }],
      evidence(before, snippet))).toThrow(/Citation/);
  });

  it.each(['- 25%', '> - 25%', '1. 数据\n   - 25%', '$$\n25\\%\n$$'])(
    '真实列表和块公式中的完整正值仍可作为依据 %s', block => {
      const text = '结果如下。\n\n' + block;
      const quote = block.includes('\\') ? '25\\%' : '25%';
      expect(uniqueExcerptStart(text, quote)).toBe(text.indexOf(quote));
    });

  it.each([
    ['− 25%', ' 25%'], ['−\u202f25%', '\u202f25%'], ['− **25%**', ' **25%**'],
    ['−&nbsp;25%', '&nbsp;25%'], ['−$25\\%$', '25\\%'], ['−$25\\%$', '$25\\%$'],
    ['$-25\\%$', '25\\%'], ['−$25$', '25'], ['− $ 25\\% $', '$ 25\\% $'],
    ['![图注−$25\\%$](/api/assets/s/x.webp)', '25\\%'],
  ])('不能用前导空白或公式定界符把 %s 截成 %s', (value, quote) => {
    const snippet = '收益率为' + value + '。';
    const before = '20%', after = '25%';
    const content = '收益率为20%。';
    expect(uniqueExcerptStart(snippet, quote)).toBe(-1);
    expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: snippet }] },
      [{ kind: 'source', before, after, quote }], 'self')).toThrow(/evidence/);
    expect(() => applyVerificationEdits({ content }, [{ before, after, citations: [{ url, quote }] }],
      evidence(before, snippet))).toThrow(/Citation/);
    expect(() => applyVerificationEdits({ content: snippet, relevantChunks: [{ text: after }] },
      [{ kind: 'source', before: quote, after, quote: after }], 'triage')).toThrow(/exactly once/);
  });

  it.each(['− 25%', '−$25\\%$', '$-25\\%$', '$25$', ' $25\\%$ ', ' **25%** '])(
    '可以选中带符号或排版的完整数字 %s', value => {
      expect(uniqueExcerptStart('本组' + value + '。', value)).toBe(2);
    });

  it.each([
    '−**25%**', '**−**25%', '**−** 25%', '−[25%](https://example.org)', '−*25%*',
    '−\u200b25%', '−&ZeroWidthSpace;25%', '$-$$25%$',
    '1**25%**', '**1.**25%', '&#8722;25%', '&minus;25%', '−<span>25%</span>',
    '![图注−<span>25%</span>](/api/assets/s/p.webp)', '\n\n| 占比 |\n| --- |\n| - **25%** |\n\n',
    '−`25%`',
  ])('不能在证据或原稿中把 %s 截成 25%%', value => {
    const snippet = '统计结果为' + value + '。';
    const quote = '25%';
    const page = { content: '统计结果为20%。', relevantChunks: [{ text: snippet }] };
    const before = '20%', after = '25%';
    expect(uniqueExcerptStart(snippet, quote)).toBe(-1);
    expect(() => applyVerificationEdits(page, [{ kind: 'source', before, after, quote }], 'self')).toThrow(/evidence/);
    expect(() => applyVerificationEdits({ content: page.content },
      [{ before, after, citations: [{ url, quote }] }], evidence(before, snippet))).toThrow(/Citation/);
    expect(() => applyVerificationEdits({ content: snippet, relevantChunks: [{ text: '应为30%。' }] },
      [{ kind: 'source', before: quote, after: '30%', quote: '30%' }], 'triage')).toThrow(/exactly once/);
    expect(() => applyVerificationEdits({ content: snippet },
      [{ before: quote, after: '30%', citations: [{ url, quote: '30%' }] }], evidence(quote, '应为30%。'))).toThrow(/exactly once/);
  });

  it.each([
    ['\\[\n- 25\\%\n\\]', '25\\%'], ['\\[\n+ 25\\%\n\\]', '25\\%'],
    ['> \\[\n> - 25\\%\n> \\]', '25\\%'], ['\\[\n2025 % 旧稿 2024\n+ 20\n\\]', '2024'],
    ['\\[\n2025 % 旧稿 2024\n- 20\n\\]', '2024'], ['\\[\n2025 % **旧稿** 2024\n+ 20\n\\]', '2024'],
  ])('整篇归一前后都不能把 %s 中截断的数字或注释拿来作证', (formula, quote) => {
    const before = '20%', after = '25%';
    const content = '本期收益率为20%。';
    const first = '前文 \\(1\\) 和 \\[2\\]。\n\n';
    const raw = first + formula + '\n\n结论。';
    for (const snippet of [raw, normalizeMathDelimiters(raw)]) {
      const view = new VerificationExcerpts();
      expect(view.find(snippet, quote)).toBe(-1);
      const intact = snippet + '\n\n真实值 $' + quote + '$。';
      expect(view.find(intact, quote)).toBe(intact.lastIndexOf(quote));
      const entry = { before, after, kind: 'source', quote, citations: [{ url, quote }] };
      for (const stage of ['self', 'triage', evidence(before, snippet)] as const) {
        expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: snippet }] }, [entry], stage))
          .toThrow(/Citation|evidence/);
      }
      if (quote === '25\\%') {
        const signed = snippet.includes('- 25') ? '- 25\\%' : '+ 25\\%';
        expect(uniqueExcerptStart(snippet, signed)).toBe(snippet.indexOf(signed));
      }
    }
  });

  it.each(['\\(  25\\%  \\)', '\\[  25\\%  \\]', '\\[\n  25\\%\n\\]', '> \\[\n> 25\\%\n> \\]'])(
    '定界符变化不影响完整数值和相邻真实列表 %s 的原稿位置', formula => {
      const text = '说明 \\(1\\)。\n\n' + formula + '\n\n- 25%\n- 30%\n\n结论。';
      for (const part of [formula, '25\\%', '25%', '30%', '结论']) {
        expect(uniqueExcerptStart(text, part)).toBe(text.indexOf(part));
      }
    });

  it('图注公式中的百分比应按可见值匹配，仍按原始位置编辑', () => {
    const before = '$20\\%$', after = '$25\\%$';
    const content = '![试点' + before + '。](/api/assets/s/x.webp)';
    const snippet = content.replace(before, after);
    expect(uniqueExcerptStart(snippet, after)).toBe(snippet.indexOf(after));
    const result = applyVerificationEdits({ content }, [{ before, after, citations: [{ url, quote: after }] }],
      evidence(before, snippet));
    expect(result.content).toBe(snippet);
  });

  it.each(['**25%**', '[25%](https://example.org)', '![试点 **25%**](/api/assets/s/x.webp)', '−**25%**，试点**25%**'])(
    '证据中仍可引用后面完整出现的 25%%，原文为 %s', value => {
      const snippet = '公开结果为' + value + '。';
      const before = '20%', after = '25%';
      const content = '试点**20%**。';
      const result = applyVerificationEdits({ content }, [{ before, after, citations: [{ url, quote: after }] }],
        evidence(before, snippet));
      expect(result.content).toBe('试点**25%**。');
      expect(result.cited).toMatchObject([{ url, snippet }]);
    });

  it('完整引用带格式的负数仍可更正', () => {
    const before = '−**20%**', after = '−**25%**';
    const result = applyVerificationEdits({ content: before, relevantChunks: [{ text: '试点' + after + '。' }] },
      [{ before, after, kind: 'source', quote: after }], 'self');
    expect(result.content).toBe(after);
  });
});

describe('摘录按段落核对可见内容', () => {
  const content = '本期为20%。';
  const before = '20%', after = '25%';
  const quote = '总共20次，成功5次';
  const urlQuote = (text: string) => [{ url, quote: text }];

  it.each([
    ['−\n25%', '25%'], ['−\r\n  25%', '25%'], ['−\r**25%**', '25%'], ['−\\\n25%', '25%'],
    ['−  \n25%', '25%'], ['−\n[[收益率|25%]]', '25%'], ['**−**\n[25%](/rate)', '25%'],
    ['25\n%', '25'], ['25\r\n‰', '25'], ['1\n025%', '025%'], ['1\n025%', '1'],
    ['−\n 25%', '\n 25%'], ['−\n$25\\%$', '25\\%'],
  ])('不能隔着段内换行拆出数字 %s', (value, part) => {
    const snippet = '增长率为' + value + '。';
    expect(uniqueExcerptStart(snippet, part)).toBe(-1);
    expect(uniqueExcerptStart(snippet, value)).toBe('增长率为'.length);
    for (const stage of ['self', 'triage'] as const) {
      expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: snippet }] },
        [{ kind: 'source', before, after, quote: part }], stage)).toThrow(/evidence/);
    }
    expect(() => applyVerificationEdits({ content }, [{ before, after, citations: urlQuote(part) }],
      evidence(before, snippet))).toThrow(/Citation/);
  });

  it.each(['\n', '\r', '\r\n  ', '  \n', '\\\n', '\t', '  ', '\u00a0'])(
    '排版用的空白 %j 不影响原话保护，保留原文和逐字摘录位置', space => {
      const original = quote + '，成功率为 20%。';
      const wrapped = original.replace(' ', space);
      for (const [draft, snippet] of [[original, wrapped], [wrapped, original]]) {
        const page = { content: draft, relevantChunks: [{ text: snippet }] };
        expect(uniqueExcerptStart(draft, before)).toBe(draft.indexOf(before));
        for (const stage of ['self', 'triage'] as const) {
          expect(() => applyVerificationEdits(page, [{ before, after, quote, kind: 'calculation' }], stage)).toThrow(/verbatim/);
        }
        const citations = urlQuote(snippet);
        expect(() => applyVerificationEdits({ content: draft }, [{ before, after, citations }],
          evidence(before, snippet))).toThrow(/verbatim/);
        const corrected = draft + '按所给数量复算为25%。';
        expect(applyVerificationEdits({ content: draft }, [{ before: draft, after: corrected, citations }],
          evidence(draft, snippet)).content).toBe(corrected);
        if (snippet !== original) expect(new VerificationExcerpts().has(snippet, original)).toBe(false);
      }
    });

  it.each([
    '总共20次，成功5次，成功\n率为20%。', '总共20次，成功5次，成功率为\r\n20%。',
    '总共20次，成功5次，\n成功率为20%。', '总共20次，成功5次，成功率为20%\n。',
    '总共20次，成功5次，[[rate|成功率]]\n为20%。', '总共20次，成功5次，成功率为\n**20%**。',
    '总共20次，成功5次，成功率为 20%。',
  ])('中文原句 %s 与无空格写法双向核对，仅在原话外说明', wrapped => {
    const plain = quote + '，成功率为20%。';
    for (const [draft, snippet] of [[plain, wrapped], [wrapped, plain]]) {
      for (const stage of ['self', 'triage', evidence(before, snippet)] as const) {
        const page = { content: draft, relevantChunks: Array.isArray(stage) ? [] : [{ text: snippet }] };
        const edit = { before, after, kind: 'calculation', quote, citations: urlQuote(quote) };
        expect(() => applyVerificationEdits(page, [edit], stage)).toThrow(/verbatim/);
        const corrected = draft + '按所给数量复算为25%。';
        const target = typeof stage === 'string' ? stage : evidence(draft, snippet);
        expect(applyVerificationEdits(page, [{ ...edit, before: draft, after: corrected }], target).content).toBe(corrected);
      }
    }
  });

  it.each([['A B', 'AB'], ['1 250', '1250'], ['甲\n\n乙', '甲乙'], ['- 甲\n- 乙', '甲乙']])(
    '原话比较不能把 %j 拼成 %j', (raw, joined) => {
      const excerpts = new VerificationExcerpts();
      expect(excerpts.statements([raw])).not.toContain(joined);
      expect(excerpts.prose(raw).comparable.text.trim()).not.toBe(joined);
    });

  it.each(['为−\n\n25%', '- −\n- 25%', '## −\n25%', '| 变化 | 数字 |\n|---|---|\n| − | 25% |',
    '为−\n\n[[收益率|25%]]', '为−\n\n> 25%', '为−\n\n- 25%'])(
    '不能跨块将 %s 中正值当成负数', snippet => {
      expect(uniqueExcerptStart(snippet, after)).toBe(snippet.indexOf(after));
      expect(applyVerificationEdits({ content }, [{ before, after, citations: urlQuote(after) }],
        evidence(before, snippet)).content).toBe('本期为25%。');
    });
});

describe('证据摘录需要有实际显示的文字', () => {
  const content = '该论文发表于2023年。';
  const before = '2023', after = '2024';
  const entry = { before, after, kind: 'source', quote: after, citations: [{ url, quote: after }] };
  it.each([
    '[下载原文](/archive/2024/report.pdf)', '![下载原文](/api/assets/s/2024/report.png)',
    '[原文](/file "2024")', '[原文][doc]\n\n[doc]: /archive/2024/report.pdf', '<!-- 旧稿发表于2024年 -->',
    '<span data-time="2024">下载</span>', '[[2024|下载原文]]', '\n\n[^a]: 2024',
    '\n\n| 论文 |\n|---|\n| 正文 | 2024 |',
  ])('网址、属性、注释或未渲染的 %s 中的年份不能单独作为更正依据', hidden => {
    const snippet = '该论文发表于2025年。' + hidden;
    for (const stage of ['self', 'triage'] as const) {
      expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: snippet }] }, [entry], stage)).toThrow(/evidence/);
    }
    expect(() => applyVerificationEdits({ content }, [entry], evidence(before, snippet))).toThrow(/Citation/);
    const visible = snippet + '\n\n初版日期是2024年。';
    expect(new VerificationExcerpts().find(visible, after)).toBe(visible.lastIndexOf(after));
    expect(applyVerificationEdits({ content }, [entry], evidence(before, visible)).content).toBe('该论文发表于2024年。');
  });

  it.each(['[2024](/archive/2025)', '![2024](/api/assets/s/2025.png)', '[[2025|2024]]',
    '见注释[^a]。\n\n[^a]: 2024', '[^a]: 2024\n\n见注释[^a]。', '见注释[^a]。\n\n[^a]: 见[^b]\n\n[^b]: 2024',
    '| 年份 |\n|---|\n| 2024 |'])('可见的 %s 中的年份仍可用于修订', snippet => {
      expect(applyVerificationEdits({ content }, [entry], evidence(before, snippet)).content).toBe('该论文发表于2024年。');
    });

  it.each([
    '论文发表于 $2025 % 旧稿 2024$ 年。', '年份为 $2025 \\\\% 2024$。',
    '$$\n2025 % 旧稿 2024\n$$', '> $$\n> 2025 % 旧稿 2024\n> $$',
    '年份为 \\(2025 % 旧稿 2024\\)。', '年份为 \\[2025 % 旧稿 2024\\]。',
    '\\[\n2025 % 旧稿 2024\n\\]', '论文发表于 $2025 % 2024\n+1$ 年。',
    '~~~text 旧稿发表于2024年\n现稿发表于2025年\n~~~', '~~~2024\n现稿发表于2025年\n~~~',
    '> ~~~text 2024\r\n> 2025\r\n> ~~~', '```text 2024\n发布时间 2025\n```',
  ])('不能只凭公式注释或代码围栏元数据更改年份 %s', snippet => {
    const view = new VerificationExcerpts();
    expect(view.has(snippet, after)).toBe(false);
    expect(view.find(snippet + '\n\n初稿2024年。', after)).toBe(snippet.length + 4);
    expect(view.find(snippet, '2025')).toBe(snippet.indexOf('2025'));
    for (const stage of ['self', 'triage'] as const) {
      expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: snippet }] }, [entry], stage)).toThrow(/evidence/);
    }
    expect(() => applyVerificationEdits({ content }, [entry], evidence(before, snippet))).toThrow(/Citation/);
  });

  it.each([
    '年份 $2025\\% = 2024$。', '年份 $2025 \\\\\\% = 2024$。', '年份 \\(2025\\% = 2024\\)。',
    '年份 $2025% 2024$，初稿2024年。', '年份 \\(2025% 2024\\)，初稿2024年。',
    '$$\n2025 % 2024\n=2024\n$$', '~~~text 旧稿2024年\n现稿2024年\n~~~',
    '~~~text\n2025 % 2024 &amp; 参照\n~~~', '~~~text\n2025 % \\\\ 2024\n~~~',
    '    ~~~2024\n    2025', '行内代码 `25% 2024`。', '纯文本 25% 2024 年。',
  ])('保留转义百分号、代码正文和注释外的准确位置 %s', snippet => {
    const view = new VerificationExcerpts();
    expect(view.find(snippet, after)).toBe(snippet.lastIndexOf(after));
    expect(applyVerificationEdits({ content }, [entry], evidence(before, snippet)).content).toBe('该论文发表于2024年。');
  });

  it.each(['$2025\\% + 2024$', '$2025 \\\\\\% + 2024$', '\\(2025\\% + 2024\\)', '$$\n2025 % 2024\n+ 2024\n$$'])(
    '选中注释外的有符号数字仍须保留正号 %s', snippet => {
      const view = new VerificationExcerpts();
      expect(view.has(snippet, after)).toBe(false);
      expect(view.find(snippet, '+ 2024')).toBe(snippet.indexOf('+ 2024'));
    });

  it.each(['**旧稿** 2024', '**2024**', '~~原版~~ 2024', '[2024](/paper)', '`2024`', '<span>旧稿</span> 2024', '**2024** 另有20%'])(
    '原生公式内的注释跨过多个 Markdown 节点 %s 时也不能单独作为证据', legacy => {
      for (const formula of ['\\(2025 % ' + legacy + '\\)', '\\[2025 % ' + legacy + '\\]',
        '\\[\n2025 % ' + legacy + '\n\\]', '$2025 % ' + legacy + '$']) {
        const lead = '前一年占比10%，论文发表于';
        const snippet = formula.includes('\n') ? lead + '\n\n' + formula + '\n\n。' : lead + formula + '。';
        const view = new VerificationExcerpts();
        expect(view.has(snippet, after)).toBe(false);
        expect(view.find(snippet, '2025')).toBe(snippet.indexOf('2025'));
        const added = snippet + '初稿于2024年发布，后续样本占比25%。';
        expect(view.find(added, after)).toBe(added.lastIndexOf(after));
        expect(view.has(added, '25%')).toBe(true);
        expect(view.has(added, '10%')).toBe(true);
        for (const stage of ['self', 'triage', evidence(before, snippet)] as const) {
          expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: snippet }] }, [entry], stage)).toThrow(/Citation|evidence/);
        }
      }
    });

  it('写入时未转为公式的多行文字中百分号之后的文字仍然可见', () => {
    const literal = '前一年占比10%，论文发表于\\[\n2025 % **旧稿** 2024\n\\]。';
    expect(normalizeMathDelimiters(literal)).toBe(literal);
    expect(new VerificationExcerpts().find(literal, after)).toBe(literal.indexOf(after));
  });

  it('同样核对非数字的摘录', () => {
    const view = new VerificationExcerpts();
    for (const token of ['<!-- 试点 -->', '[文档](/试点)', '[[试点|正式]]']) {
      expect(view.has('正式。' + token, '试点')).toBe(false);
      expect(view.has('先试点。' + token, '试点')).toBe(true);
    }
  });
});

describe('按 Wiki 链接的显示文字核对原文', () => {
  const sentence = '本次试点共20次，成功5次，成功率20%。';
  const before = '20%', after = '25%';
  it.each(['[[试点]]', '[[pilot|试点]]', '[[pilot|**试点**]]', '[[other:试点#统计]]',
    '[[other:pilot#统计|试点]]', '[[other:pilot#统计| 试点 ]]', '[[pilot|试&#28857;]]',
    '[[pilot|`试点`]]', '[试点](/wiki/pilot)', '**试点**'])(
    '显示为同一句话的 %s 只能在原文外补充复算', label => {
      const content = sentence.replace('试点', label);
      const excerpts = new VerificationExcerpts();
      const view = excerpts.prose(content);
      expect(view.text.trim()).toBe(sentence);
      expect(view.starts[view.text.indexOf(before)]).toBe(content.indexOf(before));
      for (const stage of ['self', 'triage'] as const) {
        for (const kind of ['source', 'calculation']) {
          const edit = { kind, before, after, quote: '共20次，成功5次' };
          expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: sentence }] }, [edit], stage))
            .toThrow(/verbatim/);
        }
      }
      for (const [draft, snippet] of [[content, sentence], [sentence, content]]) {
        const citations = [{ url, quote: snippet }];
        expect(() => applyVerificationEdits({ content: draft }, [{ before, after, citations }], evidence(before, snippet)))
          .toThrow(/verbatim/);
        const summary = draft + '按所给两数复算为25%。';
        expect(applyVerificationEdits({ content: draft }, [{ before: draft, after: summary, citations }],
          evidence(draft, snippet)).content).toBe(summary);
      }
    });

  it.each(['−[[收益率|25%]]', '−[[测试:收益率|**25%**]]', '−[[other:25%#样本]]',
    '[[loss|−]]25%', '[[loss|−25%]]', '[[loss|−**25%**]]'])('不把 %s 中的负数摘为正数', snippet => {
    expect(uniqueExcerptStart(snippet, after)).toBe(-1);
    expect(uniqueExcerptStart(snippet, snippet)).toBe(0);
    expect(() => applyVerificationEdits({ content: before }, [{ before, after, citations: [{ url, quote: after }] }],
      evidence(before, snippet))).toThrow(/Citation/);
  });

  it.each(['[[25%|试点]]', '[[试点#25%]]', '−[[25%|25%]]'])('不能从 %s 的目标或锚点截取正数', snippet => {
    expect(() => applyVerificationEdits({ content: before }, [{ before, after, citations: [{ url, quote: after }] }],
      evidence(before, snippet))).toThrow(/Citation/);
  });

  it('链接别名显示的冒号引出原话，其后独立更正仍按原稿位置生效', () => {
    const content = '[[报告|原报告写道：]]“已经全部通过”。\n\n成功率20%。';
    const page = { content, relevantChunks: [{ text: '更正：仅部分通过，成功率25%。' }] };
    const edit = { kind: 'source', quote: '仅部分通过' };
    expect(() => applyVerificationEdits(page, [{ ...edit, before: '已经全部通过', after: '仅部分通过' }], 'self'))
      .toThrow(/verbatim/);
    const result = applyVerificationEdits(page, [{ kind: 'source', quote: after, before, after }], 'triage');
    expect(result.content).toBe(content.replace(before, after));
    expect(result.ranges[0].start).toBe(content.indexOf(before));
  });

  it('不折叠代码、公式、畸形目标和图片替代文本里的字面方括号', () => {
    const view = new VerificationExcerpts();
    for (const token of ['`[[x|示例]]`', '$[[x|示例]]$', '[[**x**|示例]]', '![[[x|示例]]](/api/assets/s/x.webp)']) {
      expect(view.prose(token + ' 和 [[a|正文]]。').text.trim()).toBe('[[x|示例]] 和 正文。');
    }
  });

  it.each([
    ['**[[pilot|试点]]**', '**试点**'], ['[[pilot|  **试点**  ]]', '  试点  '],
    ['[[pilot|[试点](/report)]]', '[[pilot|试点]]'], ['[[p**ilot**|试点]]', '[[pilot|试点]]'],
  ])('按阅读页显示保留 %s 周围的字面排版和未成链内容', (token, shown) => {
    const content = sentence.replace('试点', token);
    const snippet = sentence.replace('试点', shown);
    const view = new VerificationExcerpts().prose(content);
    expect(view.text.trim()).toBe(snippet);
    expect(view.starts[view.text.indexOf(before)]).toBe(content.indexOf(before));
    expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: snippet }] },
      [{ before, after, kind: 'calculation', quote: '共20次，成功5次' }], 'self')).toThrow(/verbatim/);
  });
});

describe('核查写入后仍能使用的链接和图片', () => {
  const quote = '更正为 x 的平方。';
  it.each(['[x](/wiki/index)', '![x](/api/assets/s/a.webp)', '[[index|x]]', '[x][a]', '![x][a]'])(
    '不能用公式包住已有的 %s，但可以在旁边补公式', token => {
      const before = '函数值为 ' + token + '。';
      const prefix = '前文有 \\(a\\)。\n\n';
      const content = prefix + before + (token.endsWith('[a]') ? '\n\n[a]: /api/assets/s/a.webp' : '');
      const page = { content, relevantChunks: [{ text: quote }] };
      const edits = (after: string) => [{ before, after, kind: 'source', quote, citations: [{ url, quote }] }];
      for (const stage of ['self', 'triage', evidence(before, quote)] as const) {
        for (const formula of ['\\(' + token + '^2\\)', '\\[' + token + '^2\\]', '$' + token + '^2$']) {
          expect(() => applyVerificationEdits(page, edits('函数值为 ' + formula + '。'), stage)).toThrow();
        }
        const valid = '函数值为 ' + token + ' 的平方 \\(x^2\\)。';
        const result = applyVerificationEdits(page, edits(valid), stage);
        expect(result.content).toBe(content.replace(before, valid));
        expect(result.ranges).toEqual([{ start: prefix.length, end: prefix.length + before.length }]);
        expect(result.cited).toHaveLength(Array.isArray(stage) ? 1 : 0);
      }
    });

  it('原生块公式不能在写入时吞掉答案分隔符', () => {
    const before = '> 计算 x\n>\n> ---\n>\n> 结果是 x';
    const content = '> [!quiz] 计算\n' + before;
    const after = '> \\[\n' + before + '\n> \\]';
    expect(() => applyVerificationEdits({ content }, [{ before, after }], 'self')).toThrow(/container/);
    const valid = before.replace('结果是 x', '结果是 \\(x^2\\)');
    expect(applyVerificationEdits({ content }, [{ before, after: valid }], 'self').content).toContain(valid);
  });
});

describe('自测答案在写入后仍位于首个分隔符后', () => {
  const header = '> [!quiz] 自测\n';
  const snippet = '正确结果是丁。';
  const answer = '\n> 答案：丁。';
  const split = '\n>\n> ---\n>';
  const end = split + '\n> 解析：略。';
  const question = '> 给出结果。';
  const revised = '> 给出正确结果。';
  const verify = (content: string, before: string, after: string, web: boolean) => applyVerificationEdits(
    { content, relevantChunks: web ? [] : [{ text: snippet }] },
    [{ before, after, kind: 'source', quote: '正确结果', citations: [{ url, quote: '正确结果' }] }],
    web ? evidence(before, snippet) : 'self');

  it.each(['\n', '\r\n', '\r'])('跨过两条分隔符时不能用后面的分隔符替代首条，换行符为 %j', eol => {
    const lines = (s: string) => s.replaceAll('\n', eol);
    const intro = header + '>\n', outro = '\n> 解析：略。';
    const before = lines(question + split + answer + split);
    const content = lines(intro) + before + lines(outro);
    const failures = [
      revised + '\n> ---\n>' + answer + split, // 第一条变成 Setext 标题下划线
      revised + answer + split + split, // 数量没变，但答案被移到题干
      revised + split + split + answer.replace('丁', '甲') + '\n> 额外解释。' + split, // 选区内同时重写两侧
    ];
    for (const web of [true, false]) {
      for (const invalid of failures) {
        expect(() => verify(content, before, lines(invalid), web)).toThrow(/answer/);
      }
      for (const valid of [revised + split + answer + split, question + split + answer.replace('丁', '甲') + split]) {
        const after = lines(valid);
        expect(verify(content, before, after, web).content).toBe(lines(intro) + after + lines(outro));
      }
    }
  });

  it.each(['\n', '\r\n', '\r'])('整题改题干时可在完整保留的答案前补充说明 %j', eol => {
    const lines = (s: string) => s.replaceAll('\n', eol);
    const before = lines(header + question + split + answer + end);
    const after = lines(header + revised + split + '\n> 按原始资料计算。' + answer + end);
    for (const web of [true, false]) expect(verify(before, before, after, web).content).toBe(after);
  });

  it('纯 CRLF 的原生公式不归一时，题干与答案的分隔位置仍然有效', () => {
    const lines = (s: string) => s.replaceAll('\n', '\r\n');
    const before = lines(header + question + split + answer + end);
    const after = lines(header + revised + '\n>\n> \\[' + split + '\n> \\]' + answer + end);
    expect(normalizeMathDelimiters(after)).toBe(after);
    for (const web of [true, false]) expect(verify(before, before, after, web).content).toBe(after);
  });

  it.each(['\n', '\r', '\r\n'])('选区含题外换行或后文仍不能丢失答案行的引用标记，换行 %j', eol => {
    const lines = (s: string) => s.replaceAll('\n', eol);
    const intro = lines('正文。\n\n' + header + question + split + '\n');
    const old = '> 答案：20%。', revised = '答案：25%。';
    const suffix = lines('\n\n下一段。');
    const content = intro + old + suffix;
    const snippet = '勘误，正确结果是25%。';
    for (const tail of [eol, eol + eol, suffix, '']) {
      const before = old + tail;
      const fixed = '> ' + revised + tail;
      const edit = { before, quote: '25%', kind: 'source', citations: [{ url, quote: '25%' }] };
      for (const stage of ['self', 'triage', evidence(before, snippet)] as const) {
        const change = (after: string) => applyVerificationEdits({ content, relevantChunks: [{ text: snippet }] },
          [{ ...edit, after }], stage);
        expect(() => change(revised + tail)).toThrow(/answer/);
        expect(() => change(old + eol + eol + revised + tail)).toThrow(/answer/);
        const result = change(fixed);
        expect(result.content).toBe(intro + '> ' + revised + suffix);
        expect(result.cited).toHaveLength(Array.isArray(stage) ? 1 : 0);
      }
    }
  });

  it('跨过题框起点的修订不能把题内答案移到题前', () => {
    const before = '\n\n' + header + question + split + answer + end;
    const content = '正文。' + before;
    const after = '\n\n答案：丁。\n\n' + header + revised + split + answer + end;
    for (const web of [true, false]) expect(() => verify(content, before, after, web)).toThrow(/answer/);
  });

  it.each(['题前', '题后'])('选区包含完整自测题时，仍能在%s的引文旁补充更正', where => {
    const citation = '“试点成功率20%。”';
    const quiz = header + question + split + answer + end;
    const before = where === '题前' ? citation + '\n\n' + quiz : quiz + '\n\n' + citation;
    const after = before.replace(citation, citation + '（更正为25%。）');
    const spill = where === '题前' ? citation + '\n\n答案：丁。' : '答案：丁。\n\n' + citation;
    const snippet = '试点成功率是25%。';
    const entry = { before, after, quote: snippet, kind: 'source', citations: [{ url, quote: snippet }] };
    for (const stage of ['self', 'triage', evidence(before, snippet)] as const) {
      const result = applyVerificationEdits({ content: before, relevantChunks: [{ text: snippet }] }, [entry], stage);
      expect(result.content).toBe(after);
      const unsafe = { ...entry, after: before.replace(citation, spill) };
      expect(() => applyVerificationEdits({ content: before, relevantChunks: [{ text: snippet }] }, [unsafe], stage))
        .toThrow(/answer/);
    }
  });

  it('题前、题干和答案可在同一批中分别修改', () => {
    const first = '史料简介。', after = '据更新资料介绍。';
    const old = answer.slice(1), corrected = '> 答案应为甲。';
    const content = first + '\n\n' + header + question + split + answer + end;
    const entries = [[first, after], [question, revised], [old, corrected]].map(([before, next]) =>
      ({ before, after: next, quote: '正确结果', kind: 'source' }));
    for (const stage of ['self', 'triage'] as const) {
      const result = applyVerificationEdits({ content, relevantChunks: [{ text: snippet }] }, entries, stage);
      expect(result.content).toBe(content.replace(first, after).replace(question, revised).replace(old, corrected));
    }
  });

  it.each(['---', '* * *', '___'])('拒绝公式吞掉首个 %s 后退到下一个分隔符', marker => {
    const before = question + split.replace('---', marker);
    const content = header + before + answer + end;
    const after = revised + '\n>\n> \\[\n>\n> ' + marker + '\n> \\]\n>';
    const valid = revised + ' \\(x\\)' + split.replace('---', marker);
    for (const web of [true, false]) {
      expect(() => verify(content, before, after, web)).toThrow(/container|answer/);
      expect(verify(content, before, valid, web).content).toBe(header + valid + answer + end);
    }
  });

  it.each(['![答案](/api/assets/s/a.webp)', '![答案][a]'])('整题选中也不允许 %s 从答案跨到题干', image => {
    const suffix = image.endsWith('[a]') ? '\n\n[a]: /api/assets/s/a.webp' : '';
    const before = header + question + split + answer + '\n> ' + image + end;
    const content = before + suffix;
    const after = header + revised + '\n> ' + image + split + answer + end;
    for (const web of [true, false]) {
      expect(() => verify(content, before, after, web)).toThrow();
      expect(() => verify(after + suffix, after, before, web)).toThrow();
      const ok = before.replace(question, revised + ' \\(x\\)');
      expect(verify(content, before, ok, web).content).toBe(ok + suffix);
    }
  });
});

describe('核查公式按写入时的定界符和阅读页的百分号处理', () => {
  const before = '20%', content = '本次成功率为20%。', quote = '成功率为25%。';
  const verify = (after: string, web: boolean, target = before, draft = content) => web
    ? applyVerificationEdits({ content: draft }, [{ before: target, after, citations: [{ url, quote }] }],
      evidence(target, quote))
    : applyVerificationEdits({ content: draft, relevantChunks: [{ text: quote }] },
      [{ kind: 'source', before: target, after, quote }], 'self');

  it.each(['$25%$', '\\(25%\\)', '\\[25%\\]', '$$25%$$', '$25\\\\%$', '$$ \n25%\n$$'])(
    '不能引入会被 TeX 吞掉的百分号 %s', value => {
      for (const web of [true, false]) {
        expect(() => verify(value, web, content)).toThrow();
        expect(() => verify(value, web)).toThrow();
      }
    });

  it.each(['25%', '$25\\%$', '\\(25\\%\\)', '$\\mathrm{25\\%}$'])('保留可见的更正 %s', value => {
    for (const web of [true, false]) expect(verify(value, web).content).toBe('本次成功率为' + value + '。');
  });

  it.each(['$$\n25\\%', '$$注释\n25\\%', '本次为$$\n25\\%\n$$。'])('不能把后文卷入未闭合的公式 %s', formula => {
    const draft = content + '\n\n还有一条结论。';
    expect(() => verify(formula, true, content, draft)).toThrow();
    const fixed = '$$\n25\\%\n$$';
    expect(verify(fixed, true, content, draft).content).toBe(fixed + '\n\n还有一条结论。');
  });

  it.each([
    ['$$x=\n25\\%\n$$', '$$\nx=\n25\\%\n$$'],
    ['$$\n25\\%\n$$。', '$$25\\%$$。'],
  ])('写入时能完整重排的 %s 仍保留公式与后文', (formula, rendered) => {
    const suffix = '\n\n还有一条结论。';
    const result = verify(formula, true, content, content + suffix);
    expect(result.content).toBe(formula + suffix);
    expect(normalizeMathDelimiters(result.content)).toBe(rendered + suffix);
  });

  it.each(['“成功率20%。”', '“试点全部通过。”'])('不能把原话 %s 放进新公式，允许在外面补充公式', original => {
    for (const web of [true, false]) {
      for (const after of ['复算为 $25%（原文：' + original + '）$', '复算为25%。\n\n$$\n% ' + original + '\n$$',
        '$\\text{' + original + '}$', '\\(\\text{' + original + '}\\)']) {
        expect(() => verify(after, web, original, original)).toThrow();
      }
      const shown = '$25\\%$（原文：' + original + '）';
      expect(verify(shown, web, original, original).content).toBe(shown);
    }
  });

  it('已有公式注释不影响其他句子的修正，仍可订正同一公式中未转义的百分号', () => {
    const draft = '$x=1 % 注释$\n\n' + content;
    expect(verify('25%', true, before, draft).content).toBe(draft.replace(before, '25%'));
    expect(verify('$25\\%$', true, '$20%$', '$20%$').content).toBe('$25\\%$');
  });
});

describe.each(['\n', '\r\n', '\r'])('核查保持原稿换行 %j 和行首位置', eol => {
  const lines = (s: string) => s.replaceAll('\n', eol);
  const prefix = lines('正文。\n\n');
  const suffix = lines('\n\n下一段。');

  it('只修订学习辅助里明确标记的引用行', () => {
    const before = '> 2+2=5。', after = '> 2+2=4。';
    const content = prefix + '> [!example] 算例' + eol + before + suffix;
    const edit = { kind: 'aid', before, after, quote: '2+2' };
    expect(applyVerificationEdits({ content }, [edit], 'self').content).toBe(content.replace(before, after));
    expect(() => applyVerificationEdits({ content }, [{ ...edit, before: before.slice(2) }], 'self')).toThrow(/evidence/);
  });

  it('允许闭合的块公式，拒绝缺少闭合标记的公式', () => {
    const before = lines('$$\n20\\%\n$$'), after = lines('$$\n25\\%\n$$');
    const content = prefix + before + suffix;
    const edit = { kind: 'source', before, after, quote: '25%' };
    const page = { content, relevantChunks: [{ text: '勘误为25%。' }] };
    expect(applyVerificationEdits(page, [edit], 'triage').content).toBe(prefix + after + suffix);
    expect(() => applyVerificationEdits(page, [{ ...edit, after: after.slice(0, -2) }], 'triage')).toThrow(/formula/);
  });

  it('列表的连字符与块内的负号区分开', () => {
    const item = prefix + '数据如下。' + eol + '- 25%' + suffix;
    const formula = prefix + lines('$$\n- 25\\%\n$$') + suffix;
    expect(uniqueExcerptStart(item, '25%')).toBe(item.indexOf('25%'));
    expect(uniqueExcerptStart(formula, '25\\%')).toBe(-1);
    expect(uniqueExcerptStart(formula, '- 25\\%')).toBe(formula.indexOf('- 25'));
  });

  it('Mermaid 标签只可补引号和清行尾，不能改变连接或换行', () => {
    const before = lines('~~~mermaid\nflowchart LR\nA --> B[函数 p(z)] \t\n~~~');
    const after = lines('~~~mermaid\nflowchart LR\nA --> B["函数 p(z)"]\n~~~');
    const content = prefix + before + suffix, quote = '函数 p(z)';
    const check = (text: string) => applyVerificationEdits({ content }, [{
      before, after: text, citations: [{ url, quote }],
    }], evidence(before, quote));
    expect(check(after).content).toBe(prefix + after + suffix);
    expect(() => check(after.replace('B[', 'C['))).toThrow(/code/);
    expect(() => check(after.replace(eol, eol === '\r' ? '\n' : '\r'))).toThrow(/code/);
  });
});

describe('核查说明和原文的边界', () => {
  const statement = '总共20次，成功5次，成功率20%。';
  const notice = '更正通知：复查后，成功率为25%。';
  const quote = '成功率为25%';

  it.each(['“' + statement + '”', '「成功率20%」', '&ldquo;20%&rdquo;', '“结果为**20%**”', '"20%"'])(
    '新材料可以说明分歧，不能替换旧报告中的 %s', original => {
      const content = '原报告写道：' + original;
      const before = '20%', after = '25%';
      expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: notice }] },
        [{ kind: 'source', before, after, quote }], 'triage')).toThrow(/verbatim/);
      expect(() => applyVerificationEdits({ content }, [{ before, after, citations: [{ url, quote }] }],
        evidence(before, notice))).toThrow(/verbatim/);
      const correction = original + '（' + notice + '）';
      const revised = applyVerificationEdits({ content }, [{ before: original, after: correction, citations: [{ url, quote }] }],
        evidence(original, notice));
      expect(revised.content).toBe('原报告写道：' + correction);
      expect(revised.cited).toHaveLength(1);
    });

  it.each(['“' + statement + '”', '“已经全部通过”'])('无材料时也只能在 %s 的引号外追加说明', original => {
    const content = '档案写道：' + original;
    const before = original.slice(1, -1), note = '（存疑，需复核。）';
    const edit = { kind: 'conflict', before, after: before + note, quote: before };
    expect(() => applyVerificationEdits({ content }, [edit], 'self')).toThrow(/verbatim/);
    expect(applyVerificationEdits({ content }, [{ ...edit, before: original, after: original + note }], 'self')
      .content).toBe(content + note);
  });

  it.each(['<!--' + statement + '-->', '按原文计算应为25%。<!--' + statement + '-->',
    '<div>\n' + statement + '\n</div>', '---\n' + statement + '\n---', '[^note]: ' + statement])(
    '核查不能把保留的原文藏进不可见的 Markdown 节点 %s', after => {
      const before = statement, premise = '总共20次，成功5次';
      const page = { content: before, relevantChunks: [{ text: before }] };
      for (const kind of ['source', 'calculation']) {
        expect(() => applyVerificationEdits(page, [{ kind, before, after, quote: premise }], 'self')).toThrow();
      }
      expect(() => applyVerificationEdits({ content: before }, [{ before, after, citations: [{ url, quote: premise }] }],
        evidence(before, before))).toThrow();
    });

  it('原话不能从正文移到原有链接的标题中', () => {
    const before = statement + '[报告](/report)', after = '[报告](/report "' + statement + '")';
    const quote = '总共20次，成功5次';
    expect(() => applyVerificationEdits({ content: before, relevantChunks: [{ text: statement }] },
      [{ kind: 'source', before, after, quote }], 'self')).toThrow();
  });

  const citation = '“试点成功率20%。”';
  it.each([
    '"Of the 20 trials, five passed.\nThe success rate was 20%."',
    '"Of the 20 trials, five passed.\r\nThe success rate was 20%."',
    "'We didn't record the 20 trials. The success rate was 20%.'",
    '‘We didn’t record the 20 trials. The success rate was 20%.’',
    '&quot;We counted 20 trials.\nThe success rate was **20%**.&quot;',
    '‘We didn&rsquo;t record the 20 trials.\nThe success rate was 20%.’',
    "'We didn't record the 20 trials.  \nThe success rate was 20%.'",
  ])('同一段落的换行和单词内撇号不会提前结束原话 %s', original => {
    const content = 'The report says: ' + original;
    const before = '20%', after = '25%';
    const notice = 'The actual success rate was 25%.';
    for (const stage of ['self', 'triage'] as const) {
      expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: notice }] },
        [{ kind: 'source', before, after, quote: notice }], stage)).toThrow(/verbatim/);
      expect(() => applyVerificationEdits({ content },
        [{ kind: 'calculation', before, after, quote: '20 trials' }], stage)).toThrow(/verbatim/);
    }
    expect(() => applyVerificationEdits({ content }, [{ before, after, citations: [{ url, quote: notice }] }],
      evidence(before, notice))).toThrow(/verbatim/);
    const explanation = original + ' (' + notice + ')';
    expect(applyVerificationEdits({ content }, [{ before: original, after: explanation, citations: [{ url, quote: notice }] }],
      evidence(original, notice)).content).toBe('The report says: ' + explanation);
  });

  it.each([
    "'The participants' success rate was 20%.'",
    '‘The participants’ success rate was 20%.’',
    '&lsquo;The participants&rsquo; success rate was **20%**.&rsquo;',
    "‘The reviewers’ and participants’ groups didn’t agree on 20%.’",
    '‘The students’ responses labelled ‘uncertain’ accounted for 20%.’',
    "'The students' responses labelled 'uncertain' accounted for 20%.'",
    '‘The students’ responses labelled ‘yes’ or ‘no’ accounted for 20%.’',
    "'The students' groups labelled 'class' or 'others' accounted for 20%.'",
    "'In the '90s, the success rate was 20%.'",
    '‘In the ’90s, the success rate was 20%.’',
    '"For the 5" panel, the success rate was 20%."',
    "'For the 5' panel, the success rate was 20%.'",
    '“Results for the “small” group were 20%.”',
    '「第一批「有效」样本的占比为20%。」',
  ])('引文内的所有格、缩写、尺寸或内层引号不截短 %s', original => {
    const before = '20%', after = '25%', claim = 'The actual success rate was 25%.';
    const content = 'The report says: ' + original;
    const page = { content, relevantChunks: [{ text: claim }] };
    const edits = (before: string, after: string) => [{ before, after, kind: 'source', quote: claim, citations: [{ url, quote: claim }] }];
    for (const stage of ['self', 'triage', 'web'] as const) {
      const run = (from: string, to: string) => applyVerificationEdits(page, edits(from, to),
        stage === 'web' ? evidence(from, claim) : stage);
      expect(() => run(before, after)).toThrow(/verbatim/);
      const corrected = original + ' (' + claim + ')';
      expect(run(original, corrected).content).toBe('The report says: ' + corrected);
    }
  });

  it.each([
    '原报告写道：**“已经全部通过”**', '**原报告写道：**“已经全部通过”',
    '**原报告写道：****“已经全部通过”**',
    '原报告写道：*[“已经全部通过”](/report)*', '原报告写道：**&ldquo;已经全部通过&rdquo;**',
    '原报告写道&#58; &ldquo;已经全部通过&rdquo;', '原报告写道：\n\n*「已经全部通过」*',
    '原报告写道：![“已经全部通过”](/api/assets/s/x.webp)',
  ])('按可见的冒号保护没有数字或句读的引语 %s', content => {
    const before = '已经全部通过', after = '仅部分通过', claim = '更正：仅部分通过。';
    const page = { content, relevantChunks: [{ text: claim }] };
    for (const stage of ['self', 'triage', evidence(before, claim)] as const) {
      expect(() => applyVerificationEdits(page,
        [{ kind: 'source', before, after, quote: claim, citations: [{ url, quote: claim }] }], stage)).toThrow(/verbatim/);
    }
    const result = applyVerificationEdits(page,
      [{ kind: 'source', before: content, after: content + claim, quote: claim }], 'triage');
    expect(result.content).toBe(content + claim);
  });

  it.each([
    "Students' results are 20%. Graduates' results differ.",
    "The report defines 'participants' as 20% of 'respondents'.",
    'The report defines ‘participants’ as 20% of ‘respondents’.',
    "In 'results' and 'measurements', 20% applies to 'users'.",
    'In ‘results’ and ‘measurements’, 20% applies to ‘users’.',
    '“第一批”样本占比20%，“第二批”不计。', '测试 5" 和占比20% 的 6" 面板。',
    "测试 5' 和占比20% 的 6' 面板。",
  ])('不把同段内两处引用或两个单位之间的文字算进引语 %s', content => {
    const edit = { kind: 'source', before: '20%', after: '25%', quote };
    expect(applyVerificationEdits({ content, relevantChunks: [{ text: notice }] }, [edit], 'self').content)
      .toBe(content.replace('20%', '25%'));
  });

  it.each(['尺寸 5"\n\n样本占比20%。\n\n尺寸 6"', '- 尺寸 5"\n- 样本占比20%。\n- 尺寸 6"',
    '| 长 | 占比 | 宽 |\n| --- | --- | --- |\n| 5" | 20% | 6" |'])(
    '不同段落、列表项或表格单元格中的英寸符号不能围出伪引语 %s', content => {
      const edit = { kind: 'source', before: '20%', after: '25%', quote };
      expect(applyVerificationEdits({ content, relevantChunks: [{ text: notice }] }, [edit], 'self').content)
        .toBe(content.replace('20%', '25%'));
    });

  const corrected = '更正为25%。';
  const table = '| 组别 | 结果 |\n|---|---|\n| 甲 | ';
  const section = '> [!quiz] 自测\n> ';
  const split = '\n>\n> ---\n> ';
  it.each([
    [table, citation, corrected + ' | ' + citation, ' |'],
    ['| 组别 | 结果 |\n|---|---|\n| ', '甲', '甲 | ' + corrected, ' | ' + citation + ' |'],
    ['| 组别 | 结果 |\n|---|---|\n| ', '甲', '甲 | ' + corrected, ' | ![图](/api/assets/s/a.webp) |'],
    [table, citation + ' | 备注', corrected + ' | ' + citation, ' |'],
    ['', citation + ' ![图](/api/assets/s/a.webp)', corrected + ' ![图' + citation + '](/api/assets/s/a.webp)', ''],
    ['', citation + ' ![图][ref]', corrected + ' ![图' + citation + '][ref]', '\n\n[ref]: /api/assets/s/a.webp'],
    ['', citation + '\n\n[^x]: 说明', corrected + '\n\n[^x]: 说明' + citation, ''],
    [section, citation + split + '答案', corrected + split + '答案' + citation, ''],
    ['', citation + '\n\n' + section + '问题' + split + '答案', corrected + '\n\n' + section + '问题' + split + citation, ''],
  ])('不能把原话挪到其他单元格、图注、脚注或折叠答案，原片段 %s %s', (prefix, before, after, suffix) => {
    const content = prefix + before + suffix;
    expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: notice }] },
      [{ kind: 'source', before, after, quote }], 'self')).toThrow();
    expect(() => applyVerificationEdits({ content }, [{ before, after, citations: [{ url, quote }] }],
      evidence(before, notice))).toThrow();
  });

  it.each([
    [table, ' |'], ['![', '](/api/assets/s/a.webp)'], ['见注释[^x]。\n\n[^x]: ', ''],
    [section, split + '答案'], [section + '问题' + split, ''],
  ])('可以在同一个位置追加更正，前文 %s', (prefix, suffix) => {
    const content = prefix + citation + suffix, after = citation + '（' + corrected + '）';
    const edit = { before: citation, after, citations: [{ url, quote }] };
    const result = applyVerificationEdits({ content }, [edit], evidence(citation, notice));
    expect(result.content).toBe(prefix + after + suffix);
    expect(result.cited).toHaveLength(1);
  });

  it('允许保留已有的行内 HTML 和注释，修改旁边的转述', () => {
    const content = '<span>抽查</span>结果是20%。<!--内部标记-->';
    const edit = { kind: 'source', before: '20%', after: '25%', quote };
    expect(applyVerificationEdits({ content, relevantChunks: [{ text: notice }] }, [edit], 'self').content)
      .toBe(content.replace('20%', '25%'));
  });
});

describe('原话保护同时检查原始位置和修订后的数值边界', () => {
  const header = '| 次数 | 成功 | 占比 |\n| --- | --- | --- |\n';
  it('两张表只有单个公式数值相同时仍可纠正另一次实验的推导', () => {
    const content = header + '| 20 | 5 | $\\mathrm{20\\%}$ |';
    const snippet = header + '| 120 | 5 | $\\mathrm{20\\%}$ |';
    const before = '20\\%', after = '25\\%';
    expect(applyVerificationEdits({ content, relevantChunks: [{ text: snippet }] },
      [{ kind: 'calculation', before, after, quote: '20 | 5' }], 'self').content).toBe(content.replace(before, after));
    expect(applyVerificationEdits({ content }, [{ before, after, citations: [{ url, quote: before }] }],
      evidence(before, snippet)).content).toBe(content.replace(before, after));
  });

  it('摘录只包含一条明确的表格数据行时仍按可见单元格保护，不能跨行拼接', () => {
    const content = header + '|20|5|**20%**|';
    const edit = { kind: 'calculation', before: '20%', after: '25%', quote: '20|5' };
    const verify = (text: string) => applyVerificationEdits({ content, relevantChunks: [{ text }] }, [edit], 'self');
    expect(() => verify('只保留本页分块。\n| 20 | 5 | 20% |')).toThrow(/verbatim/);
    expect(verify('| 20 | 5 |\n| 20% |').content).toBe(content.replace('20%', '25%'));
  });

  it.each([
    ['| 20 | 5 | **20%** |', '20%'], ['|20|5|20%|', '20%'],
    ['| 20 | 5 | 20&#37; |', '20&#37;'], ['| 20 | 5 | $20\\%$ |', '20\\%'],
    ['| 20 | 5 | \\(20\\%\\) |', '20\\%'], ['| 20 | 5 | $\\mathrm{20\\%}$ |', '20\\%'],
  ])('数字表格只改排版仍保护可见整行 %s', (row, before) => {
    const snippet = header + '| 20 | 5 | 20% |';
    const content = header + row;
    const after = before.replace('20', '25');
    const quote = row.slice(1, row.lastIndexOf('5') + 1).trim();
    const edit = { kind: 'calculation', before, after, quote };
    expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: snippet }] },
      [edit], 'self')).toThrow(/verbatim/);
    expect(() => applyVerificationEdits({ content }, [{ before, after, citations: [{ url, quote: '20%' }] }],
      evidence(before, snippet))).toThrow(/verbatim/);
    for (const other of ['| 5 | 20 | 20% |', '| 120 | 5 | 20% |']) {
      const result = applyVerificationEdits({ content, relevantChunks: [{ text: header + other }] }, [edit], 'self');
      expect(result.content).toBe(content.replace(before, after));
    }
  });

  it('材料使用排版、正文为纯数字表格时，同一行也受到保护', () => {
    const content = header + '| 20 | 5 | 20% |';
    const source = header + '|20|**5**|$20\\%$|';
    expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: source }] },
      [{ kind: 'calculation', before: '20%', after: '25%', quote: '20 | 5' }], 'triage')).toThrow(/verbatim/);
  });

  it.each(['\\(\\%\\)', '\\[\\%\\]', '${\\%}$', '$\\mathrm{\\%}$', '$\\textcolor{red}{\\%}$'])(
    '原话后插入的 %s 经公式归一会改变单位，必须拒绝', suffix => {
      const quote = '收益率为0.25', before = '，不含费用。', after = suffix + before;
      const content = '据报告，' + quote + before;
      expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: quote }] },
        [{ kind: 'source', before, after, quote }], 'self')).toThrow(/verbatim/);
      expect(() => applyVerificationEdits({ content }, [{ before, after, citations: [{ url, quote }] }],
        evidence(before, quote))).toThrow(/verbatim/);
    });

  it.each([
    ['收益率为0.25', '收益率为0.25', '，不计费用。', '%，不计费用。'],
    ['收益率为0.25', '收益率为**0.25**', '，不计费用。', '‰，不计费用。'],
    ['收益率为0.25', '收益率为$0.25$', '，不计费用。', '5，不计费用。'],
    ['收益率为0.25', '收益率为$0.25$', '，不计费用。', '$\\%$，不计费用。'],
    ['收益率为0.25', '收益率为$0.25$', '，不计费用。', '$5$，不计费用。'],
    ['收益率为0.25', '收益率为[0.25](https://example.org)', '，不计费用。', '&#37;，不计费用。'],
    ['收益率为0.25', '收益率为0.25 ', '，不计费用。', '%，不计费用。'],
    ['20×5=10', '20×5=10', '据报告，', '据报告，1'],
    ['20×5=10', '**20**×5=10', '据报告，', '据报告，−'],
  ])('修订原话相邻内容也不能改动数字 %s，正文 %s', (quote, raw, before, after) => {
    const content = '据报告，' + raw + '，不计费用。';
    for (const kind of ['source', 'calculation']) {
      expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: quote }] },
        [{ kind, before, after, quote: kind === 'calculation' ? raw.trim() : quote }], 'self'), kind).toThrow(/verbatim/);
    }
    expect(() => applyVerificationEdits({ content }, [{ before, after, citations: [{ url, quote }] }],
      evidence(before, quote))).toThrow(/verbatim/);
  });

  it('多处修订按最终坐标检查，不能借用后面的同一句冒充原话', () => {
    const quote = '收益率为0.25';
    const content = '前言。据报告，' + quote + '，不计费用。另一组' + quote + '。';
    const page = { content, relevantChunks: [{ text: quote }] };
    const edits = [
      { kind: 'source', before: '，不计费用。', after: '（尚未扣除费用）。', quote },
      { kind: 'source', before: '前言。', after: '这是本次报告的摘要。', quote },
    ];
    expect(applyVerificationEdits(page, edits, 'triage').content)
      .toBe('这是本次报告的摘要。据报告，' + quote + '（尚未扣除费用）。另一组' + quote + '。');
    expect(() => applyVerificationEdits(page, [{ ...edits[0], after: '%，不计费用。' }, edits[1]], 'triage'))
      .toThrow(/verbatim/);
  });

  it.each(['%', '％', '‰', '‱', ' %', '\\%', '&#37;', '$\\%$'])(
    '不能在照录的小数后加单位 %s 改变数值', suffix => {
      const quote = '收益率为0.25。';
      const content = '据报告，' + quote;
      const before = '0.25', after = before + suffix;
      for (const kind of ['source', 'calculation', 'conflict']) {
        expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: quote }] },
          [{ kind, before, after, quote }], 'self'), kind).toThrow(/verbatim|source statement/);
      }
      expect(() => applyVerificationEdits({ content },
        [{ before, after, citations: [{ url, quote }] }], evidence(before, quote))).toThrow(/verbatim/);
    });

  it.each(['0', '0，原稿为20×5=10', '%', '‰', '.5'])('没有分块也不能借追加说明给原数字拼接 %s', suffix => {
    const before = '20×5=10';
    expect(() => applyVerificationEdits({ content: before },
      [{ kind: 'conflict', before, after: before + suffix, quote: before }], 'self')).toThrow(/source statement/);
  });

  it('保留完整数字，允许在后面加注或按材料修正转述中漏掉的单位', () => {
    const before = '20×5=10', after = before + '（复算为100。）';
    expect(applyVerificationEdits({ content: before },
      [{ kind: 'conflict', before, after, quote: before }], 'self').content).toBe(after);
    const quote = '收益率为0.25%。';
    expect(applyVerificationEdits({ content: '据报告，收益率为0.25。', relevantChunks: [{ text: quote }] },
      [{ kind: 'source', before: '0.25', after: '0.25%', quote }], 'self').content).toBe('据报告，' + quote);
  });

  it('没有分块也不能覆盖字符实体标出的引文，但可以订正同段独立复算', () => {
    const content = '资料称 &ldquo;5/20=20%&rdquo;。另算得21%。';
    const edit = { kind: 'calculation', before: '20%', after: '25%', quote: '5/20' };
    expect(() => applyVerificationEdits({ content }, [edit], 'self')).toThrow(/verbatim/);
    expect(applyVerificationEdits({ content }, [{ ...edit, before: '21%' }], 'self').content)
      .toBe(content.replace('21%', '25%'));
  });

  const statement = '总共20次，成功5次，成功率20%。';
  it.each(['&#37;', '&#x25;', '&percnt;'])('同段有其他百分号时字符实体 %s 仍属于本句', entity => {
    const before = '20' + entity, after = '25' + entity;
    const raw = '上期10%，本期' + statement.replace('20%', before);
    for (const content of [raw, '![' + raw + '](/api/assets/s/x.webp)', raw + '下期30%。', '![**上期**10%，' + raw + '][x]\n\n[x]: /api/assets/s/x.webp']) {
      expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: statement }] },
        [{ kind: 'calculation', before, after, quote: '总共20次，成功5次' }], 'self')).toThrow(/verbatim/);
      expect(() => applyVerificationEdits({ content },
        [{ before, after, citations: [{ url, quote: statement }] }], evidence(before, statement))).toThrow(/verbatim/);
    }
  });

  it.each([
    ['20×5=10', '10', '100'],
    ['20人中有5人，成功率20%。', '20人', '120人'],
    ['20人中有5人，成功率20%。', '20人', '−20人'],
  ])('保留字符串却改变原数字的修订应拒绝 %s', (content, before, after) => {
    expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: content }] },
      [{ kind: 'calculation', before, after, quote: content }], 'self')).toThrow(/verbatim/);
    expect(() => applyVerificationEdits({ content },
      [{ before, after, citations: [{ url, quote: content }] }], evidence(before, content))).toThrow(/verbatim/);
  });
});

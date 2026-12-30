import { describe, expect, it } from 'vitest';
import { chunkText, countTokens } from '@/server/sources/source-chunker';
import { normalizeMathDelimiters } from '@/lib/math-delimiters';
import { applyIndependentVerificationEdits, applyVerificationEdits } from '../verification-edits';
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

describe('结构化核查的独立修订', () => {
  const source = '复测结论是 25%。';
  const edit = (before: string, after: string) => ({ before, after, kind: 'source', quote: source });
  const first = edit('首轮为 20%。', '首轮为 25%。');
  const bad = edit('示例 `old`', '示例 `new`');
  const page = (content: string) => ({ content, relevantChunks: [{ text: source }] });
  const base = [first.before, bad.before].join('\n\n');

  it.each(['self', 'triage'] as const)('保留 %s 中的独立修订，原本的严格入口仍拒绝整组', stage => {
    const input = page(base);
    expect(() => applyVerificationEdits(input, [first, bad], stage)).toThrow(/code/);
    for (const edits of [[bad, first], [first, bad]]) {
      const result = applyIndependentVerificationEdits(input, edits, stage);
      expect(result).toMatchObject({
        content: first.after + '\n\n' + bad.before, rejected: 1,
        ranges: [{ start: 0, end: first.before.length }], cited: [],
      });
      expect(input.content).toBe(base);
    }
  });

  it.each([
    '第二次。示例 `old`',
    '第二次。\n示例 `old`',
    '> [!quiz] 自测\n> 第二次。\n>\n> ---\n>\n> 示例 `old`',
    '- 第二次。\n- 示例 `old`',
    '| 事件 | 值 |\n| --- | --- |\n| 第二次。 | 示例 `old` |',
    '| 事件 |\n| --- |\n| 第二次。 |\n| 示例 `old` |',
    '> [!diagram] 流程\n> 第二次。\n>\n> - 示例 `old`',
  ])('同一段落、题目、列表、表格或嵌套容器一起保留原稿 %s', other => {
    for (const newline of ['\n', '\r', '\r\n']) {
      const content = [first.before, '', other.replaceAll('\n', newline)].join(newline);
      const edits = [bad, first, edit('第二次。', '第三次。')];
      const result = applyIndependentVerificationEdits(page(content), edits, 'self');
      expect(result.rejected).toBe(2);
      expect(result.content).toBe(content.replace(first.before, first.after));
    }
  });

  it.each(['self', 'triage'] as const)('局部恢复 %s 时正文与题内数值引语共同保留，避免边界只改一处', stage => {
    const statement = '与完整模型相差不到 3 分';
    const text = '正文声称该模型' + statement + '。';
    const body = edit(text, text.replace('不到', '不超过'));
    const pitfall = '> 原因符合“' + statement + '”的描述。';
    const question = '> 这能支持“' + statement + '”吗？';
    const content = [
      first.before, text, '> [!pitfall] 提示\n' + pitfall,
      '> [!quiz] 自测\n' + question + '\n>\n> ---\n>\n> 不能。', '另一组相差不到 3 分。',
    ].join('\n\n');
    const other = edit('另一组相差不到 3 分。', '另一组相差不超过 3 分。');
    const edits = [
      body, edit(pitfall, pitfall.replace('不到', '不超过')), first,
      edit(question, question.replace('不到', '不超过')), other,
    ];
    for (const group of [edits, [...edits].reverse()]) {
      expect(applyIndependentVerificationEdits(page(content), group, stage)).toMatchObject({
        content: content.replace(first.before, first.after).replace(other.before, other.after),
        rejected: 3, accepted: 2,
      });
    }
  });

  it.each([
    ['“成绩需达到 **30** 分”', '成绩需达到30分'],
    ['“成绩需达到 30 分。”', '成绩需达到30分'],
    ['“成绩需达到 30 分！”', '成绩需达到30分'],
    ['“说明中写着「成绩需达到30分」。”', '成绩需达到30分'],
    ['&ldquo;成绩需达到30 分&rdquo;', '成绩需达到 30 分'],
    ['「成绩需达到30 分」', '成绩需达到 **30** 分'],
    ['“成绩需达到 30 分”', '成绩需达\n到30分'],
    ['“成绩需达到 30 分”', '成绩需达到30分'],
    ['"score must exceed 30 points"', 'score must exceed 30 points'],
  ])('同一引语 %s 在不同排版中只选中部分断言也要合组', (quoted, repeated) => {
    const example = '> 提醒：' + quoted;
    const claim = '规则为 ' + repeated + '。';
    const before = claim.slice(0, claim.indexOf('30'));
    const input = page([first.before, claim, '> [!pitfall] 注意\n' + example].join('\n\n'));
    const bad = edit(example, example.replace('30', '31'));
    const changed = edit(before, before.replace(/达到|达\n到|exceed/, '高于'));
    expect(applyIndependentVerificationEdits(input, [first, bad, changed], 'self')).toMatchObject({
      content: input.content.replace(first.before, first.after), rejected: 2, accepted: 1,
    });
  });

  it('相同的孤立读数或单位、引语外的独立改动不会相互拖累', () => {
    const bad = edit('> 限值为“3 分”，另有“基准相差不到 3 分”。', '> 限值为“4 分”，另有“基准相差不超过 3 分”。');
    const change = edit('甲组增加 3 分。', '甲组增加 4 分。');
    const right = edit('复测同样写作基准相差不到 3 分。', '记录仍写作基准相差不到 3 分。');
    const input = page(['> [!pitfall] 提示\n' + bad.before, change.before, right.before].join('\n\n'));
    expect(applyIndependentVerificationEdits(input, [bad, change, right], 'self')).toMatchObject({
      content: input.content.replace(change.before, change.after).replace(right.before, right.after),
      accepted: 2, rejected: 1,
    });
  });

  it.each([
    ['差距在 3 分以内', '实测符合差距在 3 分以内的描述。', '以内', '以外'],
    ['平均分提高不到 3 分', '报告中平均分提高不到 3 分这一结果值得关注。', '不到', '不超过'],
    ['人数不超过 30 人', '以前要求人数不超过 30 人的组别先登记。', '不超过', '不到'],
    ['2024 年起限额为 30 人', '规定 2024 年起限额为 30 人。', '30', '35'],
    ['3 本也算达标', '按原规则，3 本也算达标。', '也算', '不算'],
    ['3 分以内', '成绩在 3 分以内。', '以内', '以外'],
    ['2024 年达标人数不超过 30 人', '例如，2024 年达标人数不超过 30 人。', '不超过', '不到'],
    ['3 books also count', 'In this case, 3 books also count.', 'also count', 'do not count'],
  ])('句中的复述和以读数开头的数值条件也能关联：“%s”', (claim, prose, old, revised) => {
    const question = '题目说“' + claim + '”。';
    const input = page([prose, question, first.before].join('\n\n'));
    const edits = [edit(question, question.replace(old, revised)), edit(prose, prose.replace(old, revised)), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
    });
  });

  it.each([
    ['3 本也算达标', '3', '4'],
    ['3 本及以上', '3', '4'],
    ['3 分以内', '3', '4'],
    ['3% 是上限', '3', '4'],
    ['3 is the upper bound', '3', '4'],
    ['2024 年起限额为 30 人', '2024', '2025'],
    ['100 人中有 5 人达标', '100', '200'],
    ['3 books also count', '3', '4'],
    ['3 kg is the limit', '3', '4'],
    ['3+4=6', '6', '7'],
    ['20% ≤ 30%', '20', '25'],
  ])('只改数值时仍保护题内与正文里相同的条件或等式 “%s”', (claim, old, next) => {
    const text = '更改前，' + claim + '。';
    const quoted = '题干写着“' + claim + '”。';
    const revised = claim.replace(old, next);
    const input = page([text, quoted, first.before].join('\n\n'));
    input.relevantChunks.push({ text: '勘误为' + revised + '。' });
    const pair = [text, quoted].map(before => ({
      ...edit(before, before.replace(old, next)), quote: revised,
    }));
    for (const edits of [[...pair, first], [first, pair[1], pair[0]]]) {
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
      });
    }
  });

  it.each([
    ['达标线为 3 分', '达标线为 3 分钟，在计时器上查看。'],
    ['达标线为 3 分', '达标线为 3 分 钟，在计时器上查看。'],
    ['不超过 3', '不超过 3 本书。'],
    ['不超过 3', '不超过 3 时 30 分。'],
    ['不超过 3', '不超过 3 小时。'],
    ['不超过 3', '不超过 3 课时。'],
    ['不超过 3', '不超过 3 工作日。'],
    ['不超过 3', '不超过 3 万元。'],
    ['不超过 3', '不超过 3 美元。'],
    ['不超过 3', '不超过 3 加勒比盾。'],
    ['不超过 3', '不超过 3 津巴布韦金元。'],
    ['不超过 3', '不超过 3 千瓦。'],
    ['不超过 3', '不超过 3 公顷。'],
    ['不超过 3', '不超过 3 摄氏度。'],
    ['不超过 3', '不超过 3 字节。'],
    ['3+4=6', '原读数 3+4=6 公里。'],
    ['3+4=6', '原读数 3+4=6 平方米。'],
    ['3+4=6', '原读数 3+4=6 位。'],
    ['3+4=6', '原读数 3+4=6 条。'],
    ['3 人缺考', '约 3 人缺考。'],
    ['3 人缺考', '大约 3 人缺考。'],
    ['3 人缺考', '总共约 3 人缺考。'],
    ['含 3 本', '这套选集包含 3 本。'],
    ['3 个百分点', '另一组下降了 3 个百分点。'],
    ['3 个工作日', '另一组耗时 3 个工作日。'],
    ['3 公里每小时', '另一组时速为 3 公里每小时。'],
    ['3 至 5 天', '另一组需要 3 至 5 天。'],
    ['3 kg', '另一组为 3 kg。'],
    ['3 counts', 'Another reading was 3 counts.'],
    ['3 cell counts', 'Another group provided 3 cell counts.'],
    ['3 m²', '另一组面积为 3 m²。'],
    ['3 percentage points', 'Another change was 3 percentage points.'],
  ])('不把截短的单位或单独的带单位读数“%s”认成同一句', (claim, prose) => {
    const question = '题目说“' + claim + '”。';
    const input = page([prose, question, first.before].join('\n\n'));
    const edits = [edit(question, question.replace('3', '4')), edit(prose, prose.replace('3', '4')), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(prose, edits[1].after).replace(first.before, first.after), accepted: 2, rejected: 1,
    });
  });

  it.each([
    ['3 小于 2', '原式写作 3 小于 2。', '3', '1'],
    ['$a \\leq 3$', '原式为 $a \\leq 3$。', '3', '4'],
    ['$\\geq 3$', '原式为 $\\geq 3$。', '3', '4'],
    ['$3 \\gt 2$', '原式为 $3 \\gt 2$。', '3', '4'],
    ['$x \\ne 3$', '原式为 $x \\ne 3$。', '3', '4'],
    ['3+4=6', '按 3+4=6 计算。', '6', '7'],
    ['3+4=6', '若 3+4=6 不成立，检查输入。', '6', '7'],
    ['3+4=6', '按 3+4=6 分析结论。', '6', '7'],
    ['3+4=6', '等式 3+4=6 本身有误。', '6', '7'],
    ['3+4=6', '由 3+4=6 这一等式推出结论。', '6', '7'],
    ['3+4=6', '用 3+4=6 验证结果。', '6', '7'],
    ['3≤2', '若 3≤2 不成立，需更正。', '2', '4'],
    ['3＜2', '若 3＜2 不成立，需更正。', '2', '4'],
    ['$3 \\leq 2$', '若 $3 \\leq 2$ 不成立，需更正。', '2', '4'],
    ['指标低于 30 元/人', '规定指标低于 30 元/人 才可通过。', '30', '35'],
    ['人数低于 30 人', '人数低于 30 人 才会延期。', '30', '35'],
    ['人数低于 30 人', '人数低于 30 人才会延期。', '30', '35'],
    ['考试人数低于 30 人', '只有考试人数低于 30 人 才被视为达标。', '30', '35'],
    ['考试人数低于 30 人', '只有考试人数低于 30 人才达标。', '30', '35'],
    ['与完整模型相差不到 3 分', '实验以与完整模型相差不到 3 分为条件。', '3', '4'],
    ['考试人数低于 30 人', '以考试人数低于 30 人为条件。', '30', '35'],
    ...['不超过 30 人', '不高于 30 分', '不低于 30%', '不超过 30 km/h', '不应超过 30 人',
    ].map(claim => [claim, '报名要求是' + claim + '。', '30', '40']),
    ...['合约', '根据公约', '按条约', '按租约', '预约'].map(prefix =>
      ['要求不超过 30 人', prefix + '要求不超过 30 人。', '30', '40']),
    ...['3 位同学获选班级代表', '3 名学生担任志愿者', '3 名参赛选手获选学生代表',
      '3 名工作人员被选为代表', '3 名学生（第 1 组，均获选代表）',
    ].map(claim => [claim, '校方确认，' + claim + '。', '3', '4']),
    ['达标线低于 30 分', '达标线低于 30 分会怎样？', '30', '35'],
    ...[['原文说', '得分', '30 分'], ['前文说', '得票数', '30 票'], ['报告写', '成功率', '30%'],
      ['观察到', '时长', '30 秒'], ['原文记', '得分', '30 分']].flatMap(([lead, name, value]) =>
      ['为 ', '低于 ', '='].map(op => [name + op + value, lead + name + op + value + '。', '30', '35'])),
    ...['实验组', '甲组', '对照组', '第 2 组', 'B 组', '甲组的'].flatMap(lead =>
      ['成功率达到 30%', '成本为 30 元', '成本占总价的 30%', '成功率=30%', '成品率仅 30%',
        '成功率在 30% 至 40% 之间', '成本保持在 30 元',
      ].map(claim => [claim, lead + claim + '。', '30', '35'])),
    ...['平均分=30 分', '准确率=30%', '温度≥30℃', '用时=30秒', '质量=30 kg', 'x=30', '$x=30$'].flatMap(claim =>
      [' [1]', '[1]', '[1-2]', '[1,2]', '［1］', '[1] [2]', '[1] 中的原话'].map(note =>
        [claim, '实验结果表明，' + claim + note + '。', '30', '35'])),
    ['x=30', '表（1-2）x=30。', '30', '35'],
    ...['验证集准确率=30%', '平均分=30 分', 'x=30', '$x=30$'].flatMap(claim =>
      ['BERT-base [1]', 'SST-2，p. 52', 'BERT-base，SST-2 [1, p. 52]', 'BERT-base[1]', '[1], BERT-base',
        'BERT-base [1]、GPT-4 [2]', 'BERT-base [1 - 2]', 'BERT-base [1][2]', 'GPT-4, Sec. 2',
      ].map(note => [claim, '原报告，' + claim + '（' + note + '）。', '30', '35'])),
    ...['BERT-base，BERT', 'GPT-4、LSTM', 'T5-small；BERT1'].map(list =>
      ['准确率=30%', '实测，准确率=30%（' + list + '）。', '30', '35']),
    ...['验证集准确率=30%', '平均分=30 分', 'x=30', '$x=30$'].flatMap(claim =>
      ['，', ', ', '、', '；', '; '].flatMap(sep =>
        ['BERT-base' + sep + 'SST-2', ['T5-small', 'ViT-B', 'SQuAD-v2'].join(sep)].map(names =>
          [claim, '实测，' + claim + '（' + names + '）。', '30', '35']))),
    ...['验证集准确率=30%', '平均分=30 分', 'x=30', '$x=30$'].flatMap(claim =>
      ['（BERT-base）', '（SST-2）', ' (GPT-4)', '（ResNet-50）', ' (MNLI-mm)', ' (SQuAD-v2)',
        '（RoBERTa-large）', ' (Llama-3.1)', ' (T5-small)', '（BERT-base-uncased）', ' (ViT-B)',
      ].map(label => [claim, '实测，' + claim + label + '。', '30', '35'])),
    ...['准确率=30%', '平均分=30 分', 'x=30', '$x=30$'].flatMap(claim =>
      ['([1], [2])', '([1], § 2)', '([1], Sec. 2)', '（［1］，［2］）', '([1]; [2])', '([1, 2])',
        '([1, § 2])', '([1], §§ 2–3)', '([1], Sec. 2.1)', '([1], Sec. 2; [3], p. 4)', '([1]–[3])',
      ].map(note => [claim, '原文规定，' + claim + ' ' + note + '。', '30', '35'])),
    ...[' ([1], p. 52)', ' ([1, p. 52])', '（[1]，p. 52）'].flatMap(note =>
      ['x=30', '$x=30$'].map(claim => [claim, '文献' + note + ' ' + claim + '。', '30', '35'])),
    ...['准确率=30%', '得分=30 分', 'x=30', '$x=30$'].flatMap(claim =>
      [' ([1], p. 52)', ' ([1, p. 52])', '（[1]，p. 52）', ' ([1], pp. 52–53)', ' ([1,2], p. 52)',
        ' ([1], [2], p. 52)', ' ([1, p. 52]; [2, p. 4])', '（［1］，p.52）', '（[1]，第 52 页）',
      ].map(note => [claim, '原文记载，' + claim + note + '。', '30', '35'])),
    ...['/', '／', '∕', '⁄'].flatMap(slash =>
      ['x=30', '准确率=30%', '温度低于 30 ℃'].map(claim =>
        [claim, '本月' + claim + ' ' + slash + ' 上月' + claim.replace('30', '40') + '。', '30', '35'])),
    ...['准确率=30%', '准确率≥30%', '准确率为 30%', '$x=30$', 'x=30'].flatMap(claim =>
      ['（1 号表另附说明）', '（2024 年第 1 轮）', '（2024 年实测）', '（A 组实测）', '（见文献 1）',
        ' [1, p. 52]', ' [1]', ' [1, 2]', ' [1-3]', ' (2024 data)', ' (A group)', ' (1st run)',
        ' [1, pp. 33-40]', ' (Table 1-2)', ' (A/B test)', ' (A-1 group)', ' (2024-12-28)',
      ].map(note => [claim, '校方确认，' + claim + note + '。', '30', '35'])),
    ...['[1]', '（1）', ' (1.2)', ' (1a)', ' (A.1)', ' [1,2]', ' [1–3]', ' [1] and [2]'].map(note =>
      ['$x=30$', '据文献，$x=30$' + note + '。', '30', '35']),
    ...['For model A', 'For group 2', 'In case 2', 'According to Table 2', 'For variant C'].flatMap(lead =>
      ['x=30', '$x=30$'].map(claim => [claim, lead + ' ' + claim + '.', '30', '35'])),
    ...['x=30', '$x=30$'].flatMap(claim => [
      ['Substitute', 'into the equation.'], ['We have', 'at the optimum.'], ['Set', 'before evaluating the sum.'],
      ['Take', 'from the first row.'], ['Check', 'with the table.'], ['Set', 'after step 2.'],
      ['Keep', 'during training.'], ['Verify', 'by substitution.'], ['Suppose', 'on this interval.'],
      ['Substitute', 'in the equation.'], ['Does', 'satisfy this identity?'], ['Using', 'yields the expected value.'],
      ['Now', 'holds.'], ['Try', 'again.'], ['Choose', 'instead.'], ['When', 'we obtain 3.'],
    ].map(([lead, tail]) => [claim, lead + ' ' + claim + ' ' + tail, '30', '35'])),
    ...['图（1-2）', '见表 [1-2]', '（a）', '（见图 2）', '编号 [1]', '（注：A+B）', '（根据文献[1]）',
      'Table (1-2) ', 'Fig. (2-3) '].map(label =>
      ['x=30', label + 'x=30。', '30', '35']),
    ...['考虑到', '观察到', '注意到', '查到', '提到', '得知'].map(prefix =>
      ['达标线低于 30 分', prefix + '达标线低于 30 分，所以录取了更多人。', '30', '35']),
    ['3 人缺考', '据统计，3 人缺考。', '3', '4'],
    ['30 人中 3 人缺考', '据统计，30 人中 3 人缺考。', '3 人', '4 人'],
    ['3 位学生缺考', '据统计，3 位学生缺考。', '3 位', '4 位'],
    ...['甲班 3 人缺考', '本班 3 名学生缺考', '甲班 3 人获奖', '甲班 3 人参加了考试',
      '3 人（组别1、2）缺考', '3 名学生（组别1、2）缺考', '3 位考生（组别1、2）迟到',
      '3 人（全部缺考，第1组）', '3 名学生（均缺考，第一组）', '3 位考生（获奖，A组）',
      '3 名学生（均获奖，高一（2）班）', '3 人（迟到，第1、2组）',
    ].map(claim => [claim, '据统计，' + claim + '。', '3', '4']),
    ...['甲班 3 人（第 1 轮）缺考', '3 名学生（2024 年）缺考', '3 名学生（组别 1 或 2）缺席',
      '3 位学生（第 1 轮，第 2 组）迟到', '3 人（成绩超过 30 分，第 1 组）',
      '3 人（第 1 轮，得分 < 30）', '3 名学生（均获奖，第 2 轮）',
    ].map(claim => [claim, '据统计，' + claim + '。', '3', '4']),
    ...['3 位同学（是学生代表）', '3 名学生（成为志愿者）', '3 位同学（其中 2 人获选学生代表）',
      '3 位同学（获选班级代表）', '3 名学生（为学生代表）',
    ].map(claim => [claim, '据统计，' + claim + '。', '3', '4']),
    ...['3 名学生（都是第 1 组的代表）', '3 位同学（已是班级的志愿者）', '3 位同学已是 A 组的代表',
    ].map(claim => [claim, '据统计，' + claim + '。', '3', '4']),
    ...['3 名学生（已获选全体考生的代表）', '3 名学生（均已获选班级的代表）',
      '3 名参会者（被同学选为全班代表）', '3 名参会者（被同学选为全班的代表）',
      '3 名参会者（已成为全体学生的老师）', '3 名参会者（已担任同学们的指导教师）',
      '3 名老师（已成为全体参赛学生的指导教师）', '3 名学生（已成为第 1 组学生的老师）',
      '3 名参会者（已成为全体参赛同学的老师）', '3 名老师（已成为甲班新生的代表）',
      '3 名老师（已成为全体参赛学生的教练员）', '3 名老师（已担任本校师生的联络员）',
      '3 名老师（已成为参赛学生的指导教师）', '3 名老师（已担任参赛学生的联络员）',
      '3 名学生（为同学们的代表）', '3 位教师（第 1 组，已被选为同学们的代表）',
      '3 位同学（获选全体学员的代表）', '3 位同学（第 1 轮，已获选所有参赛者的代表）',
    ].map(claim => [claim, '据统计，' + claim + '。', '3', '4']),
    ...['3 名学生（已被选为全体考生的代表）', '3 位同学（已被选为全体成员的代表）',
      '3 名学生（已被选为全体学员的代表）', '3 名学生（当选所有参赛者的代表）',
      '3 名学生（担任全体工程师的代表）', '3 名学生（已被选为考生的代表）',
    ].map(claim => [claim, '据统计，' + claim + '。', '3', '4']),
    ...['3 名学生（已被选为全体学生的代表）', '3 位同学（是参赛选手的代表）',
      '3 名学生（第 1 组，担任其他同学的代表）', '3 名获奖者被选为全体学生的代表',
      '3 万人报名', '3 万名学生缺考', '3 万位同学迟到', '3.5 万人报名', '3,000 万名获奖学生缺考',
      '3 百万人（第 1 轮）缺席', '3 万人及 2 万名考生迟到', '甲班 3 千位同学迟到',
    ].map(claim => [claim, '据统计，' + claim + '。', '3', '4']),
    ...['3 名学生是第 1 组的代表', '3 名学生是班级的代表', '3 位同学被选为第 1 组的代表',
      '3 名学生（是第 1 组的代表）', '3 名学生（已被选为班级的代表）',
      '3 位考生（第 1 组，担任班级的代表）', '3 位获奖选手均为班级的志愿者',
    ].map(claim => [claim, '据统计，' + claim + '。', '3', '4']),
    ...['3 名入选第 1 组的学生缺考', '3 位参加第 1 轮考试的同学获选代表',
      '3 名学生入选第 1 组', '3 名获奖者及 2 名入选第 1 组的学生迟到',
    ].map(claim => [claim, '据统计，' + claim + '。', '3', '4']),
    ...['3 位同学已获选班级代表', '3 名学生（第 1 组，均已获选代表）', '3 名学生（均入选第 1 组）',
      '3 位同学（已入选实验组）', '3 名参赛选手已经获选代表', '3 人（均已成为志愿者）',
    ].map(claim => [claim, '据统计，' + claim + '。', '3', '4']),
    ...['女生占全校 1,000 名学生的 30%', '原料成本占总成本（1,000 万元）的 30%',
      '原料成本占总成本（1000.5 万元）的 30%', '开支占预算（￥1,000.50 万元）的 30%',
      '开支占预算 1,000,000.25 元的 30%', '女生占全校 1000 名学生的 30.5%',
      '女生占全校 1，000 名学生的 30%', '产量占总量（1.5 kg）的 30%', '重量占总重 100．5 千克的 30%',
    ].map(claim => [claim, '根据报告，' + claim + '。', '30', '35']),
    ...['原料成本占总成本的 30%', '女生占总人数的 30%', '成本占总价的 30%', '其中女生占全校总人数的 30%',
      '女生约占总人数的 30%', '费用占总价30%', 'A组占总人数的 30％', '女生占全年级的 30.5%',
      '模型的准确率仅 30%', '模型的准确率仅为 30%', '通过率仅 30%', '原料成本占 30%', '成本占比为 30%',
      '女生占 A-1 组的 30%', '女生占甲、乙两班总人数的 30%', '女生占初一（2）班的 30%',
      '甲组约占总数（100 人）的 30%', '女生占 18–20 岁总人数的 30%', '达标率仅 30% 的班级仍有 5 人通过',
    ].map(claim => [claim, '据统计，' + claim + '。', '30', '40']),
    ...['30% 的学生缺考', '30％的考生报名', '3.5% 的参赛学生迟到', '样本共有 30 人',
      '样本共计 30 名学生', '甲比乙多 3 分', '甲班比乙班少 3 个百分点', '3 次实验全部失败',
      '3 轮测试均未成功', '3 名老师（已成为参赛代表的指导教师）', '3 名老师（已成为参赛学生的指导者）',
      '3 名参赛者（被选为指导教师的教授）缺考',
      '30% 的学生答错第一题', '3 名学生答错第一题', '3 位考生弃权', '3 名学生受伤',
      '3 名高中生提前离场', '3 名参赛选手中途退出', '3.5％的受试者拒绝签字',
      '3 名学生（答错第一题）', '30% 的学生（答错第一题）', '3 名学生在 1 小时内答错第一题',
      '3 位考生（第 1 组，弃权）', '3 名选手在 2024 年受伤', '3 名学生第 2 轮选择第二项',
      '3 人在 1 小时内答错第一题', '3 人第 2 轮退赛', '3 人于 2024 年迟到',
      '3 个人在 1 小时内缺考', '3 万人在 2024 年报名',
      '3 个学生缺考', '3 个考生在 1 小时内答错第一题', '3 个学生在 2024 年受伤',
      '3 个程序员提前离场', '3.5 万个志愿者第 2 轮退赛', '3 个高中生（中途退出）',
      '3 个游客在 2024 年受伤', '3 个孩子答错第一题', '3 个乘客（第 1 组，早退）',
      '3 名考生得满分', '3 位考生得满分', '3 个考生得满分', '30% 的考生得满分', '3 人得满分',
      '3 名考生得了 90 分', '3 个考生（得满分）', '3 名学生考试及格', '3 个孩子没得满分',
      '模型共 3 亿参数', '本轮实验耗时 3 秒', '试验历时 3 天', '训练用时约 3 秒', '模型占用 3 GB 内存',
      '模型含有 3 亿参数', '模型仅需 3 亿参数', '模型只有 3 亿参数', '准确率只有 30%', '模型拥有 3 亿参数',
      '模型具有 3 亿参数', '该模型只含约 3 亿参数', '模型只需 3 GB 内存', '该试验共纳入 3 名学生',
      'The model has 3 million parameters', 'The experiment takes 3 hours', 'The model uses only 3 GB of memory',
      'The network consists of 3 layers', 'The study included 3 participants', 'The two models have 3 layers',
      'The authors report 3 results', 'The last 3 teams had 3 points', 'The network has a total of 3 billion parameters',
    ].map(claim => [claim, '据统计，' + claim + '。', '3', '4']),
    ['3 人（第1组）缺考', '据统计，3 人（第1组）缺考。', '3 人', '4 人'],
    ['3 人（甲组）缺考', '据统计，3 人（甲组）缺考。', '3 人', '4 人'],
    ['3 人（甲组，全部缺考）', '据统计，3 人（甲组，全部缺考）。', '3 人', '4 人'],
    ['3 名学生（第1组，全部缺考）', '据统计，3 名学生（第1组，全部缺考）。', '3 名', '4 名'],
    ['3 名学生（组别1）缺考', '据统计，3 名学生（组别1）缺考。', '3 名', '4 名'],
    ['3 名学生（第1组）缺考', '据统计，3 名学生（第1组）缺考。', '3 名', '4 名'],
    ['3 名学生（A1 组）缺考', '据统计，3 名学生（A1 组）缺考。', '3 名', '4 名'],
    ['3 位考生（高一（2）班）迟到', '据统计，3 位考生（高一（2）班）迟到。', '3 位', '4 位'],
    ['3 名学生（均缺考）', '据统计，3 名学生（均缺考）。', '3 名', '4 名'],
    ['3 名学生（全部获奖）', '据统计，3 名学生（全部获奖）。', '3 名', '4 名'],
    ['3 名学生（均通过考试）', '据统计，3 名学生（均通过考试）。', '3 名', '4 名'],
    ['3 名参赛学生（第1组）缺考', '据统计，3 名参赛学生（第1组）缺考。', '3 名', '4 名'],
    ['3 名参赛学生（1 人缺考）', '据统计，3 名参赛学生（1 人缺考）。', '3 名', '4 名'],
    ['3 名报名学生参加了考试', '据统计，3 名报名学生参加了考试。', '3 名', '4 名'],
    ['3 位参赛同学参与考试', '据统计，3 位参赛同学参与考试。', '3 位', '4 位'],
    ['3 位参会嘉宾参与了投票', '据统计，3 位参会嘉宾参与了投票。', '3 位', '4 位'],
    ['3 名获奖同学参加复赛', '据统计，3 名获奖同学参加复赛。', '3 名', '4 名'],
    ['3 名学生是获奖者', '据统计，3 名学生是获奖者。', '3 名', '4 名'],
    ['3 名选手是学生', '据统计，3 名选手是学生。', '3 名', '4 名'],
    ['3 名学生被选为代表', '据统计，3 名学生被选为代表。', '3 名', '4 名'],
    ['3 位参赛选手均为学生', '据统计，3 位参赛选手均为学生。', '3 位', '4 位'],
    ['30 人中 3 位学生缺考', '据统计，30 人中 3 位学生缺考。', '3 位', '4 位'],
    ['考试人数低于 30 人', '只有考试人数低于 30 人时才可以通过。', '30', '35'],
    ['不超过 30 人', '报名不超过 30 人时，照常开放。', '30', '35'],
    ['不超过 30 人', '报名不超过 30 人时照常开放。', '30', '35'],
    ['不超过 30 人', '实际到场不超过 30 人时照常开放。', '30', '35'],
    ['不超过 30 人', '报名不超过 30 人时将调整。', '30', '35'],
    ['不超过 30 人', '报名不超过 30 人时不再开班。', '30', '35'],
    ['30 人中，3 人迟到', '据统计，30 人中，3 人迟到。', '3 人', '4 人'],
    ['30 人中 3 人报名', '据统计，30 人中 3 人报名。', '3 人', '4 人'],
    ['30 人中 3 人免试', '据统计，30 人中 3 人免试。', '3 人', '4 人'],
    ['30 人中 3 人缺席', '据统计，30 人中 3 人缺席。', '3 人', '4 人'],
    ['30 人中 3 人参赛', '据统计，30 人中 3 人参赛。', '3 人', '4 人'],
    ['3 人缺考，2 人迟到', '据统计，3 人缺考，2 人迟到。', '3', '4'],
    ['3 人缺考（共 30 人）', '据统计，3 人缺考（共 30 人）。', '3', '4'],
    ['3 人参赛', '据统计，3 人参赛。', '3', '4'],
    ['3 人符合条件', '据统计，3 人符合条件。', '3', '4'],
    ['3 人报名', '据统计，3 人报名。', '3', '4'],
    ['3 人免试', '据统计，3 人免试。', '3', '4'],
    ['3 本换 1 份礼物', '据统计，3 本换 1 份礼物。', '3', '4'],
    ['30 比 40 小', '据统计，30 比 40 小。', '3', '4'],
    ['3 个人缺席', '据统计，3 个人缺席。', '3', '4'],
    ['3 名学生迟到', '据统计，3 名学生迟到。', '3', '4'],
    ['3 本书换 1 张票', '据统计，3 本书换 1 张票。', '3', '4'],
    ['车速低于 30 km/h', '车速低于 30 km/h 时可以通过。', '30', '35'],
    ['温度低于 30 ℃', '温度低于 30 ℃ 才算通过。', '30', '35'],
    ['用量低于 30 mg/kg', '请判断用量低于 30 mg/kg 是否成立。', '30', '35'],
    ['温度低于 30 °C', '温度低于 30 °C 且在室外。', '30', '35'],
    ['比值低于 30', '若比值低于 30 且高于 20，则通过。', '30', '31'],
    ['比值低于 30', '请判断比值低于 30 是否成立。', '30', '31'],
    ['比值低于 30', '比值低于 30 或高于 50 都要登记。', '30', '31'],
    ['比值低于 30', '比值低于 30 才算通过。', '30', '35'],
    ['30 分才有资格', '规则规定 30 分才有资格。', '30', '35'],
    ['3 人获得资格', '正式结果为 3 人获得资格。', '3', '4'],
    ['3 人进入决赛', '共有 3 人进入决赛。', '3', '4'],
    ['30 分获奖', '规则是 30 分获奖。', '30', '35'],
    ['3 人晋级', '共有 3 人晋级。', '3', '4'],
    ['3 人入围', '本次 3 人入围。', '3', '4'],
    ['3 分为满分', '规则规定 3 分为满分。', '3', '4'],
    ...['BERT 以 30% 的概率随机替换词元', '模型以 30% 的概率替换单词', '词元以 30% 的概率被保留',
      '模型以 30% 的概率采样其他的词元', '模型按 30% 的比例抽样', '模型以 30%（见表 2）的概率采样',
      '模型答对 30% 的题目', '学生答错 30% 的问题', '模型答对 30% 的未见过的题目', '模型正确回答 30 道题',
      'BERT 随机替换 30% 的词元', '模型把 30% 的词元替换为随机词', '30% 的词元被替换',
      'BERT 以 30% 的概率替换指定的词元', 'BERT 以 30% 的概率保留当前位置的词元',
      '模型以 30% 的概率替换选中的单词', '模型以 30% 的概率替换原始的单词',
      '模型以 30% 的概率替换选中的词元', '模型以 30% 的概率保留序列里的一个词',
      '模型以 30% 的概率选到与原词不同的词元', '模型按 30% 的概率输出随机的标签',
      '模型以 30% 的概率输出选中的单词', '模型以 30% 的概率返回之前输出的子词',
      'BERT 以 30% 的概率用词表中的词元替换原词', 'BERT 以 30% 的概率用随机的词元替换原词',
      'BERT 以 30% 的概率将句子中的词元替换成掩码符号', 'BERT 以 30% 的概率把词表中的词元替换成原词',
      'BERT 以 30% 的概率用随机词元替换原词', 'BERT 以 30% 的概率用新词元替换原词',
      'BERT 以 30% 的概率替换选中的单词', 'BERT 以 30% 的概率保留选中的词元',
      '模型按 30% 的概率将选中的词元换为另一个词', '模型按 30% 的比例用随机的单词取代原词',
      '模型以 30% 的概率也会用选中的单词替代原词', '模型以 30% 的概率用选中的词元替换指定的单词',
      '模型以 30% 的概率对被选中的输入进行遮蔽', '模型以 30% 的概率从词表中的单词中随机采样',
      '模型以 30% 的概率使用之前输出的词元', '模型以 30% 的概率改用上一轮预测的单词',
      '模型以 30% 的概率用选中的词元', '模型以 30% 的概率会用被选中的标签',
      '模型以 30% 的概率保留选中的单词不变', '模型以 30% 的概率保留选中的词元不变',
      '模型以 30% 的概率保留原始的输入不变', '模型以 30% 的概率保留原来的标签不变',
      '模型以 30% 的概率保持选中的词元不变', '模型以 30% 的概率把原来的单词放回原来的位置',
      '30% 的词元被保留在原来的位置', '30% 的单词被保留在原来的位置',
      '30% 的被选中的词元被保留在原来的位置', '30% 的被选中的单词被保留在原来的位置',
      '30% 的被选中的词元保留原来的位置', '30% 的词元未被保留在指定的位置',
      '30% 的被选中的单词被替换成词表中的随机词', '30% 的被选中的输入保留各自的标签',
      '30% 的被调查者答对了问题', '30% 的被选中的学生正确回答问题',
      '30% 的被选中的学生解出了最后的题目', '30% 的被问到的同学提交了答案',
      '模型以 30% 的概率保留词元的原值', '模型以 30% 的概率保留词元的原始形式',
      '模型以 30% 的概率保留词元的原始顺序', '模型以 30% 的概率保持选中的单词原样',
      '模型以 30% 的概率保留词元的原始位置', '模型以 30% 的概率原样保留选中的单词',
      '模型以 30% 的概率保留被选中的词元的原值', '模型以 30% 的概率把原词恢复成原来的样子',
      '模型以 30% 的概率保留选中的 token 本身', '模型以 30% 的概率把选中的词元原样返回',
      '模型按 30% 的比例保留原来标签的顺序', '模型保留 30% 的被选中的单词的初始值',
      '模型以 30% 的概率保留词元在句子中的顺序', '模型以 30% 的概率保留词元与文本的对应关系',
      '模型以 30% 的概率保留选中的单词原来的大小写', '模型以 30% 的概率将选中的词元不做任何改动',
      '30% 的被选中的词元保持原来的样子', '30% 的被保留的样本保留各自的初始值',
      '30% 的被问到的同学选择了正确的答案', '30% 的被选中的学生提交了答案',
      '模型以 30% 的概率遮蔽待预测的 token', '模型正确回答 30% 的测试中出现的问题',
      '30% 的被选中词元保持不变', '30% 的被选中的词元保持不变',
      '30% 的被选中的单词保持不变', '30% 的被选中的输入保持不变',
      '30% 的选中词元保持不变', '30% 的输入保持不变', '30% 的被替换的词元被预测',
      '30% 的被选中的词元被替换成选中的单词', '30% 的被选中的词元被模型替换',
      '模型将 30% 的被选中的词元替换成其他词', '模型保留 30% 的当前位置的词元',
      'BERT replaces 30% of tokens', 'The model answered 30% of the questions correctly',
    ].map(q => [q, '据原文，' + q + '。', '30', '35']),
    ...['蒸馏模型落后 3 分', '蒸馏模型只差 3 分', '甲队领先乙队 3 分', '模型仍落后 3 个百分点',
      '蒸馏模型落后 GPT-4 3 分', '学生答对 3 道试题', 'The model lags behind by 3 points',
      'Group A leads by 3 points', 'The student model trails the teacher by 3 points',
    ].map(q => [q, '据原文，' + q + '。', '3', '4']),
    ...['模型以 0.3 的概率替换输入', 'BERT masks a token with probability 0.3']
      .map(q => [q, '据原文，' + q + '。', '0.3', '0.4']),
    ['快约 60%', '推理快约 60%。', '60', '62'],
    ['手机问答快 71%', '实测，手机问答快 71%。', '71', '72'],
    ['从提交到看到答案的等待时间缩短 71%', '实测，从提交到看到答案的等待时间缩短 71%。', '71', '72'],
    ['差距在 3 分以内', '两版差距在 3 分以内。', '3', '4'],
    ['10% 的概率保留原样', '其中，10% 的概率保留原样。', '10', '12'],
    ['10% 的概率替换为随机词元', '其中，10% 的概率替换为随机词元。', '10', '12'],
    ...['更快了约 30%', '推理慢近 30%', '延迟缩短大约 30%', '等待时间延长了 30%',
      '30% 的概率原样保留', '30% 的几率保持不变', '30% 的概率不做任何修改', '30% 的概率保留词元的原值',
    ].map(q => [q, '据原文，' + q + '。', '30', '35']),
    ['准确率提高 30%', '本次准确率提高 30%。', '30', '35'],
    ['误差下降 30%', '实测误差下降 30%。', '30', '35'],
    ['与完整模型相差不到 3 分', '准确率仅与完整模型相差不到 3 分。', '不到', '不超过'],
    ['总分为 30 分', '本次总分为 30 分。', '30', '35'],
    ['满分为 30 分', '本次满分为 30 分。', '30', '35'],
    ['30 分及格', '规定 30 分及格。', '30', '35'],
    ['30 分可获奖', '规定 30 分可获奖。', '30', '35'],
    ['3 人为上限', '规则规定 3 人为上限。', '3', '4'],
    ['3 分为下限', '要求 3 分为下限。', '3', '4'],
    ['3 本为上限', '规则规定 3 本为上限。', '3', '4'],
    ['3+4=6', '若 3+4=6 为真，则结论成立。', '6', '7'],
    ['比值低于 30', '比值低于 30 者不能获奖。', '30', '35'],
    ['＞ 3 分', '通过条件为 ＞ 3 分。', '3', '4'],
    ['＜ 3 分', '通过条件为 ＜ 3 分。', '3', '4'],
    ['3 本就能获奖', '以往 3 本就能获奖。', '3', '4'],
    ['less than 3 points', 'The gap was less than 3 points.', '3', '4'],
    ['at most 3 points', 'The gap was at most 3 points.', '3', '4'],
    ['below 30', 'The reading was below 30 when measured.', '30', '35'],
    ['3 大于 4', '原式写作 3 大于 4。', '3', '5'],
    ['≤ 3 分', '按条件 ≤ 3 分。', '3', '4'],
    ['3 本即可获奖', '按说明，3 本即可获奖。', '3', '4'],
    ['3 人参与考试', '已知 3 人参与考试。', '3', '4'],
    ['总成绩不超过 30%', '总成绩不超过 30% 时，不能通过。', '30', '35'],
    ['总成绩不超过 30%', '总成绩不超过 30% 即可通过。', '30', '35'],
    ['要求不超过 30', '要求不超过 30 即可。', '30', '35'],
    ['要求不超过 30', '只有要求不超过 30 才可通过。', '30', '35'],
    ['总成绩不超过 30%', '只有总成绩不超过 30% 才可通过。', '30', '35'],
    ['不良率低于 30‰', '不良率低于 30‰ 便符合要求。', '30', '35'],
    ['人民币 3 元为限额', '人民币 3 元为限额。', '3', '4'],
    ['USD 3 is the limit', 'USD 3 is the limit.', '3', '4'],
    ['总成绩不超过 30％', '总成绩不超过 30％的考生先登记。', '30', '35'],
    ['比值不超过 30', '比值不超过 30 时进入下一步。', '30', '35'],
    ['3+4=6', '由 3+4=6 可见需要更正。', '6', '7'],
    ['3 本即达标', '旧标准规定，3 本即达标。', '3', '4'],
    ['3 人参加了考试', '据统计，3 人参加了考试。', '3', '4'],
    ['3 人参加考试', '据统计，3 人参加考试。', '3', '4'],
    ['3 本达标', '规则规定，3 本达标。', '3', '4'],
    ['3+4=6', '由 3+4=6 可得这个结论。', '6', '7'],
    ['$x<30$', '要求 $x < 30$。', '30', '40'],
    ['$x=30!$', '原式为 $x = 30!$。', '30', '40'],
    ['$x=3^2+1$', '原式为 $x={3}^{2}+1$。', '3', '4'],
    ['$x=3^{2+1}$', '原式为 $x = 3^{{2 + 1}}$。', '3', '4'],
    ['$x=3_{1}$', '原式为 $x=3_1$。', '3', '4'],
    ['$x=\\frac{3}{2}$', '原式为 $x=\\frac{ 3 }{ 2 }$。', '3', '4'],
    ['$x=\\frac {3} {2}$', '原式为 $x=\\frac{3}{2}$。', '3', '4'],
    ['$x=\\frac{3}{2}$', '原式为 $x=\\frac 3 2$。', '3', '4'],
    ['$x=\\sqrt{3+1}$', '原式为 $x=\\sqrt { 3 + 1 }$。', '3', '4'],
    ['$x=\\frac{3}{\\sqrt{2}}$', '原式为 $x = \\frac { 3 } { \\sqrt { 2 } }$。', '3', '4'],
    ...['准确率', 'AUC', 'f(x)', 'R²', 'R_2', 'αβ', '分数', 'Top-1 accuracy'].map(metric =>
      [metric + '=30%', '按原文，' + metric + ' = 30%。', '30', '40']),
    ['准确率 = 30%', '按原文，准确率=30%。', '30', '40'],
    ['加权准确率=30%', '原文中，**加权**准确率=30%。', '30', '40'],
    ['准确率=30%', '按加权，准确率=30%。', '30', '40'],
    ['准确率=30%', '上学期准确率=30%。', '30', '40'],
    ['F1=30%', '甲班 F1=30%。', '30', '40'],
    ['accuracy=30%', 'On average, accuracy=30%.', '30', '40'],
    ['30 分即可通过', '按公约 30 分即可通过。', '30', '40'],
    ['3 分即可通过', '第 1 组达到 3 分即可通过。', '3', '4'],
    ['3 人达标', '第 1 组**达到** 3 人达标。', '3', '4'],
    ['-40 ℃ 至 -30 ℃也算合格', '甲项目-40 ℃ 至 -30 ℃也算合格。', '30', '32'],
    ['-40 － -30 ℃也算合格', '甲项目-40 － -30 ℃也算合格。', '30', '32'],
    ['-40 至 − 30 ℃也算合格', '甲项目-40 至 − 30 ℃也算合格。', '30', '32'],
    ['−40 千瓦时 to −30 千瓦时也算合格', '示例为 −40 千瓦时 to −30 千瓦时也算合格。', '30', '32'],
    ['30 人达标', '第二轮观察到 30 人达标。', '30', '40'], ['30 分即可通过', '原文提到 30 分即可通过。', '30', '40'],
    ['耗时 3 秒', '共耗时 3 秒，到 5 月仍然不变。', '3', '4'],
    ['$x\\sim 30$', '按原文，$x \\sim 30$。', '30', '40'],
    ['x∼30', '按原文，x ∼ 30。', '30', '40'],
    ['平均分=30', '按原文，甲班平均分 = 30。', '30', '40'],
    ['平均分=30', '按原文，上学期平均分 = 30。', '30', '40'],
    ['准确率=30%', '报告称准确率 = 30%。', '30', '40'],
    ['准确率≤30%', '按原文，准确率 ≤ 30%。', '30', '40'],
    ['准确率≥30%', '按原文，准确率 ≥ 30%。', '30', '40'],
    ...['leqq', 'geqq', 'leqslant', 'geqslant', 'nleqq', 'ngeqq', 'lesssim', 'gtrsim', 'lessapprox',
      'gtrapprox', 'equiv', 'simeq'].map(op => ['$x\\' + op + ' 30$', '原式为 $x \\' + op + ' 30$。', '30', '40']),
    ['$x\\leqslant 30$', '原式为 $x\\leqslant 30$。', '30', '40'],
    ['$x\\geqslant 30$', '原式为 $x\\geqslant 30$。', '30', '40'],
    ['$x⩽30$', '原式为 $x ⩽ 30$。', '30', '40'],
    ['$x⩾30$', '原式为 $x ⩾ 30$。', '30', '40'],
    ['x=30', '原式为 x=30 / x=50。', '30', '40'],
    ['x=30', '原式为 x=20 / x=30。', '30', '40'],
    ['x=30', '原式为 x = 30（Table 1）。', '30', '40'],
    ['x<−30', '原式为 x < −30。', '30', '40'],
    ['x = - 30', '原式为 x=-30。', '30', '40'],
    ['3+4=30', '原式为 3 + 4 = 30。', '30', '40'],
    ['质量=30 g + 2 g', '原式为质量=30 g+2 g。', '30', '40'],
    ['质量=30g+2g', '报告中，质量=30 g + 2 g。', '30', '40'],
    ['总质量为 30 kg + 2 kg', '总质量为30kg+2kg。', '30', '40'],
    ['速度为30 km/h+2 km/h', '速度为 30 km/h + 2 km/h。', '30', '40'],
    ['总得分为30分+2分', '总得分为 30 分 + 2 分。', '30', '40'],
    ['质量=30 g', '报告中，质量=30 g（见表 2）。', '30', '40'],
    ['温度应为 30 ℃', '温度应为 30 ℃（误差见表 2）。', '30', '40'],
    ['温度保持在30℃', '实测，温度保持在 30 ℃。', '30', '35'],
    ['温度保持在 1,200 ℃', '实测，温度保持在 1,200 ℃。', '1,200', '1,300'],
    ['气温保持在-30 ℃', '气温保持在 -30 ℃。', '30', '32'],
    ['输出电压维持在30 V', '测试时，输出电压维持在30 V。', '30', '35'],
    ['准确率稳定在30%', '实测，准确率稳定在 30%。', '30', '35'],
    ['人数保持在30人', '这次人数保持在 30 人。', '30', '35'],
    ['温度保持在30℃的样本已通过', '温度保持在 30 ℃ 的样本已通过。', '30', '35'],
    ...['第 1 组温度保持在 30 ℃', 'A1 温度保持在 30 ℃', '温度（实测）保持在 30 ℃',
      'A1 温度（第一轮（上午））保持在30 ℃', '温度保持在30 ℃（见表 2）', '面积保持在 30 m²',
      '温度保持在30至40 ℃', '准确率稳定在 30%～40%'].map(q => [q, '实测，' + q + '。', '30', '35']),
    ...['温度保持在 30 ℃（± 2 ℃）', '准确率稳定在 30%（误差 ± 2%）', '电压维持在 30 V ± 2 V',
      '温度保持在 30 ℃（误差 < 2 ℃）', 'A1 温度（实测）保持在 30 ℃（± 2 ℃）'].map(q =>
      [q, '实测，' + q + '。', '2', '1']),
    ['通过条件是 30 分以上', '通过条件是 30 分以上（见第 2 页）。', '30', '40'],
    ['价格为 30 元', '价格为 30 元（不含费用）。', '30', '40'],
    ['价格为 30 元', '价格为 30 元（不含 2 元运费）。', '30', '40'],
    ['价格为 30 元', '价格为 30 元（不含 30 元运费）。', '30', '40'],
    ['温度应为 30 ℃（± 2 ℃）', '原标准，温度应为 30 ℃（± 2 ℃）。', '30', '40'],
    ['通过条件是 30 分以上（不含 30 分）', '通过条件是 30 分以上（不含 30 分）。', '30', '40'],
    ['x=30', '在这里，x=30!', '30', '40'],
    ['x=30', '原式为 x=30!（见表 2）', '30', '40'],
    ['x=30!（阶乘）', '原式为 x=30!（阶乘）。', '30', '40'],
    ['温度应为 30 ℃（± 2 ℃）', '温度应为30℃（±2℃）。', '30', '40'],
    ['温度为 30 ℃(± 2)', '温度为 30 ℃ (±2)。', '30', '40'],
    ['x=30（±2）', '原式为 x=30（± 2）。', '30', '40'],
    ['分数在 30 至 40 分之间', '原文规定，分数在 30 至 40 分之间。', '30', '35'],
    ...['收入在 1,200 元至 1,300 元之间', '收入在 1,200 元至 1300 元之间',
      '收入介于 1,200.50 元与 1,300.50 元之间', '第 1 组收入（实测）在约 1,200 元至 1,300 元之间'].map(q =>
      [q, '原文规定，' + q + '。', '1,200', '1,250']),
    ['收入在 1200 元至 1,300 元之间', '收入在 1200 元至 1,300 元之间。', '1,300', '1,350'],
    ['人数在 1,200 人至 1,300 人之间的样本已通过', '人数在 1,200 人至 1,300 人之间的样本已通过。', '1,200', '1,250'],
    ['收入在 ¥1,200 与 ¥1,300 之间', '收入在 ¥1,200 与 ¥1,300 之间。', '1,200', '1,250'],
    ['收入维持在约 ￥1,200', '收入维持在约 ￥1,200。', '1,200', '1,250'],
    ['收入约为 1,200 元', '收入约为 1,200 元。', '1,200', '1,250'],
    ['30 为 3 的倍数', '30 为 3 的倍数。', '30', '33'],
    ['3 为 30 的因数', '3 为 30 的因数。', '30', '33'],
    ['面积为 3 的平方', '面积为 3 的平方。', '3', '4'],
    ['收入为 30 元的两倍', '收入为 30 元的两倍。', '30', '35'],
    ...['第 1 组温度（实测）保持在约 30 ℃（± 2 ℃）', '电压维持在大约 30 V ± 2 V',
      '准确率稳定在约 30%（误差 ± 2%）'].map(q => [q, '实测，' + q + '。', '2', '1']),
    ['平均分在30至40分之间（含下限，不含上限）', '平均分在30至40分之间（含下限，不含上限）。', '30', '32'],
    ...['平均分在 30 至 40 分之间，不含上限', '平均分在 30 至 40 分之间，含下限，不含上限',
      '收入在 1,200 元至 1,300 元之间，不含上限', '收入在 1,200 元至 1,300 元之间（不含上限）'].map(q =>
      [q, '原文规定，' + q + '。', '不含', '含']),
    ...['温度保持在约 30 ℃（± 2 ℃）的样本达到标准', '温度保持在 30 ℃ 的样本未超过限值',
      '平均分在 30 至 40 分之间的样本未达到规定的要求', '温度为 30 ℃ 的设备高于阈值',
      '温度为 30 ℃ 的样本达到了规定的标准'].map(q => [q, q + '。', '30', '32']),
    ['价格为30元', '价格为30元，不含30元运费。', '30', '35'],
    ['温度为30 ℃', '温度为30 ℃，误差见表 2。', '30', '35'],
    ['温度为30℃（误差<2℃）', '温度为30℃（误差 < 2 ℃）。', '30', '32'],
    ['温度为30℃', '温度为30℃（误差见表2，图见附录3）。', '30', '40'],
    ['价格为30元', '价格为30元（含税，不含2元运费）。', '30', '40'],
    ['价格为30元', '价格为30元（含30元运费，不含税）。', '30', '40'],
    ['平均分在30至40分之间', '平均分在30至40分之间（含30组数据，不含其他项目）。', '30', '32'],
    ['总质量为30 kg', '报告中，总质量为30 kg。另有 2 kg。', '30', '40'],
    ['加权准确率（Accuracy）=30%', '据称，**加权**准确率（Accuracy）=30%。', '30', '40'],
    ['Recall@10=30%', '采用加权，Recall@10=30%。', '30', '40'],
    ['Recall@10=30%', '本轮 Recall@10=30%。', '30', '40'],
    ['$x\\leq 30$', '要求 $x \\leq 30$。', '30', '40'],
    ['$3+4=6$', '原式为 $3+4 = 6$。', '6', '7'],
    ['$3 + 4 = 6$', '原式为 $3+4=6$。', '6', '7'],
    ['\\(z \\ge 30\\)', '要求 $z\\ge30$。', '30', '40'],
  ])('只改读数时，句中完整复述与题干共同保留 “%s”', (claim, text, old, next) => {
    const question = '题目说“' + claim + '”。';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [edit(text, text.replace(old, next)), edit(question, question.replace(old, next)), first];
    const expected = { content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2 };
    for (const stage of ['self', 'triage'] as const) {
      expect(applyVerificationEdits(input, [edits[0]], stage).content).toContain(edits[0].after);
      expect(applyIndependentVerificationEdits(input, edits, stage)).toMatchObject(expected);
    }
    const web = edits.map(({ before }, i) => ({
      excerpt: before, query: '独立查证' + i, reason: '核对', results: [{ url: url + i, title: '勘误', snippet: source }],
    }));
    const cited = edits.map(({ before, after }, i) => ({ before, after, citations: [{ url: url + i, quote: source }] }));
    expect(applyIndependentVerificationEdits(input, cited, web)).toMatchObject({
      ...expected, cited: [{ url: url + 2 }],
    });
  });

  it.each([
    ['$3 \\pm 0.1$ mm', '3', '4', '5'],
    ['$3 \\mp 0.1$ mm', '3', '4', '5'],
    ['$3 ± 0.1$ mm', '3', '4', '5'],
    ['摄氏 3 度', '3', '4', '5'],
    ['温度保持在30℃的样本', '30', '32', '35'],
    ...['温度保持在约 30 ℃（± 2 ℃）的样本', '温度保持在 30 ℃ 的未达到标准的样本',
      '平均分在 30 至 40 分之间的参赛选手', '平均分在 30 至 40 分之间的获奖学生',
      '温度为 30 ℃ 的样本（第 2 批）'].map(q => [q, '30', '32', '35']),
    ['温度保持在 1,200 ℃的样本', '1,200', '1,300', '1,400'],
    ...['1,200 元至 1,300 元', '约 1,200 至 1,300 元', '收入在 1,200 元至 1,300 元之间的样本',
      '收入维持在大约 1,200 元的样本'].map(q => [q, '1,200', '1,220', '1,250']),
    ['第 1 组温度（实测）保持在约 30 ℃（± 2 ℃）的样本', '30', '32', '35'],
    ['人数在 1,200 人至 1,300 人之间的样本', '1,200', '1,220', '1,250'],
    ...['收入约为 1,200 元的样本', '收入为约 ¥1,200 的样本', '收入稳定在 ￥1,200 的样本',
      '收入在 ¥1,200 与 ¥1,300 之间的样本'].map(q => [q, '1,200', '1,220', '1,250']),
    ['第 1 组电压维持在 1,200 V（± 10 V）的样本（补录）', '1,200', '1,300', '1,400'],
    ['温度保持在30℃（± 2 ℃）的样本（第 2 批（当日））', '30', '32', '35'],
    ['电压维持在30 V（误差 < 2 V）的样本（第 2 批（当日））', '30', '32', '35'],
    ['输出电压维持在30 V的设备', '30', '32', '35'],
    ['人数保持在30人的样本', '30', '32', '35'],
    ...['温度保持在 30 ℃（± 2 ℃）的样本', '温度保持在 30 ℃（误差 < 2 ℃）的样本',
      '准确率稳定在 30%（误差 ± 2%）的模型', '电压维持在 30 V ± 2 V 的设备',
      '第 1 组温度（实测）保持在30 ℃的样本', '人数保持在 30 至 40 人的样本'].map(q => [q, '30', '32', '35']),
    ...['30% 的概率', '以 30% 的概率', '以 30% 的概率分布', '以 30% 的概率随机替换词元的模型',
      '以 30% 的概率被替换的词元', '30% 的被替换词元', '答对 30% 的考生', '答对 30% 的题目的学生',
      '30% 的被替换的词元', '30% 的被保留的词元', '30% 的被替换的单词', '30% 的被丢弃的样本',
      '30% 的被选中的词元', '30% 的被保留词元', '30% 的被替换单词', '30% 的被丢弃样本',
      '30% 的随机选择的词元', '30% 的被选中的词元保持不变的概率', '30% 的被选中的词元被替换的过程',
      '以 30% 的概率替换指定的词元的策略', '以 30% 的概率替换了的单词', '以 30% 的概率被选中的词元',
      '以 30% 的概率被随机选中的样本', '以 30% 的概率替换的 token', '以 30% 的概率输出的单词',
      'BERT 以 30% 的概率用词表中的词元替换的原词', 'BERT 以 30% 的概率用随机的词元替换的原词',
      '模型按 30% 的概率使用选中的单词替换了的原词', '模型以 30% 的概率用选中的单词替换掉的原词',
      '模型以 30% 的概率用选中的词元替换原词的策略', '模型以 30% 的概率用词表中的词元替换过了的单词',
      '模型以 30% 的概率用选中的词元随机替换的原词', '模型以 30% 的概率使用指定的 token 来替换的原词',
      '30% 的被保留在原位置的词元', '30% 的被保留在原位置的单词',
      '30% 的被保留在原来的位置的词元', '30% 的被保留在原来的位置的单词',
      '30% 的保留在原位置的词元', '30% 的保留在原来的位置的单词',
      '30% 的被选中的词元被保留在原来的位置的概率', '30% 的词元被保留在原来的位置的原因',
      '模型以 30% 的概率保留选中的单词不变的策略', '模型以 30% 的概率把原来的单词放回原来的位置的概率',
      '模型以 30% 的概率放在指定的位置的单词', '模型以 30% 的概率被放回原位置的输入',
      '模型以 30% 的概率保留词元原值的策略', '模型以 30% 的概率保留词元的原始形式的策略',
      '模型以 30% 的概率保留词元的原始顺序的原因', '模型以 30% 的概率保持选中的单词原样的策略',
      '模型以 30% 的概率保留词元的目的', '以 30% 的概率将样本恢复原状的含义',
      '30% 的词元原值', '30% 的被选中的词元的原值', '30% 的选中的词元原始顺序',
      '以 30% 的概率被选中的 token 原值', '以 30% 的概率被保留在原位置的单词的初始值',
      '模型以 30% 的概率选中的词元的原值', '30% 的被保留的样本保留原有的形式的概率',
      '30% 的词元维持最初的相对位置的含义', '模型以 30% 的概率保留原有的大小写信息的方案',
      '答对 30% 的第 1 组', '30% 的题目', '模型答对 30% 的题目的概率', 'a model with a 30% probability',
      'the model that answered 30 questions',
    ].map(q => [q, '30', '35', '38']),
    ...['标准差 3 分', '比值误差 3 分', '领先优势 3 分', '领先 3 分的队伍', '落后 3 分的模型',
      '领先 3 分的第 1 组', '能答对 3 道题的学生', '答对 3 题的学生', '正确答案编号 3', 'correct answers 3',
    ].map(q => [q, '3', '4', '5']),
    ...['最快 30%', '最慢 30% 的样本', '快约 30% 的说法', '手机问答慢 30% 的模型',
      '等待时间缩短约 30% 的方案', '耗时延长了 30% 的原因', '30% 的概率采样器', '30% 的概率采样模型',
      '30% 的概率预测器', '30% 的概率保留原样的策略', '30% 的概率替换为随机词元的操作', '30% 的概率被选中的单词',
    ].map(q => [q, '30', '35', '38']),
    ['华氏 3 度', '3', '4', '5'],
    ['人民币 ￥3 元', '3', '4', '5'],
    ['USD $3', '3', '4', '5'],
    ['图 3', '3', '4', '5'],
    ['第 3 页', '3', '4', '5'],
    ['USD 3', '3', '4', '5'],
    ['USD -3', '3', '4', '5'],
    ['US$ 3', '3', '4', '5'],
    ['人民币 -3 元', '3', '4', '5'],
    ['人民币 3 元', '3', '4', '5'],
    ['欧元 3', '3', '4', '5'],
    ['EUR 3.25', '3.25', '4.75', '5.95'],
    ['3 至 5 天', '3', '2', '1'],
    ['3 至 5 天', '5', '6', '7'],
    ['3 个工作日', '工作日', '自然日', '工作周'],
    ['3∼5 天', '3', '4', '5'], ['3∼5 kg', '3', '4', '5'], ['$3 \\sim 5$', '3', '4', '5'],
    ...['所有 3 名学生', '3 名拥有 3 本书的学生', '约 3 亿参数', '3 million parameters',
      '含 3 亿参数的模型', '含有 3 亿参数的网络', '仅需 3 秒的操作', '需要 3 秒的任务',
      'the last 3 days', 'The report 3', 'annual report 3', '3 students who have 3 books', '3 of the last 3 students',
      'a model with 3 million parameters', 'model size 3 GB', '3 GB of memory'].map(role => [role, '3', '4', '5']),
    ...['3 个未得满分的孩子', '3 名得满分的考生', '3 位未及格的考生', '30% 的满分考生',
      '3 名获得满分的选手', '3 亿参数', '$3 \\to 1$', '$3 \\cdot 1$'].map(role => [role, '3', '4', '5']),
    ...['3 个学生', '3 个参加考试的孩子', '3 个获奖者', '3.5 万个获奖者', '3 个缺考的考生', '3 个被选为代表的同学']
      .map(role => [role, '3', '4', '5']),
    ['3 平方米', '3', '4', '5'],
    ['3 立方厘米', '3', '4', '5'],
    ['3 人每小时', '3', '4', '5'],
    ['3 人每平方公里', '3', '4', '5'],
    ['3 人每平方千米', '3', '4', '5'],
    ['3 人每平方英里', '3', '4', '5'],
    ['3 人每千米', '3', '4', '5'],
    ['3 名工作人员', '3', '4', '5'],
    ['3 名实验参与者', '3', '4', '5'],
    ['3 名参赛学生', '3', '4', '5'],
    ['3 名参会代表', '3', '4', '5'],
    ['3 名请假员工', '3', '4', '5'],
    ['3 名参赛同学', '3', '4', '5'],
    ['3 名获奖同学', '3', '4', '5'],
    ['3 名参赛学生（高中组）', '3', '4', '5'],
    ['3 名报名学生', '3', '4', '5'],
    ['3 名参加考试的学生', '3', '4', '5'],
    ['3 位参加考试的员工', '3', '4', '5'],
    ['3 位参加考试的同学', '3', '4', '5'],
    ['3 名参赛学生（1组）', '3', '4', '5'],
    ['3 名参赛同学（1组）', '3', '4', '5'],
    ['3 名参赛学生（1组）及 2 名获奖同学（2组）', '3', '4', '5'],
    ['3 名参赛学生（第 1、2 组）', '3', '4', '5'],
    ['3 名学生（第1组）', '3', '4', '5'],
    ['3 名参赛学生（组别 1 至 3）', '3', '4', '5'],
    ['3 位获奖学生（组别 1 或 2）', '3', '4', '5'],
    ['3 名参赛选手（2024 年）', '3', '4', '5'],
    ['甲班 3 名获奖学生（第 1 轮）', '3', '4', '5'],
    ['3 名已获奖学生', '3', '4', '5'],
    ['3 名学生（获奖者）', '3', '4', '5'],
    ['3 位同学（第 1 组，报名者）', '3', '4', '5'],
    ['3 名学生（参赛选手，第 1 组）', '3', '4', '5'],
    ['3 位考生（参加考试的学生）', '3', '4', '5'],
    ['3 名被选为代表的参会嘉宾', '3', '4', '5'],
    ['3 位考生（获选为班级代表的参会嘉宾）', '3', '4', '5'],
    ...['3 名被同学选为代表的学生', '3 名由学生选为班级代表的同学', '3 位同学（被参赛选手评为优秀个人的学生）',
      '3 名由第 1 组的学生推选为代表的同学', '3 万名获奖学生', '3 万名获奖者', '3.5 万名获奖者',
      '3 万名参赛同学及 2 万位获奖学生', '3 万人时', '3 万工时', '3 万人小时',
    ].map(claim => [claim, '3', '4', '5']),
    ['3 名被选为代表的学生', '3', '4', '5'],
    ['3 名被选为第 1 组代表的学生', '3', '4', '5'],
    ['3 名被选为班级的代表的学生', '3', '4', '5'],
    ['3 位同学（被选为全体考生的代表的学生）', '3', '4', '5'],
    ['3 名学生（被录取为学员的代表）', '3', '4', '5'],
    ['3 名学生（被全体同学选为班长的学生）', '3', '4', '5'],
    ['3 名参会者（被同学选为全班代表的学生）', '3', '4', '5'],
    ['3 名参会者（被同学选为全校代表的学生）', '3', '4', '5'],
    ['3 名参会者（当选全班班长的学生）', '3', '4', '5'],
    ['3 名参会者（被同学选为班长的志愿者）', '3', '4', '5'],
    ['3 名参会者（被推选为第 1 组组长的老师）', '3', '4', '5'],
    ['3 名参会者（被选为全班学习委员的教师）', '3', '4', '5'],
    ['3 名参会者（被同学选为班长的新生）', '3', '4', '5'],
    ['3 名参赛者（被选为指导教师的教授）', '3', '4', '5'],
    ['3 名参赛者（被任命为联络员的教师）', '3', '4', '5'],
    ...['女生占全校 1,000 名学生的 30% 的学校', '原料成本占总成本（1000.5 万元）的 30% 的项目',
      '原料成本占总成本（1,000 万元）的 30% 的方案', '全校 1,000 名学生的 30%',
    ].map(claim => [claim, '30', '35', '40']),
    ...['总人数的 30%', '占总成本的 30% 的项目', '占总人数的 30% 的学生', '女生占总人数的 30% 的班级',
      '准确率仅 30% 的模型', '其中女生占全校总人数的 30% 的高校', '模型的准确率 30%', '成本占比 30% 的方案',
      '达标率仅 30% 的考生', '达标率仅 30% 的 A 组', '达标率仅 30% 的 3 个班级', '仅 30%', '占总人数的 30%',
    ].map(claim => [claim, '30', '40', '50']),
    ['30% 的参赛学生', '30', '40', '50'],
    ['30％的获奖者', '30', '40', '50'],
    ['3 次失败的实验', '3', '4', '5'],
    ['3 名学生家长', '3', '4', '5'], ['3 名学生干部', '3', '4', '5'],
    ...['教师助理', '学生监护人', '考生父母', '受试者亲属', '学生会干事', '教师子女', '学生会秘书',
      '受试者配偶', '答错第一题的考生', '学生（第 1 轮考试）'].map(noun => ['3 名' + noun, '3', '4', '5']),
    ['3 位受伤的学生', '3', '4', '5'], ['30% 的答错第一题的学生', '30', '40', '50'],
    ['3 名参会者（由全体学生推选为代表的研究生）', '3', '4', '5'],
    ['3 名入选第 1 组的讲师', '3', '4', '5'],
    ['3 位同学（由全班成员推选为组长的学生）', '3', '4', '5'],
    ['3 位考生（已当选主席的学生）', '3', '4', '5'],
    ['3 位考生（被全体考生评为优秀个人的代表）', '3', '4', '5'],
    ['3 位考生（由全班成员选为班级代表的代表）', '3', '4', '5'],
    ['3 位考生（被评为优秀个人的学生）', '3', '4', '5'],
    ['3 位考生（被评为优秀个人的参会嘉宾）', '3', '4', '5'],
    ['3 位考生（获选为第 1 组代表的学生）', '3', '4', '5'],
    ['3 名入选第 1 组的学生', '3', '4', '5'],
    ['3 名参加第 1 轮考试的学生', '3', '4', '5'],
    ['3 名入选 A1 组的学生及 2 位获奖同学', '3', '4', '5'],
    ['3 位报名第 1、2 组的考生', '3', '4', '5'],
    ['3 名学生（入选第 1、2 组的学生）', '3', '4', '5'],
    ['3 名入选 1 到 2 组的选手', '3', '4', '5'],
    ['3 名获选为班级代表的同学', '3', '4', '5'],
    ['3 位考生（被录取为学员的选手）', '3', '4', '5'],
    ['3 名担任志愿者的学生', '3', '4', '5'],
    ['3 名获奖学生（组别1、2）', '3', '4', '5'],
    ['3 人（第1组）以及 2 人（第2组）', '3', '4', '5'],
    ['3 名参赛选手及 2 人', '3', '4', '5'],
    ['3 人以及 2 人', '3', '4', '5'],
    ['本班 3 名参赛选手', '3', '4', '5'],
    ['甲班 3 名获奖学生（1组）', '3', '4', '5'],
    ['3 名参赛学生（组别1）', '3', '4', '5'],
    ['3 名参赛学生（组别 A2）', '3', '4', '5'],
    ['3 人（组别 A2）', '3', '4', '5'],
    ['3 名学生（A1 组）', '3', '4', '5'],
    ['3 位考生（高一（2）班）', '3', '4', '5'],
    ['3 名参赛学生（第 1 组、第 2 组）', '3', '4', '5'],
    ['3 名参赛学生（1组、2组）', '3', '4', '5'],
    ['3 名参赛学生（第1组和第2组）', '3', '4', '5'],
    ['3 名参赛学生（高一（2）班）', '3', '4', '5'],
    ['3 名参赛学生（A1组）', '3', '4', '5'],
    ['3 名报名同学（A1组）及 2 名获奖同学（B2组）', '3', '4', '5'],
    ['3 位获奖学生（高一 2 班）', '3', '4', '5'],
    ['3 名被调查者', '3', '4', '5'],
    ['3 名参赛学生（甲组）及 2 名获奖学生（乙组）', '3', '4', '5'],
    ['3 名参赛学生及 2 名获奖学生', '3', '4', '5'],
    ['3 名参赛学生，2 名获奖学生', '3', '4', '5'],
    ['3 名参赛学生和 2 名获奖学生', '3', '4', '5'],
    ['3 人时至 5 人时', '3', '4', '5'],
    ['3 人时到 5 人时', '3', '4', '5'],
    ['3 人小时及 5 人小时', '3', '4', '5'],
    ['3 人工作日以及 5 人工作日', '3', '4', '5'],
    ['3 位请假员工', '3', '4', '5'],
    ['3 位获奖学生', '3', '4', '5'],
    ['3 名参赛选手', '3', '4', '5'],
    ['3 名获奖者', '3', '4', '5'],
    ['3 名申请者至 5 名申请者', '3', '4', '5'],
    ['3 名参加者到 5 名参加者', '3', '4', '5'],
    ['3 名专职研究人员', '3', '4', '5'],
    ['3 名本科学生', '3', '4', '5'],
    ['3 人每小时至 5 人每小时', '3', '4', '5'],
    ['3 人工作日到 5 人工作日', '3', '4', '5'],
    ['3 人每平方公里到 5 人每平方公里', '3', '4', '5'],
    ['3 人工作日至 5 人工作日', '3', '4', '5'],
    ['3 人工作日', '3', '4', '5'],
    ['3 人每个工作日', '3', '4', '5'],
    ['3 平方千米', '3', '4', '5'],
    ['3 公里每小时', '小时', '分', '秒'],
    ['3 to 5 days', '5', '6', '7'],
    ['3 percentage points', 'points', 'units', 'increments'],
  ])('分别修订甲乙的读数 “%s” 中的 “%s”，无论改哪一项都可独立采纳', (reading, old, a, b) => {
    const text = '甲项目需要 ' + reading + '。';
    const question = '乙项目标注为“' + reading + '”。';
    const input = page([text, question, first.before].join('\n\n'));
    const body = { ...edit(text, text.replace(old, a)), quote: '甲的勘误' };
    const quoted = { ...edit(question, question.replace(old, b)), quote: '乙的勘误' };
    input.relevantChunks.push({ text: '甲的勘误与乙的勘误。' });
    expect(applyVerificationEdits(input, [body], 'self').content).toContain(body.after);
    expect(applyIndependentVerificationEdits(input, [body, quoted, first], 'self')).toMatchObject({
      content: input.content.replace(text, body.after).replace(first.before, first.after), accepted: 2, rejected: 1,
    });
  });

  it.each([
    ['本轮实验耗时 3 秒', '至 5 秒'], ['实验耗时 3 秒', ' 至 5 秒'], ['准确率为 30%', '–50%'],
    ['得分为 30 分', '到 50 分'], ['耗时为 3 秒', '～5 秒'], ['准确率为 30%', '—50%'],
    ['误差为 3 kg', '-5 kg'], ['气温为 3 ℃', ' ± 1 ℃'], ['准确率为 **30%**', '–50%'],
    ['结果为 3', ' 至 5'], ['The time is 3 seconds', ' to 5 seconds'],
  ])('单值和区间首端的边界在原稿与更正稿一致 %s%s', (single, tail) => {
    const range = single + tail;
    for (const [claim, before, after, proposal, linked] of [
      [single, single, range, range, true],
      [single, range, range.replace('3', '4'), single.replace('3', '6'), false],
      [range, range, range.replace('3', '4'), range.replace('3', '4'), true],
    ] as const) {
      const text = '甲组' + before + '。', next = '甲组' + after + '。';
      const question = '题目说“' + claim + '”。';
      const input = page([text, question, first.before].join('\n\n'));
      const edits = [edit(text, next), edit(question, question.replace(claim, proposal)), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(next);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(text, linked ? text : next).replace(first.before, first.after),
        accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
      });
    }
  });

  it.each([
    ...['超过 ', '不到 ', '不超过 ', '大于 ', '少于 ', '**超过** ', '未超过 ', '高于 ']
      .map(word => ['30 分即可通过', word + '30 分即可通过']),
    ['30 points is enough', 'more than 30 points is enough'],
    ['30 分即可通过', '未达到 30 分即可通过'], ['30 分即可通过', '没有达到 30 分即可通过'],
    ['30 分即可通过', '未能达到 30 分即可通过'], ['30 分即可通过', '不应达到 30 分即可通过'],
    ['-30 ℃也算合格', '低于 -30 ℃也算合格'], ['30% 是上限', '不足 30% 是上限'],
    ['成本占总价 1,000 万元的 30%', '平均成本占总价 1,000 万元的 30%'],
    ...['([1]-[2])', '([1] - [2])', '([1] − [2])', '([1] * [2])', '([1]/[2])', '([1]×[2])',
      '([1]) /2', '([1])²', '([1])x', ' × ([1], [2])', '/([1], [2])', '([1], [2])×2',
    ].map(suffix => ['x=30', 'x=30' + suffix]),
    ...['/', '／', '∕', '⁄'].flatMap(slash =>
      ['√2', ' √2', ' − √2', '|a|', '⌊a⌋', '⌈a⌉', '{a+b}', '∞', '∑a', ' ‖a‖', '2', '（x+1）']
        .flatMap(d => ['x=30', '平均分=30 分'].map(claim => [claim, claim + slash + d]))),
    ...['([1]+[2])', '([x]+1)', '([1]·p·52)', '([1] − 2)', '([1]/2)', ' × ([1])', '/([1])', '([1])×2']
      .map(suffix => ['x=30', 'x=30' + suffix]),
    ['成本为 30 元', '甲组平均成本为 30 元'], ['成功率达到 30%', '实验组加权成功率达到 30%'],
    ...['成本保持在 30 元', '成本稳定在 30 元', '成功率在 30% 至 40% 之间'].flatMap(claim =>
      ['平均', '加权', '相对', '归一化'].map(modifier => [claim, '甲组' + modifier + claim])),
    ...['x=30', '$x=30$', '平均分=30 分'].flatMap(claim =>
      ['[1] × 3', '[1]/2', '[1]x', '[1]²', '[1]α', '[1] (x+1)', ' × [1]', '+[1]', '[1−2]', '[1/2]']
        .map(suffix => [claim, claim + suffix])),
    ...['$x=30(1)$', '$x=30[1]$', '$x=30[1-2]$', '$x=30$ (2x)', '$x=30$ (x−1)', '$x=30$ × (1)',
      '$x=30$ (-1)', '$x=30$[a+b]', '2 $x=30$', '2·$x=30$', '$x=30$ kg', '$x=30$ (√2)',
      '$x=30$ (2) × 3', '$x=30$ [2] × 3', '$x=30$ (f(y))', '$x=30$ (sin(2))', '$x=30$ ((2))',
      '(f(y))$x=30$', '(sin(x))$x=30$', '((2))$x=30$', '(log(2))$x=30$',
    ].map(qualified => ['$x=30$', qualified]),
    ...['x=30', '$x=30$'].flatMap(claim => ['roughly', 'approximately', 'nearly', 'almost', 'about', 'only']
      .map(prefix => [claim, prefix + ' ' + claim])),
    ...['x=30', '$x=30$'].flatMap(claim => ['kg', 'kg/m³', 'meters', 'kWh', 'points', 'in.', 'USD',
      'degrees Celsius', 'miles per hour', 'hours', 'observations', 'in/s'].map(unit => [claim, claim + ' ' + unit])),
    ['准确率仅 30%', '加权准确率仅 30%'], ['成本占总价的 30%', '平均成本占总价的 30%'],
    ['准确率=30%', '**加权**准确率=30%'], ['准确率=30%', '加权**准确率**=30%'],
    ['准确率=30%', '*加权* 准确率=30%'], ['准确率=30%', '加权准确率=30%'],
    ['准确率低于30%', '**平均**准确率低于30%'], ['误差为30%', '**相对**误差为30%'],
    ['误差≥30%', '**绝对**误差≥30%'],
    ['F1=30%', '**加权** F1=30%'], ['accuracy=30%', '**weighted** accuracy=30%'],
    ['score is 30%', 'mean score is 30%'], ['Top-1 accuracy≥30%', '平均 Top-1 accuracy≥30%'],
    ['准确率（Accuracy）=30%', '加权准确率（Accuracy）=30%'],
    ['Recall@10=30%', '加权Recall@10=30%'], ['Recall@10低于30%', '**加权** Recall@10低于30%'],
    ['f(x,y)=30', '平均 f(x,y)=30'], ['P(A|B)为30%', '**平均** P(A|B)为30%'],
    ['F0.5≥30%', 'weighted F0.5≥30%'], ['准确率（Accuracy）为30%', 'weighted 准确率（Accuracy）为30%'],
    ['误差（绝对值，标准化后）=30%', '平均误差（绝对值，标准化后）=30%'],
    ['质量=30 g', '质量=30 g + 2 g'], ['质量=30 g', '质量=30 g+2 g'],
    ['总质量为 30 kg', '总质量为 30 kg + 2 kg'], ['距离为30 m', '距离为30 m × 2'],
    ['总耗时为30 s', '总耗时为30 s ÷ 2'], ['总时长为30 s', '总时长为30 s * 2'],
    ['温度为30 ℃', '温度为30 ℃ ＋ 2 ℃'], ['速度为30 km/h', '速度为30 km/h + 2 km/h'],
    ['The mass is 30 kg', 'The mass is 30 kg + 2 kg'],
    ['温度应为 30 ℃', '温度应为 30 ℃（± 2 ℃）'], ['温度应为 30 ℃', '温度应为 30 ℃ (±2℃)'],
    ['温度应为 30 ℃', '温度应为 30 ℃（误差 ± 2 ℃）'], ['温度为30 ℃', '温度为30 ℃（∓ 0.5 ℃）'],
    ['总质量为 30 kg', '总质量为 30 kg（允许误差为 2 kg）'],
    ['距离为 30 km', '距离为 30 km（**± 2 km**）'], ['The mass is 30 kg', 'The mass is 30 kg (tolerance ±2 kg)'],
    ['通过条件是 30 分以上', '通过条件是 30 分以上（不含 30 分）'],
    ['通过条件是 30 分以上', '通过条件是 30 分以上（**不含** 30 分）'],
    ['通过条件是 30 分以上', '通过条件是 30 分以上（含本数）'],
    ['通过条件是 30 分以上', '通过条件是 30 分以上（不含）'],
    ['通过条件是 30 分以上', '通过条件是 30 分以上（不包含端点）'],
    ['通过条件是 30 分以上', '通过条件是 30 分以上（含30分）'],
    ['平均温度为 -30 °C', '平均温度为 -30 °C（不含 -30 °C）'],
    ['准确率为30%', '准确率为30%（不包括 30%）'], ['score ≥ 30', 'score ≥ 30 (exclusive)'],
    ['α=30', 'xα=30'], ['α=30', '2α=30'], ['𝑥=30', '√𝑥=30'], ['𝜋=30', '2𝜋=30'],
    ['√x=30', '2√x=30'], ['x=30', '2 x=30'], ['x=30', '(a+b)x=30'],
    ...['√(2)', '√(a)', '√(2) ', '∛（2）', '√[2]', 'log(2)', 'sin(2)', 'log₂(2)', 'f(y)', 'π(2)',
      '√((a+b))', '[a+b]', '[(a+b)−(c+d)]', '{a+b}', '|a|', '|a+b|', '‖a‖', '√(2)·',
      'sin(2)(b)', '√(2)(a)', '(2a)', '(a²)', '(x₁)', '⌊a⌋', '⌈b⌉', '∣a∣', '｜a｜', '||a||',
      '|a|·', '{a+b}×', '‖a‖₂'].map(prefix =>
      ['x=30', prefix + 'x=30']),
    ...['(a-b)', '(x-2)', '(length - width)', '(length-width)', '(sin-x)', '(kg-2)', '(a−b)',
      '(A-1)', '(x−1)', '(BERT - base)', '(BERT−base)', '(GPT-4)²', '(SST-2)/2', '(ResNet-50)×2',
      ' / (GPT-4)', ' × (BERT-base)',
    ].map(suffix => ['x=30', 'x=30' + suffix]),
    ...['验证集准确率=30%', '平均分=30 分'].flatMap(q =>
      ['(a-b)', '(length - width)', '(x-2)', '(sin-x)', '(a−b)'].map(term => [q, term + q])),
    ...[' × (BERT-base, SST-2)', '(BERT-base, SST-2)×2', '(BERT-base，SST-2) /2', '(SST-2、GPT-4)²',
      '(BERT-base,SST-2)x', '(BERT-base+SST-2)', '(a-b,x-2)', '(length - width, a-b)',
    ].map(suffix => ['x=30', 'x=30' + suffix]),
    ...[' × (BERT-base [1])', '(BERT-base [1])×2', '(SST-2 [1])²', '(BERT-base [1])x',
      '(BERT-base [1]+SST-2)', '(BERT - base [1])', '(a-b [1])', '(A-1 [1])', '(length - width [1])',
    ].map(suffix => ['x=30', 'x=30' + suffix]),
    ...['(length + width)', '(rate × time)', '(length / width)'].flatMap(term =>
      [['x=30', term + 'x=30'], ['x=30', 'x=30' + term]]),
    ...['‖a‖', '⌊a⌋', '⌈b⌉', '{a+b}', '［a+b］', '(√2)', '·√2', '·∑x'].map(suffix => ['x=30', 'x=30' + suffix]),
    ...['sin ', 'cos ', 'tan ', 'ln ', 'log ', 'π² ', '2^n ', '(2π)', '3!', '∞·'].map(prefix =>
      ['x=30', prefix + 'x=30']),
    ...['误差上限为 2 ℃', '容许误差为 ± 2 ℃', '误差不能超过 2 ℃', '误差应小于2 ℃', '误差须低于 2 ℃',
      '误差最多 2 ℃', '公差应在 ±2 ℃以内', '误差介于 -2 ℃ 与 +2 ℃ 之间', '误差从 -2 到 2 ℃'].map(note =>
      ['温度为 30 ℃', '温度为 30 ℃（' + note + '）']),
    ...['√', '∛', '∜', '∑', 'π', '𝜋', 'α', 'λ', 'β'].flatMap(op =>
      [op + 'x=30', op + ' x=30', 'x=30 ' + op + '2'].map(qualified => ['x=30', qualified])),
    ...['误差范围在 -2 ℃ 到 2 ℃ 之间', '误差范围约为 2 ℃', '误差约 ± 2 ℃',
      '误差范围 ±2 ℃', '误差范围为 ± 2 ℃', '误差在 ±2 ℃以内', '误差在 2 ℃ 以内', '误差控制在 ±2 ℃ 以内',
      '允许误差范围不超过 2 ℃', '其中公差范围为 ±2 ℃'].map(note =>
      ['温度为 30 ℃', '温度为 30 ℃（' + note + '）']),
    ['x=30', 'x=30!（阶乘）'], ['x=30', 'x=30! (factorial)'], ['x=30', 'x=30!（30 的阶乘）'],
    ...['∕', '⁄', '/', '／', '∗', '∓', '±', '＊', '⋅'].map(op => ['x=30', 'x=30!' + op + '2']),
    ...['∕', '⁄', '/', '／'].map(op => ['x=30', '2! ' + op + ' x=30']),
    ...['+', '＋', '−', '－', '∗', '∓', '∕', '⁄', '/', '／'].flatMap(op =>
      ['2' + op + 'x=30', '2 ' + op + ' x=30', 'x=30 ' + op + ' 2'].map(value => ['x=30', value])),
    ['分数应当≥30分', '分数应当≥30分（不含30分）'], ['x≥30', 'x≥30（不含30）'],
    ['分数在 30 至 40 分之间', '分数在 30 至 40 分之间（不含30）'],
    ['通过条件是 30 分以上', '通过条件是 30 分以上（不含30分本身）'],
    ...['<', '＜', '<=', '≤', '>=', '≈', '≧', '小于', '小于等于', '不大于', '至多', '&lt;'].map(op =>
      ['温度为30℃', '温度为30℃（误差' + op + '2℃）']),
    ['温度为30℃', '温度为30℃（允许误差 < 2 ℃，见表 2）'],
    ['温度为30℃', '温度为30℃（见表 2；误差小于 2 ℃）'],
    ['The mass is 30 kg', 'The mass is 30 kg (tolerance < 2 kg)'],
    ...['含下限，不含上限', '含下限、不含上限', '含下限但不含上限', '含上下限', '不含两端',
      '含30分，不含40分', '含30分且不含40分', '包含下限, 不包括上限', '含30分', '不含40分'].map(note =>
      ['平均分在30至40分之间', '平均分在30至40分之间（' + note + '）']),
    ['第 1 组温度保持在30℃', '第 1 组温度保持在30℃（± 2 ℃）'],
    ['A1 温度保持在 30 ℃', 'A1 温度保持在 30 ℃（误差小于2℃）'],
    ['温度（实测）保持在 30 ℃', '温度（实测）保持在 30 ℃±2℃'],
    ['第 1 组电压稳定在 30 V', '第 1 组电压稳定在 30 V 至 50 V'],
    ...['，不含上限', ', 不含上限', '；不含两端', '但不含下限', '，含下限且不含上限',
      '，不含上限（见表 2）', '，不含上限，见表 2'].map(tail =>
      ['平均分在30至40分之间', '平均分在30至40分之间' + tail]),
    ['温度为30℃', '温度为30℃，误差小于2℃'],
    ['温度为30℃', '温度为30℃误差 ± 2 ℃'],
    ...['不含上限', '，其中不含上限', '：不含上限', '——不含上限', '，不含30.5分'].map(tail =>
      ['平均分在30.5至40.5分之间', '平均分在30.5至40.5分之间' + tail]),
  ])('原有和后加的限定词或运算按同一边界处理 %s 与 %s', (claim, qualified) => {
    const question = '题目说“' + claim + '”。';
    for (const already of [false, true]) {
      const text = '原文规定，' + (already ? qualified : claim) + '。';
      const next = '原文规定，' + (already ? qualified.replace('30', '40') : qualified) + '。';
      const input = page([text, question, first.before].join('\n\n'));
      const proposal = already ? claim.replace('30', '35') : qualified;
      const edits = [edit(text, next), edit(question, question.replace(claim, proposal)), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(next);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(text, already ? next : text).replace(first.before, first.after),
        accepted: already ? 2 : 1, rejected: already ? 1 : 2,
      });
    }
  });

  it.each([
    ['**加权**', '准确率=30%'], ['超过', '30 分即可通过'], ['20 ℃ 至', '30 ℃也算合格'],
    ['**weighted**', 'accuracy=30%'], ['加权', 'F1=30%'],
  ])('上一块末尾的 %s 不能修饰下一块里的 %s', (previous, claim) => {
    const text = claim + '。', question = '题目说“' + claim + '”。';
    const input = page([previous, text, question, first.before].join('\n\n'));
    const edits = [edit(text, text.replace('30', '40')), edit(question, question.replace('30', '40')), first];
    expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(edits[0].after);
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
    });
  });

  it.each([
    ['甲组温度为 30 ℃', '来源为 2024 年版第 3 页，乙组温度为 40 ℃', '误差 ± 2 ℃'],
    ['甲组温度为 30 ℃', '出处为 2024 年版报告，40 名学生缺考', '误差 ± 2 人'],
    ['甲组温度为 30 ℃', '2024 年版报告显示温度为 40 ℃', '误差 ± 2 ℃'],
    ['甲组出勤率为 30%', '乙组 2024 人报名', '误差 ± 2 人'],
    ['甲组出勤率为 30%', '乙组招募了 2024 人', '误差 ± 2 人'],
    ['甲组温度为 30 ℃', '图 1 和 2，乙组与丙组的温度相差 4 ℃', '误差 ± 2 ℃'],
    ['甲组温度为 30 ℃', '第 2 至 3 页中温度为 40 ℃', '误差 ± 2 ℃'],
    ['甲组出勤率为 30%', '见表 1，40 人晋级', '误差 ± 2 人'],
    ['甲组出勤率为 30%', '见图 1 和 2，40% 的学生缺考', '误差 ± 2%'],
    ['甲组平均分为 30 分', '表 1、2，40 分即达标', '误差 ± 1 分'],
    ['甲组温度为 30 ℃', '乙组与丙组的温度相差 4 ℃', '误差 ± 2 ℃'],
    ['甲组平均分为 30 分', '乙组与丙组平均分相差 4 分', '误差 ± 1 分'],
    ['英语平均分为 30 分', '数学平均分与上年相差 4 分', '误差 ± 1 分'],
    ['甲组出勤率为 30%', '乙组 40% 的学生缺考', '误差 ± 2%'],
    ['甲组出勤率为 30%', '乙组 40% 的学生达标', '误差 ± 2%'],
    ['甲组出勤率为 30%', '乙组 40 名学生缺考', '误差 ± 2 人'],
    ['甲组出勤率为 30%', '乙组 40 人晋级', '误差 ± 2%'],
    ['甲组出勤率为 30%', '乙组 40 项申请通过', '误差 ± 2%'],
    ['甲组出勤率为 30%', '乙组 40 次采样成功', '误差 ± 2%'],
    ['甲组出勤率为 30%', '乙组 40 分及格', '误差 ± 2%'],
    ['甲组出勤率为 30%', '40% of students passed', '误差 ± 2%'],
    ['甲组出勤率为 30%', 'The results were 40 points', '误差 ± 2%'],
    ['甲组温度为 30 ℃', '乙组温度为 40 ℃', '误差 ± 2 ℃'],
    ['甲组温度为 30 ℃', '乙组温度为 30 ℃', '误差 ± 2 ℃'],
    ['甲组温度为 30 ℃', '湿度为 40%', '误差 ± 2%'],
    ['甲组温度为 30 ℃', '乙组温度升至 45 ℃', '误差 ± 2 ℃'],
    ['甲组温度为 30 ℃', '乙组温度为（初测）40 ℃', '误差 ± 2 ℃'],
    ['甲组平均分在 30 至 40 分之间', '乙组平均分在 50 至 60 分之间', '不含上限'],
    ['甲组平均分在 30 至 40 分之间', '考试时长在 50 至 60 分钟之间', '不含上限'],
    ['甲组平均分在 30 至 40 分之间', '乙组平均分（见表 4）在 50 至 60 分之间', '含下限，不含上限'],
    ['甲组平均分在 30 至 40 分之间', '乙组平均分在 1,200 至 1,600 分之间', '不含下限'],
    ['甲组准确率=30%', '召回率提高了 4%', '误差 ± 2%'],
    ['甲组准确率=30%', 'F1=40% [2, p. 20]', '允许误差不超过 2%'],
    ['甲组准确率=30%', '实验耗时 [1] 40 秒', '误差 ± 2 秒'],
    ['甲组准确率=30%', 'Temperature was 40 ℃', 'margin of error ± 2 ℃'],
  ])('括注中的读数另有限定时，分开核对 %s 和 %s，%s', (claim, other, limit) => {
    const rev = claim.replace('30', '35'), intro = '记录显示，';
    const question = '> [!quiz] 自测\n> “' + claim + '”是否正确？\n>\n> ---\n>\n> 是。';
    const quote = edit(question, question.replace(claim, rev));
    for (const ref of ['', ' [1]']) {
      const bare = intro + claim + ref + '（' + other + '）。';
      const body = bare.replace(other + '）。', other + '，' + limit + '）。');
      for (const [original, next, part, fixed, linked] of [
        [body, body.replace(claim, rev), intro + claim, intro + rev, true],
        [bare, body, other + '）。', other + '，' + limit + '）。', false],
      ] as const) {
        const input = page([original, question, first.before].join('\n\n'));
        expect(() => applyVerificationEdits(input, [quote], 'self')).toThrow(/verbatim/);
        for (const change of [edit(original, next), edit(part, fixed)]) {
          expect(applyVerificationEdits(input, [change], 'self').content).toContain(next);
          for (const order of [[change, quote, first], [first, quote, change]]) {
            expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
              content: [linked ? original : next, question, first.after].join('\n\n'),
              accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
            });
          }
        }
      }
    }
  });

  it.each([
    '见表 1，误差 ± 2 ℃', '数据来源为表 2，误差 ± 2 ℃', '以第 3 页为准，误差 ± 2 ℃',
    '出处为文献 2，误差 ± 2 ℃', '来源为图 1、图 2，误差 ± 2 ℃', '出处是第 3 章，误差 ± 2 ℃',
    '出处为 2024 年版第 2 至 3 页，误差 ± 2 ℃', '来源为 2024 年版教材第 2 至 3 页，误差 ± 2 ℃',
    '出处为第 2 版第 2 至 3 页，误差 ± 2 ℃', '出处为第 2 至 3 页（2024 年版），误差 ± 2 ℃',
    '依据为 2024 年调查报告，误差 ± 2 ℃', '出处为 2024 年第 3 期，误差 ± 2 ℃',
    '出处为第 2 册第 3 页，误差 ± 2 ℃', '页码为 2 至 3 页，误差 ± 2 ℃',
    '出处为 2024 年 1 月 2 日，误差 ± 2 ℃', 'Source is the 2024 edition，误差 ± 2 ℃',
    '出处为第 2 至 3 页，误差 ± 2 ℃', '出处为第 2–3 页，误差 ± 2 ℃', '来源为图 1 和 2，误差 ± 2 ℃',
    '来源为表 2 和 3，误差 ± 2 ℃', '出处为文献 3 和 4，误差 ± 2 ℃', '出处是 Tables 1 and 2，误差 ± 2 ℃',
    '出处为第 2、3 页，误差 ± 2 ℃', '出处是第 2、3 和 4 页，误差 ± 2 ℃', '出处为第 1.2 至 1.3 节，误差 ± 2 ℃',
    '出处为图 1a 和 2b，误差 ± 2 ℃', '出处为附表 S1 至 S3，误差 ± 2 ℃', '出处为 2 至 3 页，误差 ± 2 ℃',
    '以表 1 和 2 为准，误差 ± 2 ℃', '出处为第 2 版第 2 至 3 页，误差 ± 2 ℃',
    '来源为图 1 和图 2，误差 ± 2 ℃', '出处是 Table 2，误差 ± 2 ℃', '第 2 轮（2024），误差 ± 2 ℃',
    '详见图 2（误差 ± 2 ℃）', '误差 ± 2 ℃，乙组温度为 40 ℃',
    '乙组温度为 40 ℃，误差 ± 1 ℃）（误差 ± 2 ℃',
  ])('括注中的读数不能借助编号、后文或另一层括注覆盖本项限定 %s', note => {
    const claim = '甲组温度为 30 ℃', question = '题目说“' + claim + '”。';
    const quote = edit(question, question.replace('30', '35'));
    const original = claim + ' [1]。', body = claim + ' [1]（' + note + '）。';
    const input = page([original, question, first.before].join('\n\n'));
    expect(applyIndependentVerificationEdits(input, [edit(original, body), quote, first], 'self')).toMatchObject({
      content: [original, question, first.after].join('\n\n'), accepted: 1, rejected: 2,
    });
    const qualified = page([body, question, first.before].join('\n\n')), next = body.replace('30', '35');
    expect(applyIndependentVerificationEdits(qualified, [edit(body, next), quote, first], 'self')).toMatchObject({
      content: [next, question, first.after].join('\n\n'), accepted: 2, rejected: 1,
    });
  });

  it.each([' [1]', ' [1, p. 52]', '（见表 2）', '（实测）', ' [1] [2]', '（见表 2） [1]'].flatMap(ref =>
    [['平均分在 30 至 40 分之间', '（不含上限）'], ['温度为 30 ℃', '（误差 ± 2 ℃）'], ['准确率=30%', '（误差 ± 2%）']]
      .map(([claim, limit]) => [claim, ref, limit])))('连续出处后的限定与原话一起核对 %s%s%s', (claim, ref, limit) => {
    const quiz = '> [!quiz] 自测\n> “' + claim + '”是否正确？\n>\n> ---\n>\n> 是。';
    const bare = claim + ref + '。', full = claim + ref + limit + '。';
    const input = page([bare, quiz, first.before].join('\n\n'));
    const quote = edit(quiz, quiz.replace(claim, claim + limit));
    expect(() => applyVerificationEdits(input, [quote], 'self')).toThrow(/verbatim/);
    for (const change of [edit(bare, full), edit(ref + '。', ref + limit + '。')]) {
      expect(applyVerificationEdits(input, [change], 'self').content).toContain(full);
      for (const order of [[change, quote, first], [first, quote, change]]) {
        expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
          content: [bare, quiz, first.after].join('\n\n'), accepted: 1, rejected: 2,
        });
      }
    }

    // 原稿中已经写明端点或误差时，带限定的正文和不带限定的题目是两条不同陈述。
    for (const body of [full, claim + limit + ref + '。']) {
      const next = body.replace('30', '35'), source = page([body, quiz, first.before].join('\n\n'));
      const edits = [edit(body, next), edit(quiz, quiz.replace('30', '35')), first];
      expect(applyIndependentVerificationEdits(source, edits, 'self')).toMatchObject({
        content: [next, quiz, first.after].join('\n\n'), accepted: 2, rejected: 1,
      });
    }
  });

  it.each([
    ['平均分在 30 至 40 分之间', '，不含上限', true],
    ['平均分在 30 至 40 分之间', '（其中不含上限 [2, p. 40]）', true],
    ['平均分在 30 至 40 分之间', '（出处为 2024 年版第 2 至 3 页，不含上限）', true],
    ['平均分在 30 至 40 分之间', '（出处为第 2 至 3 页，不含上限）', true],
    ['平均分在 30 至 40 分之间', '（来源为图 1 和 2，不含上限）', true],
    ['平均分在 30 至 40 分之间', '，其中含 30 分 [2]', true],
    ['温度为 30 ℃', ', 误差小于 2 ℃', true],
    ['温度为 30 ℃', '，其中误差 ± 2 ℃', true],
    ['温度为 30 ℃', '（见图 2；允许误差不超过 2 ℃）', true],
    ['准确率=30%', '（[2] 相对误差为 2%）', true],
    ['平均分在 30 至 40 分之间', '（其他组含下限，不含上限）', false],
    ['平均分在 30 至 40 分之间', '，乙组不含上限', false],
    ['温度为 30 ℃', '。误差小于 2 ℃', false],
    ['温度为 30 ℃', '（误差在 2 月重新计算）', false],
    ['准确率=30%', '（误差见图 2）', false],
    ['准确率=30%', ' [2, p. 40]', false],
  ] as const)('连续出处后区别同一读数的条件和其他说明 %s%s', (claim, note, linked) => {
    const body = '实测，' + claim + ' [1]（见表 2）（详见附录）。';
    const next = body.replace('（详见附录）', note);
    const question = '题目说“' + claim + '”。';
    const input = page([body, question, first.before].join('\n\n'));
    const edits = [edit('（详见附录）', note), edit(question, question.replace('30', '35')), first];
    expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(next);
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: [linked ? body : next, question, first.after].join('\n\n'),
      accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
    });
  });

  it.each([
    ['平均分在 30 至 40 分之间', '，见表 2。', '见表 2。', '不含上限，见表 2。', true],
    ['平均分在 30 至 40 分之间', '（见表 2）。', '见表 2', '不含上限，见表 2', true],
    ['平均分在 30 至 40 分之间', '（见表 2，另附图）。', '另附图', '不含上限', true],
    ['平均分在 30 至 40 分之间', '，**见表 2**。', '见表 2', '不含上限', true],
    ['温度为 30 ℃', '（见表 2）。', '见表 2', '误差范围 ±2 ℃', true],
    ['温度为 30 ℃', '（误差在附表）。', '附表', '±2 ℃以内', true],
    ['温度为 30 ℃', '，见表 2。', '见表 2', '误差范围为 ±2 ℃', true],
    ...['误差在 2 月内', '误差在 2 个组内', '误差在 3 个样本上',
      '误差范围见图 3', '误差在 2 月重新计算', '误差在 2 个组中相同', '其他组误差范围 ±2 ℃'].map(note =>
      ['温度为 30 ℃', '（见表 2）。', '见表 2', note, false] as const),
    ['温度为30℃', '（误差见表 2）。', '见表 2', '小于 2 ℃', true],
    ['温度为30℃', '，允许误差见表 2。', '见表 2', '± 2 ℃', true],
    ['温度为30℃', '（参照图 2）。', '参照图 2', '另见表 4', false],
    ['平均分在 30 至 40 分之间', '，见表 2。', '见表 2。', '见图 3。', false],
    ...['其中不含上限', '两端均不含', '上下限均不含', '下限含 30 分，上限不含 40 分', '其中含下限，不含上限']
      .flatMap(note => ['（见表 2）。', '，见表 2。'].map(tail =>
        ['平均分在 30 至 40 分之间', tail, '见表 2', note, true] as const)),
    ['平均分在 30 至 40 分之间', '（见表 2）。', '见表 2', '其中乙组上下限均不含', false],
    ['平均分在 30 至 40 分之间', '（见表 2）。', '见表 2', '乙组下限含 30 分，上限不含 40 分', false],
    ['平均分在 30 至 40 分之间', '（见表 2）。', '见表 2', '其他组含下限，不含上限', false],
    ['平均分在 30 至 40 分之间', '（见表 2）。', '见表 2', '乙组含 30 分，不含 40 分', false],
    ['温度为30℃', '。另有说明。', '另有说明', '误差小于 2 ℃', false],
  ] as const)('只选说明和选中整句必须一致，%s%s 中的 %s 改为 %s', (claim, suffix, before, after, linked) => {
    const body = claim + suffix, next = body.replace(before, after);
    const question = '题目说“' + claim + '”。';
    const input = page([body, question, first.before].join('\n\n'));
    const quote = edit(question, question.replace(claim, linked ? next.slice(0, -1) : claim.replace('30', '35')));
    for (const correction of [edit(before, after), edit(body, next)]) {
      expect(applyVerificationEdits(input, [correction], 'self').content).toContain(next);
      const edits = [correction, quote, first];
      for (const order of [edits, [...edits].reverse()]) {
        expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
          content: [linked ? body : next, question, first.after].join('\n\n'),
          accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
        });
      }
    }
  });

  it.each([
    ['温度为 30 ℃', '误差小于 2 ℃'], ['平均分在 30 至 40 分之间', '不含上限'],
  ])('同段有两处“%s”，更正表号不取决于选区宽度，改值和改条件仍一起退回', (claim, qualifier) => {
    const question = '题目说“' + claim + '”。';
    const quoted = edit(question, question.replace('30', '35'));
    const second = '乙组' + claim + '（见表 2）。';
    for (const body of ['甲组' + claim + '。' + second, second + '甲组' + claim + '。']) {
      const input = page([body, question, first.before].join('\n\n'));
      for (const part of ['表 2', '（见表 2）', claim + '（见表 2）', second, body]) {
        const correct = edit(part, part.replace('表 2', '表 3'));
        expect(applyIndependentVerificationEdits(input, [correct, quoted, first], 'self')).toMatchObject({
          content: input.content.replace('表 2', '表 3').replace(first.before, first.after), accepted: 2, rejected: 1,
        });
      }
      for (const next of [second.replace('见表 2', qualifier), second.replace('30', '35'),
        second.replace('30', '35') + '丙组' + claim + '。']) {
        const edits = [edit(second, next), quoted, first];
        expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(next);
        expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
          content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
        });
      }
    }
  });

  it.each(['。', '；', '，'].flatMap(sep => [
    [sep, '甲组', '乙组', '丙组'], [sep, '第1组', '第2组', '第3组'],
  ]))('重复原话用“%s”分隔，改表号或补第三组读数不改前两组 %s %s', (sep, a, b, c) => {
    const q = '温度为 30 ℃', question = '题目说“' + q + '”。';
    const source = [a + q + '，见表 2', b + q].join(sep) + '。';
    const input = page([source, question, first.before].join('\n\n'));
    for (const [next, linked] of [
      [source.replace('表 2', '图 3'), false],
      [source + c + '温度为 35 ℃。', false],
      [source + b + '温度为 35 ℃。', true],
      [source.replace(b, c) + b + '温度为 35 ℃。', true],
    ] as const) {
      const edits = [edit(source, next), edit(question, question.replace('30', '35')), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(next);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: [linked ? source : next, question, first.after].join('\n\n'),
        accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
      });
    }
  });

  it.each(['（见表 2）', '（表 2），', '在第 1 轮（表 2）', '（见图 1、表 2）', '，见表 2，', '，（表 2）'])(
    '同段多组原话前的表号%s可更正，新增读数需检查原主语', note => {
      const q = '温度为 30 ℃', question = '题目说“' + q + '”。';
      const a = '甲组' + note + q + '。', b = '乙组' + q + '。';
      const value = a.replace('表 2', '表 4');
      for (const tail of [b, '']) for (const [next, linked] of [
        [value, false], [value.replace('30', '35'), true],
        [value + '甲组温度为 35 ℃。', true], [value + '丙组温度为 35 ℃。', false],
      ] as const) {
        const input = page([a + tail, question, first.before].join('\n\n'));
        const edits = [edit(a, next), edit(question, question.replace('30', '35')), first];
        expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(next);
        expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
          content: [(linked ? a : next) + tail, question, first.after].join('\n\n'),
          accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
        });
      }
    },
  );

  it.each(['温度为 30 ℃', '平均分在 30 至 40 分之间', '准确率=30%'].flatMap(q => [
    [q, '乙组', '丙组'], [q, '第2组', '第3组'], [q, '第2组（第 1 轮）', '第3组（第 1 轮）'],
  ]))(
    '勘误表号时同时补录“%s”，按组名核对 %s 与 %s，选区宽度不影响结果', (q, group, other) => {
      const changed = q.replace('30', '35'), question = '题目说“' + q + '”。';
      const tail = '表 2）。', clause = group + q + '（见' + tail;
      for (const source of [clause, '甲组' + q + '。' + clause]) {
        const input = page([source, question, first.before].join('\n\n'));
        for (const [added, linked] of [
          [group + changed, true], [other + q, false], [other + changed, false],
        ] as const) {
          const update = (s: string) => s.replace(tail, '表 4）。' + added + '。');
          for (const part of [source, clause, '（见' + tail, tail]) {
            const edits = [edit(part, update(part)), edit(question, question.replace(q, changed)), first];
            expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(update(source));
            expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
              content: [linked ? source : update(source), question, first.after].join('\n\n'),
              accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
            });
          }
        }
      }
    },
  );

  it.each(['、', ' / ', '／', '∕', '⁄'])('并列读数间的“%s”不属于后一组的名称', sep => {
    const q = '温度为 30 ℃', question = '题目说“' + q + '”。', tail = '表 2）。';
    const body = '甲组' + q + sep + '乙组' + q + '（见' + tail;
    const input = page([body, question, first.before].join('\n\n'));
    for (const group of ['乙组', '丙组']) for (const selected of [tail, body]) {
      const next = '表 4）。' + group + '温度为 35 ℃。';
      const change = edit(selected, selected.replace(tail, next));
      const edits = [change, edit(question, question.replace('30', '35')), first];
      const related = group === '乙组';
      expect(applyVerificationEdits(input, [change], 'self').content).toContain(body.replace(tail, next));
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: [related ? body : body.replace(tail, next), question, first.after].join('\n\n'),
        accepted: related ? 1 : 2, rejected: related ? 2 : 1,
      });
    }
  });

  it.each(['温度为 30 ℃', '平均分在 30 至 40 分之间', '准确率=30%'])(
    '只选组名互换或改名，合稿和整段核对“%s”的原对象', q => {
      const value = q.replace('30', '35'), question = '乙组记录是“' + q + '”。';
      const quote = edit(question, question.replace(q, value));
      for (const lead of ['', '甲组' + q + '。']) {
        const pair = (a: string, b: string) => lead + a + q + '。' + b + value + '。';
        const source = pair('乙组的', '丙组的');
        const input = page([source, question, first.before].join('\n\n'));
        for (const swap of [true, false]) {
          const next = swap ? pair('丙组的', '乙组的') : pair('丁组的', '丙组的');
          const parts = swap ? [edit('乙组的', '丙组的'), edit('丙组的', '乙组的')] : [edit('乙组的', '丁组的')];
          for (const edits of [parts, [...parts].reverse(), [edit(source, next)]]) {
            expect(applyVerificationEdits(input, edits, 'self').content).toContain(next);
            expect(applyIndependentVerificationEdits(input, [...edits, quote, first], 'self')).toMatchObject({
              content: [swap ? source : next, question, first.after].join('\n\n'),
              accepted: swap ? 1 : 2, rejected: swap ? 1 + edits.length : 1,
            });
          }
        }
      }
    },
  );

  it.each(['、', ' / ', '；'])('前一读数有图号时仍区分组名内的顿号及分隔符“%s”', sep => {
    const q = '温度为 30 ℃', question = '题目说“' + q + '”。', tail = '表 2）。';
    const second = '第 3、4 组（第 2 轮）';
    const body = '第 1、2 组，' + q + '（见图 1）' + sep + second + q + '（见' + tail;
    const input = page([body, question, first.before].join('\n\n'));
    for (const group of [second, '第 5、6 组（第 2 轮）']) {
      const next = '表 4）。' + group + '温度为 35 ℃。';
      const edits = [edit(tail, next), edit(question, question.replace('30', '35')), first];
      const related = group === second;
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(body.replace(tail, next));
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: [related ? body : body.replace(tail, next), question, first.after].join('\n\n'),
        accepted: related ? 1 : 2, rejected: related ? 2 : 1,
      });
    }
  });

  it.each(['的', '：', ': ', '（见图 2）的', '在第 1 轮的', '（第一轮）：'])(
    '组名与读数之间增删“%s”时，区分互换和单纯改名', join => {
      const q = '温度为 30 ℃', value = '温度为 35 ℃', question = '乙组记录是“' + q + '”。';
      const quote = edit(question, question.replace(q, value));
      for (const lead of ['', '甲组' + q + '。']) for (const old of [join, '']) {
        const current = old ? '' : join;
        const pair = (a: string, b: string) => lead + a + q + '。' + b + value + '。';
        const source = pair('乙组' + old, '丙组');
        const input = page([source, question, first.before].join('\n\n'));
        for (const swap of [true, false]) {
          const next = swap ? pair('丙组', '乙组' + current) : pair('丁组' + current, '丙组');
          // 没有连接语时，“乙组”也出现在题干中。把指标名一起选中，仍不含读数。
          const marker = old ? '' : '温度';
          const rename = edit('乙组' + old + marker, (swap ? '丙组' : '丁组' + current) + marker);
          const parts = swap ? [rename, edit('丙组', '乙组' + current)] : [rename];
          for (const edits of [parts, [...parts].reverse(), [edit(source, next)]]) {
            expect(applyVerificationEdits(input, edits, 'self').content).toContain(next);
            expect(applyIndependentVerificationEdits(input, [...edits, quote, first], 'self')).toMatchObject({
              content: [swap ? source : next, question, first.after].join('\n\n'),
              accepted: swap ? 1 : 2, rejected: swap ? 1 + edits.length : 1,
            });
          }
        }
      }
    },
  );

  it.each(['温度为 30 ℃', '平均分在 30 至 40 分之间', '准确率=30%', '超过 30%', '3 人缺考'])(
    '两段之间互换“%s”的所属组别时，题内原话和两段正文一起核对', q => {
      const other = q.replace('3', '4');
      const quiz = '> [!quiz] 自测\n> 乙组记录是“' + q + '”吗？\n>\n> ---\n>\n> 是。';
      const quote = edit(quiz, quiz.replace(q, other));
      for (const gap of ['\n\n', '\n\n另一项观察。\n\n']) for (const join of ['的', '：', '（第一轮）']) {
        const a = '乙组' + join, b = '丙组的', left = a + q + '。', right = b + other + '。';
        const source = left + gap + right;
        const input = page([source, quiz, first.before].join('\n\n'));
        for (const whole of [true, false]) for (const swap of [true, false]) {
          const group = swap ? '丙组' : '丁组', dest = swap ? '乙组的' : '戊组的';
          const next = group + q + '。' + gap + dest + other + '。';
          const changes = whole ? [edit(left, group + q + '。'), edit(right, dest + other + '。')]
            : [edit(a, group), edit(b, dest)];
          expect(applyVerificationEdits(input, changes, 'self').content).toContain(next);
          if (swap) expect(() => applyIndependentVerificationEdits(input, [...changes, quote], 'self')).toThrow(/verbatim/);
          const all = [...changes, quote, first];
          for (const edits of [all, [...all].reverse()]) {
            expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
              content: [swap ? source : next, quiz, first.after].join('\n\n'),
              accepted: swap ? 1 : 3, rejected: swap ? 3 : 1,
            });
          }
        }
      }
    },
  );

  const transferReadings = [
    ['温度为 30 ℃', '温度为 35 ℉', true], ['温度为 30 ℃', '温度为 -35 ℃', true],
    ['温度为 30 ℃', '温度为 30 ℃', false], ['温度为 30 ℃', '湿度为 35%', false],
    ['准确率=30%', '准确率≥35%', true], ['准确率=30%', '准确率上限=35%', false],
    ['准确率=30%', '准确率=30.5%', true], ['得分=30', '得分=300', true],
    ['Recall@10=30%', 'Recall@5=35%', false], ['Recall@10=30%', 'Recall@10=35%', true],
    ['F1=30%', 'F2=35%', false], ['Top1准确率=30%', 'Top5准确率=35%', false],
    ['3 人缺考', '4 人缺考', true], ['3 人缺考', '4 人迟到', false],
  ] as const;
  it.each(transferReadings)('跨段改名时，原话“%s”与另一段“%s”是否转移同一指标', (q, other, related) => {
    const question = '题目说“' + q + '”。';
    const body = (a: string, b: string) => a + '的' + q + '。\n\n' + b + '的' + other + '。';
    const original = body('乙组', '丙组');
    const input = page([original, question, first.before].join('\n\n'));
    for (const target of ['乙组', '新乙组']) {
      const changes = [edit('乙组的', '丙组的'), edit('丙组的', target + '的')];
      const quote = edit(question, question.replace('3', '4'));
      const linked = related && target === '乙组';
      const next = body('丙组', target);
      expect(applyVerificationEdits(input, changes, 'self').content).toContain(next);
      expect(applyIndependentVerificationEdits(input, [...changes, quote, first], 'self')).toMatchObject({
        content: [linked ? original : next, question, first.after].join('\n\n'),
        accepted: linked ? 1 : 3, rejected: linked ? 3 : 1,
      });
    }
  });

  it.each(['温度为 30 ℃', '准确率=30%', 'Recall@10=30%'])(
    '跨段互换并改值时，不能只退回改值的一段 %s', q => {
      const old = '乙组的' + q + '。', question = '题目说“' + q + '”。';
      const input = page([old, '丙组的' + q.replace('30', '35') + '。', question, first.before].join('\n\n'));
      const edits = [edit(old, '丙组的' + q.replace('30', '40') + '。'), edit('丙组的', '乙组的'),
        edit(question, question.replace('30', '35')), first];
      expect(applyVerificationEdits(input, edits.slice(0, 2), 'self').content).toContain('乙组的' + q.replace('30', '35'));
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(first.before, first.after), accepted: 1, rejected: 3,
      });
    },
  );

  it.each(['乙组的湿度为 20%。', '乙组数据见表 1。', '新乙组的记录也在表中。'])(
    '组名仍出现在“%s”里，不能抵消另一段新分配的温度', aside => {
      const q = '温度为 30 ℃', question = '> [!quiz] 自测\n> 乙组记录是“' + q + '”吗？\n>\n> ---\n>\n> 是。';
      const left = '乙组的' + q + '。', next = '丙组的温度为 40 ℃。';
      for (const a of [aside + left, left + aside]) for (const transfer of [true, false]) {
        const right = '丙组的' + (transfer ? '温度为 35 ℃。' : '湿度为 35%。');
        const input = page([a, right, question, first.before].join('\n\n'));
        const other = right.replace('丙组', '乙组');
        const edits = [edit(left, next), edit(right, other), edit(question, question.replace('30', '35')), first];
        expect(applyVerificationEdits(input, edits.slice(0, 2), 'self').content).toContain(a.replace(left, next));
        for (const order of [edits, [...edits].reverse()]) {
          expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
            content: [a, transfer ? right : other, question, first.after].join('\n\n'),
            accepted: transfer ? 1 : 2, rejected: transfer ? 3 : 2,
          });
        }
      }
    },
  );

  it.each([
    ['温度为 30 ℃', '温度为约 35 ℃', true], ['温度为 30 ℃', '温度约为 35 ℃', true],
    ['温度为约 30 ℃', '温度为 35 ℃', true], ['达标线低于 30 分', '达标线高于约 35 分', true],
    ['温度为 30 ℃', '温度上限大约为 35 ℃', false], ['Recall@10=30%', 'Recall@5约为 35%', false],
    ['Recall@10=30%', 'Recall@10约为 35%', true],
    ['超过 30%', '超过约 35%', true], ['3 人缺考', '约 4 人缺考', true], ['3 人缺考', '约 4 人迟到', false],
  ] as const)('跨段核对“%s”和“%s”的指标，保留近似词与指标编号', (q, other, related) => {
    const question = '题目说“' + q + '”。';
    const input = page(['乙组的' + q + '。', '丙组的' + other + '。', question, first.before].join('\n\n'));
    const changes = [edit('乙组的', '丙组的'), edit('丙组的', '乙组的')];
    const next = applyVerificationEdits(input, changes, 'self').content;
    const edits = [...changes, edit(question, question.replace(q, other)), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: (related ? input.content : next).replace(first.before, first.after),
      accepted: related ? 1 : 3, rejected: related ? 3 : 1,
    });
  });

  it.each(['、', ' / ', '／', '∕', '⁄', '，', '。', '而', '以及', '和', ' | '])(
    '跨段互换时从前一条完整读数之后的“%s”定位组名，保留组号和复合单位', separator => {
      const question = '题目说“温度为 30 ℃”。';
      for (const name of ['乙组', '第2、3组']) for (const lead of ['甲组的温度为 45 ℃', '甲组的速度为 45 km/h']) {
        for (const source of [true, false]) for (const same of [true, false]) {
          const extra = lead + separator;
          const a = (source ? extra : '') + name + '的温度为 30 ℃。';
          const b = (source ? '' : extra) + '丙组的温度为 35 ℃。';
          const input = page([a, b, question, first.before].join('\n\n'));
          const changes = [edit(name + '的', '丙组的'), edit('丙组的', (same ? '' : '新') + name + '的')];
          const next = applyVerificationEdits(input, changes, 'self').content;
          const edits = [...changes, edit(question, question.replace('30', '35')), first];
          expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
            content: (same ? input.content : next).replace(first.before, first.after),
            accepted: same ? 1 : 3, rejected: same ? 3 : 1,
          });
        }
      }
    },
  );

  it.each([
    ['$3^2$', '$3^2$', false], ['$3^2$', '$3^{2}$', false], ['$3^2$', '$4^2$', true],
    ['$3^2$', '$3_2$', true], ['$3^2+1$', '$3^{2+1}$', true],
    ['$\\frac{3}{2}$', '$\\frac{3}{2}$', false], ['$\\frac{3}{2}$', '$\\frac{4}{2}$', true],
    ['$3^2$ 和 $4^2$', '$3^2$ 和 $4^2$', false], ['$3^2$ 和 $4^2$', '$3^2$ 和 $4_2$', true],
    ['3²', '3²', false], ['$3$', '$3$', false], ['$3\\times 2$', '$3\\times 2$', false],
  ] as const)('跨段改名时按去掉组名后的公式位置核对 %s 和 %s', (value, other, transferred) => {
    for (const join of ['的', '：', '（见表 2）', ' [1] ']) {
      const claim = '乙组' + join + '得分为 ' + value;
      const left = '本轮记录，' + claim + '。', right = '丙组的得分为 ' + other + '。';
      const quiz = '题目说“' + claim + '”。', revised = right.replace('丙组', '乙组');
      const input = page([left, right, quiz, first.before].join('\n\n'));
      const quote = edit(quiz, quiz.replace('3', '4'));
      for (const changes of [
        [edit(left, left.replace('乙组', '丙组')), edit(right, revised)],
        [edit('本轮记录，乙组', '本轮记录，丙组'), edit('丙组的', '乙组的')],
      ]) {
        expect(applyVerificationEdits(input, changes, 'self').content).toContain(revised);
        const edits = [...changes, quote, first];
        for (const order of [edits, [...edits].reverse()]) {
          expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
            content: [left, transferred ? right : revised, quiz, first.after].join('\n\n'),
            accepted: transferred ? 1 : 2, rejected: transferred ? 3 : 2,
          });
        }
      }
    }
  });

  it.each(['的', '：', '', '（见表 2）', '第1轮', '，'])(
    '引语包含组名以及连接语“%s”时，仍按归属区分读数和独立事实', join => {
      const q = '乙组' + join + '温度为 30 ℃', question = '题目说“' + q + '”。';
      const left = '本轮记录，' + q + '。乙组的湿度另计。';
      const quote = edit(question, question.replace('30', '40'));
      for (const [target, other, transfer] of [
        ['乙组', '温度为约 40 ℃', true], ['新乙组', '温度为约 40 ℃', false],
        ['乙组', '湿度为 40%', false], ['乙组', '温度为 30 ℃', false],
      ] as const) {
        const right = '丙组的' + other + '。', revised = target + '的' + other + '。';
        const input = page([left, right, question, first.before].join('\n\n'));
        const edits = [edit(left, left.replace('乙组', '丙组')), edit(right, revised), quote, first];
        expect(applyVerificationEdits(input, edits.slice(0, 2), 'self').content).toContain(revised);
        expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
          content: [left, transfer ? right : revised, question, first.after].join('\n\n'),
          accepted: transfer ? 1 : 2, rejected: transfer ? 3 : 2,
        });
        // 没有动过第一段时，独立的另一处更正不能仅因题目里含有组名而被退回。
        expect(applyIndependentVerificationEdits(input, edits.slice(1), 'self')).toMatchObject({
          content: [left, revised, question, first.after].join('\n\n'), accepted: 2, rejected: 1,
        });
      }
    },
  );

  it.each([
    ['乙组', '丙组'], ['高一（2）班', '高一（3）班'], ['高一(2)班', '高一(3)班'],
    ['高一（2）', '高一（3）'], ['实验（甲）组', '实验（乙）组'], ['模型 A', '模型 B'],
    ['BERT-base', 'BERT-large'], ['BERT（base）', 'BERT（large）'], ['GPT-3.5', 'GPT-4.1'],
  ])('原话内外的名称“%s”和“%s”跨段互换，不能借另一段的前言解除依赖', (a, b) => {
    const q = '准确率=30%', other = '准确率=35%';
    for (const [intro, note] of [['测量结果：', ''], ['本轮记录，', '记录: '], ['图 1：', '图 2：']]) {
      const left = intro + a + '的' + q + '。', right = note + b + '的' + other + '。';
      for (const inside of [false, true]) {
        const statement = (inside ? a + '的' : '') + q;
        const quiz = '> [!quiz] 自测\n> 请判断“' + statement + '”。\n>\n> ---\n>\n> 正确。';
        const input = page([left, right, quiz, first.before].join('\n\n'));
        const quote = edit(quiz, quiz.replace(q, other));
        const edits = [edit(left, left.replace(a, b)), edit(right, right.replace(b, a)), quote, first];
        expect(applyVerificationEdits(input, edits.slice(0, 2), 'self').content).toContain(note + a + '的' + other);
        for (const order of [edits, [...edits].reverse()]) {
          expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
            content: input.content.replace(first.before, first.after), accepted: 1, rejected: 3,
          });
        }
      }
    }
  });

  it.each([['高一（2）班', '高一（3）班'], ['BERT-base', 'BERT-large'], ['轻型车', '中型车']])(
    '“%s”和“%s”不同名或不同指标时保留另一段的独立修订', (a, b) => {
      const q = a + '的准确率=30%', left = '测量结果：' + q + '。';
      const question = '原题问“' + q + '”吗？';
      for (const [name, reading] of [[a, '召回率=35%'], ['新' + a, '准确率=35%'], [a, '准确率=30%']]) {
        const right = b + '的' + reading + '。', revised = name + '的' + reading + '。';
        const input = page([left, right, question, first.before].join('\n\n'));
        const edits = [edit(left, left.replace(a, b)), edit(right, revised), edit(question, question.replace('30', '35')), first];
        expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
          content: [left, revised, question, first.after].join('\n\n'), accepted: 2, rejected: 2,
        });
      }
    },
  );

  it.each([['L（A，B）组', 'L（A，C）组'], ['高一（2）', '高一（3）'],
    ['城市甲', '城市乙'], ['BERT-base', 'BERT-large'], ['GPT-3.5', 'GPT-4.1']])(
    '完整引语保留“%s”的名称和指标，即使另一段连接语不同', (a, b) => {
      for (const [start, end] of [['的', ''], ['', '的'], ['（第一轮）', '的'], ['第1轮', '：'], ['，', '（见表 1）']]) {
        const q = a + start + '准确率=30%', left = '本轮记录，' + q + '。';
        const right = '实测：' + b + end + '准确率=35%。';
        const question = '题目说“' + q + '”。';
        const input = page([left, right, question, first.before].join('\n\n'));
        for (const related of [true, false]) {
          const revised = right.replace(b, a + (related ? '' : '增强版'));
          const edits = [edit(left, left.replace(a, b)), edit(right, revised),
            edit(question, question.replace('30', '35')), first];
          expect(applyVerificationEdits(input, edits.slice(0, 2), 'self').content).toContain(revised);
          expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
            content: [left, related ? right : revised, question, first.after].join('\n\n'),
            accepted: related ? 1 : 2, rejected: related ? 3 : 2,
          });
        }
      }
    },
  );

  it.each(['（实测）', '（实测值）', '（实测数据）', ' (measured)', '（测量值）'])(
    '名称旁的“%s”表示读数说明，斜线后的括号班号属于下一位主语', note => {
      const q = '温度为 30 ℃', question = '题目说“' + q + '”。';
      for (const [a, b] of [['乙组', '丙组'], ['高一（2）班', '高一（3）班']]) {
        for (const sep of ['。', ' / ']) {
          const original = '甲组' + q + '。' + a + note + '的' + q + sep + b + '温度为 35 ℃。';
          const next = '甲组' + q + '。' + b + q + sep + a + '，温度为 35 ℃。';
          const input = page([original, question, first.before].join('\n\n'));
          const edits = [edit(original, next), edit(question, question.replace('30', '35')), first];
          expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(next);
          expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
            content: [original, question, first.after].join('\n\n'), accepted: 1, rejected: 2,
          });
        }
      }
    },
  );

  it.each([
    ['See Table 2. ', '', 'BERT-base', 'BERT-large'],
    ['', 'The first trial succeeded. ', 'BERT-base', 'BERT-large'],
    ['Experiment: ', 'The first trial succeeded. ', 'BERT-base', 'BERT-large'],
    ['See Table 2. ', 'See Table 3. ', 'GPT-3.5', 'GPT-4.1'],
    ['See Table 2. ', '', 'gpt-3.5', 'gpt-4.1'],
    ['See Table 2. ', 'See Table 3. ', 'BERT.v1', 'BERT.v2'],
    ['参考表 2． ', '', '基线组', '对照组'],
    ['See Table 2! ', '', 'BERT-base', 'BERT-large'],
    ['See Table 2. ', 'See Table 3. ', 'R2.甲组', 'R2.乙组'],
    ['See Table 2. ', '', 'U.S. Model', 'U.K. Model'],
    ['本轮记录。', 'See Table 3. ', 'A. Smith', 'B. Smith'],
    ['See Table 2. ', 'The trial succeeded. ', 'U.S.', 'U.K.'],
    ['The manual says “Use Table 2.” ', 'See Fig. 3. ', '.NET', '.Mono'],
  ])('前句 %s 或 %s 不属于“%s”的名称，正文、题框和块引用保持一致', (pre, other, a, b) => {
    const q = 'accuracy=30%', reading = 'accuracy=35%';
    const left = pre + a + ' ' + q + '.', right = other + b + ' ' + reading + '.';
    for (const quiz of [
      '> [!quiz] Review\n> Is the result for ' + a + ' “' + q + '”?\n>\n> ---\n>\n> Yes.',
      '> [!quiz] Review\n> Does the table say “' + a + ' ' + q + '”?\n>\n> ---\n>\n> Yes.',
      '> ' + a + ' ' + q + '。',
    ]) {
      const input = page([left, right, quiz, first.before].join('\n\n'));
      const edits = [edit(left, left.replace(a, b)), edit(right, right.replace(b, a)),
        edit(quiz, quiz.replace(q, reading)), first];
      expect(applyVerificationEdits(input, edits.slice(0, 2), 'self').content).toContain(a + ' ' + reading);
      for (const order of [edits, [...edits].reverse()]) {
        expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
          content: input.content.replace(first.before, first.after), accepted: 1, rejected: 3,
        });
      }
    }
  });

  it.each(['GPT-3.5', 'BERT.v1', '模型2.0', 'R2.甲组', '.NET'])('不能把“%s”的点号后缀当成独立主语', name => {
    const left = 'See Table 2. ' + name + ' accuracy=30%.', right = 'Another experiment. Other accuracy=35%.';
    const quiz = 'Is “accuracy=30%” correct?';
    const input = page([left, right, quiz, first.before].join('\n\n'));
    const next = left.replace(name, 'Model'), independent = right.replace('Other', 'New' + name);
    const edits = [edit(left, next), edit(right, independent), edit(quiz, quiz.replace('30', '35')), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: [next, independent, quiz, first.after].join('\n\n'), accepted: 3, rejected: 1,
    });
  });

  it.each([
    'GPT-4', 'GPT-3.5', 'ResNet-50', 'SST-2', 'BERT-base-2', 'T5-v1.1', 'Model 2.0', 'GPT‑4',
    'Llama 3', 'LLaMA 3', 'Claude 3', 'Gemini 2', 'GPT 4', 'gpt 4', 'GPT 3.5', 'ResNet 50', 'T5 2', 'DeepSeek V3.1',
    '模型 2.0', 'BERT.v2.1', 'GPT-4 [2]', 'gpt-4', 'ViT-B/16', 'ResNet_50', 'Llama 3.1',
  ])('带编号的名称 %s 不给后面的指标添加系数', name => {
    for (const q of ['F1=30%', 'F0.5=30%', 'P@10=30%', 'R²=30%', 'F-score=30%', 'Recall@10=30%']) {
      const reading = q.replace('30', '35'), left = 'See Table 2. ' + name + ' ' + q + '.';
      const question = '> [!quiz] Review\n> Is the result for ' + name + ' “' + q + '”?\n>\n> ---\n>\n> Yes.';
      const right = 'Other ' + reading + '.';
      const input = page([left, right, question, first.before].join('\n\n'));
      for (const edits of [
        [edit(left, left.replace(q, reading))],
        [edit(left, left.replace(name, 'Other')), edit(right, right.replace('Other', name))],
      ]) {
        const count = edits.length;
        expect(applyVerificationEdits(input, edits, 'self').content).toContain(name + ' ' + reading);
        const all = [...edits, edit(question, question.replace(q, reading)), first];
        for (const order of [all, [...all].reverse()]) {
          expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
            content: input.content.replace(first.before, first.after), accepted: 1, rejected: count + 1,
          });
        }
      }
    }
  });

  it.each([
    'GPT-4（2024）', 'GPT-3.5 (2024)', 'Llama 3.1（v1.0）', 'gpt-4 (v1.0)', '模型 2.0（2024）',
    'ViT-B/16（2024）', 'XLM-R (2024)', 'ResNet-50 [1]（2024）', 'A[1] (v1.0)', 'A（2024）',
    'GPT-4 (2024) [1]', 'Llama 3 [1], [2]（2024）', 'Llama 3 (2024) (v1.0)',
  ])('型号和括注 %s 后的完整指标并非括号外的因子', name => {
    for (const q of ['准确率=30%', '得分≥30 分', 'F1=30%', 'P@10=30%']) for (const gap of ['', ' ']) {
      const body = name + gap + q + '。', next = body.replace('30', '35');
      const quiz = '> [!quiz] 自测\n> ' + name + '的“' + q + '”是否正确？\n>\n> ---\n>\n> 是。';
      const input = page([body, quiz, first.before].join('\n\n'));
      const change = edit(body, next), quote = edit(quiz, quiz.replace('30', '35'));
      expect(applyVerificationEdits(input, [change], 'self').content).toContain(next);
      expect(() => applyVerificationEdits(input, [quote], 'self')).toThrow(/verbatim/);
      for (const order of [[change, quote, first], [first, quote, change]]) {
        expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
          content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
        });
      }
    }
  });

  it.each(['2 × (2024)', 'sin (2024)', 'GPT - 4 (2024)', 'Llama 3 × (2024)', 'GPT-4 (2)', 'Llama 3 (x+1)'])(
    '完整指标前的 %s 仍然参与计算', term => {
      for (const q of ['准确率=30%', 'F1=30%']) {
        const body = term + ' ' + q + '。', next = body.replace('30', '35');
        const question = '题目说“' + q + '”。';
        const input = page([body, question, first.before].join('\n\n'));
        const all = [edit(body, next), edit(question, question.replace('30', '35')), first];
        expect(applyIndependentVerificationEdits(input, all, 'self')).toMatchObject({
          content: [next, question, first.after].join('\n\n'), accepted: 2, rejected: 1,
        });
      }
    },
  );

  it('识别 Markdown 链接可见词界，A[1](v1.0)F1 显示为连续名称 A1F1', () => {
    const question = '题目说“F1=30%”。';
    for (const body of ['A[1](v1.0)F1=30%。', 'A1F1=30%。']) {
      const input = page([body, question, first.before].join('\n\n'));
      const next = body.replace('30', '35');
      const all = [edit(body, next), edit(question, question.replace('30', '35')), first];
      expect(applyIndependentVerificationEdits(input, all, 'self')).toMatchObject({
        content: [next, question, first.after].join('\n\n'), accepted: 2, rejected: 1,
      });
    }
  });

  it.each(['/', '／', '∕', '⁄'])('用 %s 并列完整读数时，分别核对左侧和右侧的引语', slash => {
    for (const [claim, other] of [
      ['准确率为 30%', '召回率为 40%'], ['甲组准确率为 30%', '乙组准确率为 40%'],
      ['准确率=30%', '召回率=40%'], ['F1=30%', 'F2=40%'], ['温度为 30 ℃', '湿度为 40%'],
      ['得分=30 分', '时间为 40 秒'], ['F1=30%', '甲组 [1, p. 2] 耗时为 40 s'],
    ]) {
      const quiz = '> [!quiz] 自测\n> “' + claim + '”正确吗？\n>\n> ---\n>\n> 是。';
      const quote = edit(quiz, quiz.replace('30', '35'));
      for (const lead of [true, false]) {
        const gap = ' ' + slash + ' ';
        const body = (lead ? claim + gap + other : other + gap + claim) + '。';
        const input = page([body, quiz, first.before].join('\n\n'));
        expect(() => applyVerificationEdits(input, [quote], 'self')).toThrow(/verbatim/);
        for (const part of [body, lead ? claim + gap : gap + claim]) {
          const change = edit(part, part.replace('30', '35'));
          expect(applyVerificationEdits(input, [change], 'self').content).toContain(body.replace('30', '35'));
          for (const order of [[change, quote, first], [first, quote, change]]) {
            expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
              content: [body, quiz, first.after].join('\n\n'), accepted: 1, rejected: 2,
            });
          }
        }
        const next = body.replace('40', '45');
        expect(applyIndependentVerificationEdits(input, [edit(body, next), quote, first], 'self')).toMatchObject({
          content: [next, quiz, first.after].join('\n\n'), accepted: 2, rejected: 1,
        });
      }
    }
  });

  it.each([
    ['速度低于 30 km', 'h'], ['用量低于 30 mg', 'kg'], ['费用为 30 元', '人'],
    ['读数为 30 kg', 'm³'], ['x=30', 'y'], ['x=30', '2'], ['x=30', '(x+1)'],
  ])('独立读数不能越过分母 %s/%s 回到分子', (claim, denominator) => {
    const question = '题目说“' + claim + '”。';
    const quote = edit(question, question.replace('30', '35'));
    for (const sep of [' / ', '、', ' 和 ', '，']) for (const peer of [claim.replace('30', '40'), '召回率为 40%']) {
      const body = claim + '/' + denominator + sep + peer + '。';
      const input = page([body, question, first.before].join('\n\n'));
      const next = body.replace('30', '35');
      expect(applyIndependentVerificationEdits(input, [edit(body, next), quote, first], 'self')).toMatchObject({
        content: [next, question, first.after].join('\n\n'), accepted: 2, rejected: 1,
      });
    }
  });

  it.each([
    ['不到 30 分', '不到 30 分 / 召回率为 40%', true],
    ['30 人缺考', '30 人缺考 / 40 人迟到', true],
    ['高为 30 米', '高为 30 米 / 宽为 40 米', true],
    ['召回率为 30%', '召回率为 30% / 不到 40 分', true],
    ['P=30%', 'P=30% / R=40%', true],
    ['A: 准确率为 30%', 'A: 准确率为 30% / B: 召回率为 40%', true],
    ['F1=30%', 'F1=30% / B: F2=35%', true],
    ['x=30', '原式为 x=30 / 2x=2', false],
    ['y=30', '原式为 y=30／2y=2', false],
    ['x=30', '原式为 x=30 / ab=2', false],
  ] as const)('斜线后的独立名称与算式中的因子分开判断 %s 与 %s', (claim, text, linked) => {
    const question = '题目说“' + claim + '”。';
    const body = text + '。', next = body.replace('30', '35');
    const input = page([body, question, first.before].join('\n\n'));
    const edits = [edit(body, next), edit(question, question.replace('30', '35')), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: [linked ? body : next, question, first.after].join('\n\n'),
      accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
    });
  });

  it.each([
    '本轮实验耗时 40 秒', '召回率提高了 40%', '第 3 组有 40 人', 'The experiment took 40 seconds',
    '甲班共有 40 人', '样本占总数的 40%', '每批收集了 40 个样本', 'Recall increased by 40%',
  ])('斜线两侧的完整陈述可以直接使用计量或变化谓语 %s', other => {
    for (const [q, slash] of [['准确率为 30%', ' / '], ['准确率=30%', '／'], ['F1=30%', ' ∕ '], ['平均分=30 分', '⁄']]) {
      const quiz = '> [!quiz] 自测\n> “' + q + '”正确吗？\n>\n> ---\n>\n> 是。';
      const quote = edit(quiz, quiz.replace('30', '35'));
      for (const lead of [true, false]) {
        const body = (lead ? q + slash + other : other + slash + q) + '。';
        const input = page([body, quiz, first.before].join('\n\n'));
        expect(() => applyVerificationEdits(input, [quote], 'self')).toThrow(/verbatim/);
        const part = lead ? q + slash : slash + q;
        const change = edit(part, part.replace('30', '35'));
        expect(applyVerificationEdits(input, [change], 'self').content).toContain(body.replace('30', '35'));
        for (const order of [[change, quote, first], [first, quote, change]]) {
          expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
            content: [body, quiz, first.after].join('\n\n'), accepted: 1, rejected: 2,
          });
        }
        const next = body.replace('40', '45');
        expect(applyIndependentVerificationEdits(input, [edit(body, next), quote, first], 'self')).toMatchObject({
          content: [next, quiz, first.after].join('\n\n'), accepted: 2, rejected: 1,
        });
      }
    }
  });

  it.each([
    ['速度低于 30 km', 'h'], ['用量低于 30 mg', 'kg'], ['费用为 30 元', '人'],
    ['读数为 30 kg', 'm³'], ['输送量为 30 吨', '小时'], ['用量为 30 mg', '(kg·d)'], ['租金为 30 元', '（人·天）'],
  ])('单位 %s/%s 后的谓语不会把分子变成独立读数', (q, denominator) => {
    const question = '题目说“' + q + '”。';
    for (const tail of ['时实验耗时 40 秒', '后召回率提高了 40%', '时召回率为 40%', '，第 3 组有 40 人',
      ' / The experiment took 40 seconds', ' and the experiment took 40 seconds']) {
      const body = q + '/' + denominator + tail + '。';
      const input = page([body, question, first.before].join('\n\n'));
      const next = body.replace('30', '35');
      const edits = [edit(body, next), edit(question, question.replace('30', '35')), first];
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: [next, question, first.after].join('\n\n'), accepted: 2, rejected: 1,
      });
    }
  });

  it.each([
    ['Group A has 30 items', true], ['Model A took 30 seconds', true], ['A recorded 30 runs', true],
    ['Group B has 30 items', true], ['A pack 30', false], ['a pack 30', false], ['A report 30', false],
    ['a group of 30 students', false], ['the last 30 days', false],
  ] as const)('计量谓语前区分字母组名和英文冠词 %s', (q, linked) => {
    for (const [claim, body] of [[q, q + '。'], ['准确率为 30%', '准确率为 30% / ' + q.replace('30', '40') + '。']]) {
      const question = '题目说“' + claim + '”。';
      const input = page([body, question, first.before].join('\n\n'));
      const next = body.replace('30', '35');
      const change = edit(body, next), quote = edit(question, question.replace('30', '35'));
      expect(applyVerificationEdits(input, [change], 'self').content).toContain(next);
      expect(() => applyVerificationEdits(input, [quote], 'self')).toThrow(/verbatim/);
      expect(applyIndependentVerificationEdits(input, [change, quote, first], 'self')).toMatchObject({
        content: [linked ? body : next, question, first.after].join('\n\n'),
        accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
      });
    }
  });

  it.each([
    '本轮实验耗时 1,200 秒', '第 3 组有 1,200 人', 'The experiment took 1,200 seconds',
    '1,200 人缺考', '本轮实验耗时 40 秒（见表 2）', '第 3 组有 40 人 [2,3]',
    'The experiment took 40 seconds (see Table 2)', 'The experiment (first run) took 40 seconds',
    'The experiment [1, p. 2] took 40 seconds', 'The experiment（首轮）took 40 seconds',
    '本轮实验耗时 40 秒（验证集（见表 2））', '平均分为 40 分 [1, p. 2], [4–6]',
  ])('斜线旁的数字分组、括注或文献不截断独立陈述 %s', other => {
    for (const [q, slash] of [['准确率=30%', ' / '], ['F1=30%', '／']]) {
      const quiz = '> [!quiz] 自测\n> “' + q + '”正确吗？\n>\n> ---\n>\n> 是。';
      const quote = edit(quiz, quiz.replace('30', '35'));
      for (const lead of [true, false]) {
        const body = (lead ? q + slash + other : other + slash + q) + '。';
        const input = page([body, quiz, first.before].join('\n\n'));
        expect(() => applyVerificationEdits(input, [quote], 'self')).toThrow(/verbatim/);
        for (const part of [body, lead ? q + slash : slash + q]) {
          const change = edit(part, part.replace('30', '35'));
          expect(applyVerificationEdits(input, [change], 'self').content).toContain(body.replace('30', '35'));
          for (const order of [[change, quote, first], [first, quote, change]]) {
            expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
              content: [body, quiz, first.after].join('\n\n'), accepted: 1, rejected: 2,
            });
          }
        }
        const next = body.replace('1,200', '1,250').replace('40', '45');
        expect(applyIndependentVerificationEdits(input, [edit(body, next), quote, first], 'self')).toMatchObject({
          content: [next, quiz, first.after].join('\n\n'), accepted: 2, rejected: 1,
        });
      }
    }
  });

  it.each([
    'The experiment [1, p. 2] took 30 seconds', 'The experiment took (only) 30 seconds',
    'The experiment（首轮）took 30 seconds', 'Group A [2] has 30 items',
    '训练耗时（首次）30 秒', '训练耗时 [3] 30 秒',
  ])('计量原话中的说明和文献只在辨认句型时略过 %s', claim => {
    const question = '题目说“' + claim + '”。';
    for (const same of [true, false]) {
      const text = same ? claim : claim.replace(/（.*?）|\(.*?\)|\[.*?\]/u, '');
      const body = text + '。', next = body.replace('30', '35');
      const input = page([body, question, first.before].join('\n\n'));
      const edits = [edit(body, next), edit(question, question.replace('30', '35')), first];
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: [same ? body : next, question, first.after].join('\n\n'),
        accepted: same ? 1 : 2, rejected: same ? 2 : 1,
      });
    }
  });

  it.each([
    '已知 x=2(a+1)', 'x=2*(a+b)', 'a=2*3', 'x=40, 3', '耗时 40 秒，3', '第 3 组有 40 人，(a+b)',
  ])('算式因子和前一分句的谓语不能把分母拆成独立读数 %s', head => {
    const q = 'F1=30%', question = '题目说“' + q + '”。';
    const body = head + ' / ' + q + '。', next = body.replace('30', '35');
    const input = page([body, question, first.before].join('\n\n'));
    const edits = [edit(body, next), edit(question, question.replace('30', '35')), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: [next, question, first.after].join('\n\n'), accepted: 2, rejected: 1,
    });
  });

  it.each([
    'Body prose.\n\n> [!example] 例题\n> Quicksort was invented in 1959.\n\n',
    '上轮成绩=40\n\n', '上轮成绩=40. ', 'The experiment took 40 seconds. ',
  ])('不能从前一块或前一句借用读数 %j', prefix => {
    const q = '准确率=30%', question = '题目说“' + q + '”。';
    for (const term of ['(1,200)', '(x=3)', '（见表 2）', '[1,2]', '3', 'x']) {
      const body = term + ' / ' + q + '。', next = body.replace('30', '35');
      const input = page([prefix + body, question, first.before].join('\n\n'));
      const edits = [edit(body, next), edit(question, question.replace('30', '35')), first];
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: [prefix + next, question, first.after].join('\n\n'), accepted: 2, rejected: 1,
      });
    }
  });

  it.each([
    ['速度低于 30 km', 'h'], ['用量低于 30 mg', 'kg'], ['费用为 30 元', '人'], ['F1=30%', '3'],
  ])('不能借后一句的谓语拆开 %s/%s', (q, term) => {
    const question = '题目说“' + q + '”。';
    for (const suffix of ['. 实验耗时 40 秒。', '. The experiment took 40 seconds.', '。召回率=40%。']) {
      const body = q + '/' + term + suffix, next = body.replace('30', '35');
      const input = page([body, question, first.before].join('\n\n'));
      const edits = [edit(body, next), edit(question, question.replace('30', '35')), first];
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: [next, question, first.after].join('\n\n'), accepted: 2, rejected: 1,
      });
    }
  });

  it.each([
    'F1=40%（BERT-base）', '平均分为 40 (GPT-4)', 'F1=40% (BERT-base [1], pp. 2–3)',
    'F1=40%（BERT-base、SST-2）', '召回率为 40%（ViT-B/16）', '耗时 40 秒（SST-2）',
    'ViT-B/16 准确率为 40%', 'ViT-L/14（2024） F1=40%', 'CLIP ViT-B/32 F1=40%', 'ViT-B/32，F1=40%',
    'A. Smith F1=40%', 'A. B. Smith 准确率为 40%', 'U.S. Model F1=40%',
    '95% 置信区间为 10 至 40 分', '95% 置信区间为 10% 至 40%', '95% CI = 10% to 40%',
  ])('并列陈述中的型号、缩写和置信水平不截断另一项 %s', other => {
    const q = '准确率=30%', quoted = '> 支持“' + q + '”吗？';
    const quiz = '> [!quiz] 复习\n' + quoted + '\n>\n> ---\n>\n> 不能。';
    const quote = edit(quoted, quoted.replace('30', '35'));
    for (const lead of [true, false]) {
      const body = '实测，' + (lead ? q + ' / ' + other : other + ' / ' + q) + '。';
      const input = page([body, quiz, first.before].join('\n\n'));
      expect(() => applyVerificationEdits(input, [quote], 'self')).toThrow(/verbatim/);
      for (const part of [body, lead ? q + ' /' : '/ ' + q]) {
        const change = edit(part, part.replace('30', '35'));
        expect(applyVerificationEdits(input, [change], 'self').content).toContain(body.replace('30', '35'));
        for (const order of [[change, quote, first], [first, quote, change]]) {
          expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
            content: [body, quiz, first.after].join('\n\n'), accepted: 1, rejected: 2,
          });
        }
      }
    }
  });

  it.each([
    ['准确率=30%', '（BERT-base）'], ['F1=30%', ' (ViT-B/16)'], ['平均分=30 分', '（SST-2）'],
    ['准确率=30%', '（BERT-base） （GPT-4）'], ['Accuracy=30%', ' (BERT-base [1, p. 2])'],
    ['ViT-B/16 F1=30%', ''], ['A. Smith F1=30%', ''],
  ])('引语“%s”在斜线前可紧跟出处 %s，另一项仍能单独更正', (q, note) => {
    const question = '原文说“' + q + '”。';
    for (const slash of [' / ', '／', '∕', '⁄']) {
      const body = '实测，' + q + note + slash + '召回率=40%。';
      const input = page([body, question, first.before].join('\n\n'));
      const quote = edit(question, question.replace('30', '35'));
      for (const linked of [true, false]) {
        const next = linked ? body.replace('30', '35') : body.replace('40', '45');
        expect(applyIndependentVerificationEdits(input, [edit(body, next), quote, first], 'self')).toMatchObject({
          content: [linked ? body : next, question, first.after].join('\n\n'),
          accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
        });
      }
    }
  });

  it.each([
    '2(a+b)', '2×(2024)', '2', 'x=2×(BERT-base)', 'x=2(BERT - base)', 'x=2(ViT-B / 16)',
    'x=2(a-b [1])', 'x=2(A-1)', 'x=2(BERT-base+SST-2)',
  ])('型号里的显式运算和原式的分子仍约束分母 %s', term => {
    const q = 'F1=30%', question = '题目说“' + q + '”。';
    const body = '原式为 ' + term + ' / ' + q + '。', next = body.replace('30', '35');
    const input = page([body, question, first.before].join('\n\n'));
    const edits = [edit(body, next), edit(question, question.replace('30', '35')), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: [next, question, first.after].join('\n\n'), accepted: 2, rejected: 1,
    });
  });

  it.each([
    ['总成绩为 30 分', ' + 20 分', '50'], ['总质量为 30 g', ' × 2', '60'], ['总成本=30 元', ' - 10 元', '20'],
    ['总质量为 30 g', ' ÷ 2', '15'], ['x=30', '! + 2', '35'], ['x=30', ' + x', '35'],
    ['x=30', ' (x-2)', '35'], ['x=30', '√2', '35'], ['x=30', '²', '35'], ['准确率=30%', 'x', '35'],
    ['总量为 30 mg', ' per kg', '35'], ['总量为 30 mg', ' kg⁻¹', '35'], ['总量为 30 mg', '·kg', '35'],
    ['总额为 30', ' 元', '35'], ['成本为 30 元', '每人', '35'],
    ['总成绩为 30 分', ' + 期末成绩 20 分', '50'], ['总成绩为 30 分', ' + 奖励分', '50'],
    ['总成绩为 30 分', ' × 系数', '60'], ['总成绩为 30 分', ' - 迟到扣分 5 分', '25'],
    ['总成绩为 30 分', ' * 权重', '15'], ['总质量为 30 g', ' ÷ 份数', '15'],
    ['总价为 30 元', ' + ￥20', '50'], ['总价为 30 元', ' + “运费”', '35'],
    ['总价为 30 元', ' + |差值|', '35'], ['总价为 30 元', ' + 세금 5', '35'],
    ['总价为 30 元', '﹣折扣 5 元', '25'], ['总价为 30 元', '﹢运费', '35'],
    ['总分为 30 分', ' ∙ 权重', '15'], ['总分为 30 分', ' ∔ 加分', '35'],
  ])('完整读数包括右侧的算式或单位 %s%s', (claim, expr, target) => {
    const quiz = '> [!quiz] 自测\n> “' + claim + '”是否正确？\n>\n> ---\n> 是。';
    for (const note of ['', '（见表 2）', ' [1]', ' [1] [2]', '（原料） [1]']) {
      const head = '实测，' + claim + note, base = head + '。', full = head + expr + '。';
      // 原句完整时不能绕开受保护的原话改成算式。原句已有算式时，其中一项可单独勘误。
      for (const [original, next, corrected, linked] of [
        [base, full, target, true], [full, full.replace('30', '35'), '35', false],
      ] as const) {
        const input = page([original, quiz, first.before].join('\n\n'));
        const quote = edit(quiz, quiz.replace('30', corrected));
        // 无括注时取句末标点前的完整算式，避免将 30² 中的底数单独当成完整数字。
        const fragment = linked || note ? head : head + expr;
        const partial = edit(fragment, linked ? head + expr : fragment.replace('30', '35'));
        for (const change of [edit(original, next), partial]) {
          expect(applyVerificationEdits(input, [change], 'self').content).toContain(next);
          const edits = [change, quote, first];
          for (const order of [edits, [...edits].reverse()]) {
            expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
              content: [linked ? original : next, quiz, first.after].join('\n\n'),
              accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
            });
          }
        }
      }
    }
  });

  it.each(['（BERT-base）', ' [1], [2]', ' [1]、[3]', '（见表 2）', ' (ViT-B/16 [1])'])(
    '不能因为 %s 就把分母或复合单位截掉', note => {
      for (const [q, denominator] of [['准确率=30%', '2'], ['速度低于 30 km', 'h'], ['用量低于 30 mg', 'kg']]) {
        const body = q + note + ' / ' + denominator + '，本轮实验耗时 40 秒。', next = body.replace('30', '35');
        const question = '原文说“' + q + '”。';
        const input = page([body, question, first.before].join('\n\n'));
        const edits = [edit(body, next), edit(question, question.replace('30', '35')), first];
        expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
          content: [next, question, first.after].join('\n\n'), accepted: 2, rejected: 1,
        });
      }
    },
  );

  it.each(['2', '2.5', 'A-1', 'sin-2', 'GPT - 4', 'GPT- 4', 'GPT -4', 'GPT−4', 'GPT-4 ×',
    'Let 2', 'If 2', 'Then 2', 'sin 2', 'kg 2', 'x + 2', '原式为 2', 'Compute 2.5', '2 × (2024)',
    'Llama 3 (2)', 'Llama 3 (a+b)', 'Llama 3 × (2024)'])(
    '算式中的 %s 仍是前置因子', prefix => {
      for (const q of ['x=30', 'F1=30%']) {
        const left = prefix + ' ' + q + '.', question = '题目说“' + q + '”。';
        const input = page([left, question, first.before].join('\n\n'));
        const next = left.replace('30', '35');
        const edits = [edit(left, next), edit(question, question.replace('30', '35')), first];
        expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
          content: [next, question, first.after].join('\n\n'), accepted: 2, rejected: 1,
        });
      }
    },
  );

  it.each(['乙组', '高一（2）班', 'GPT-4'])('引语和实测并列时按正文核对 %s 的读数转移', name => {
    const metric = name === 'GPT-4' ? ' F1=30%' : '的温度为 30 ℃';
    const q = name + metric, literal = '记录写“' + q + '”。', report = '实测，' + q + '。';
    const quiz = '> [!quiz] 自测\n> “' + q + '”是否正确？\n>\n> ---\n>\n> 是。';
    const right = '丙组' + metric.replace('30', '35') + '。';
    for (const left of [literal + report, report + literal, literal + literal + report]) {
      const input = page([left, right, quiz, first.before].join('\n\n'));
      for (const part of [left, '实测，' + name]) for (const related of [true, false]) {
        const next = right.replace('丙组', (related ? '' : '新') + name);
        const edits = [edit(part, part.replace('实测，' + name, '实测，丙组')), edit(right, next),
          edit(quiz, quiz.replace('30', '35')), first];
        expect(applyVerificationEdits(input, edits.slice(0, 2), 'self').content).toContain(next);
        for (const order of [edits, [...edits].reverse()]) {
          expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
            content: [left, related ? right : next, quiz, first.after].join('\n\n'),
            accepted: related ? 1 : 2, rejected: related ? 3 : 2,
          });
        }
      }
    }
  });

  it.each([['乙组', '丙组', '的温度为 30 ℃'], ['BERT-base', 'BERT-large', ' accuracy=30%']])(
    '正文和引语都提及 %s 时，独立保留同值改名和只改引语的对照', (a, b, metric) => {
      const q = a + metric, reference = '来源说“' + q + '”。', report = '实测，' + q + '。';
      const quiz = '题目问“' + q + '”是否正确。';
      for (const left of [reference + report, report + reference]) for (const quoteOnly of [true, false]) {
        const revised = quoteOnly ? left.replace(reference, reference.replace('30', '35')) : left.replace(report, report.replace(a, b));
        const right = '另列，' + b + (quoteOnly ? metric.replace('30', '35') : metric) + '。';
        const next = right.replace(b, a);
        const input = page([left, right, quiz, first.before].join('\n\n'));
        const edits = [edit(left, revised), edit(right, next), edit(quiz, quiz.replace('30', '35')), first];
        for (const order of [edits, [...edits].reverse()]) {
          expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
            content: [left, next, quiz, first.after].join('\n\n'), accepted: 2, rejected: 2,
          });
        }
      }
    },
  );

  it.each([
    ['Llama 3 [1, p. 2]', 'Llama 3 [2]', true],
    ['Llama 3 [1]', 'Llama 3', true],
    ['Llama 3', 'Llama 3 [2]', true],
    ['Llama 3 (2024)', 'Llama 3 (2023)', true],
    ['Llama 3 (v1.0)', 'Llama 3 (v1.0)', true],
    ['Llama 3 (v1.0)', 'Llama 3 (v2.0)', false],
    ['BERT[1]', 'BERT[2]', false],
  ] as const)('跨段核对 %s 和 %s 时区分出处、时间和版本号', (leftName, targetName, same) => {
    const left = 'See Table 2. ' + leftName + ' F1=30%.', right = 'Other F1=35%.';
    const question = 'Is “F1=30%” correct?';
    const input = page([left, right, question, first.before].join('\n\n'));
    const changes = [edit(left, left.replace(leftName, 'Other')), edit(right, right.replace('Other', targetName))];
    const next = applyVerificationEdits(input, changes, 'self').content;
    const edits = [...changes, edit(question, question.replace('30', '35')), first];
    for (const order of [edits, [...edits].reverse()]) {
      expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
        content: (same ? input.content : next).replace(first.before, first.after),
        accepted: same ? 1 : 3, rejected: same ? 3 : 1,
      });
    }
  });

  it.each([
    ['Llama 3', ' [1]', ' [2]'], ['甲组', ' [1]', ' [2]'], ['模型甲', ' [1]', ''],
    ['甲组', '', ' [2]'], ['甲组', ' ［1］', ' ［2］'], ['乙班', ' [1, p. 2]', ' [3]'],
    ['Llama 3', ' [1, p. 2]：', ' [3]：'], ['BERT-base', ' [1], pp. 2–3', ' [2]'],
    ['甲组[1]', ' [1], pp. 2–3', ' [2]'], ['甲组', '（见表 2） [1]', ' [2]（实测）'],
    ['甲组', ' (2024) [1]', ' [2] (2023)'], ['GPT-4', ' [1] 的', ' [2] 的'],
    ['高一（2）班', ' [1] [2]', ' [3]'], ['Llama 3 (v1.0)', ' [1]', ' [2]'],
  ])('完整引语和短引语都能识别 %s 的出处 %s', (name, source, other) => {
    for (const metric of ['F1=30%', '得分为 30 分']) {
      const q = name + source + ' ' + metric, reading = metric.replace('30', '35');
      const left = '同一测试集上，' + q + '。', right = '同一测试集上，乙组' + other + ' ' + reading + '。';
      for (const quiz of [
        '> [!quiz] 自测\n> “' + q + '”是否正确？\n>\n> ---\n>\n> 是。',
        '> ' + q + '。', name + '的读数是“' + metric + '”，是否正确？',
      ]) {
        const input = page([left, right, quiz, first.before].join('\n\n'));
        const body = [edit(left, left.replace(name, '乙组')), edit(right, right.replace('乙组', name))];
        expect(applyVerificationEdits(input, body, 'self').content).toContain(name + other + ' ' + reading);
        const all = [...body, edit(quiz, quiz.replace(metric, reading)), first];
        for (const order of [all, [...all].reverse()]) {
          expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
            content: input.content.replace(first.before, first.after), accepted: 1, rejected: 3,
          });
        }
      }
    }
  });

  it.each([
    ['甲组[1]', '甲组[2]', 'F1=35%'], ['甲组', '甲组[2]', 'F1=35%'], ['甲组[1]', '甲组', 'F1=35%'],
    ['甲组', '新甲组', 'F1=35%'], ['Llama 3 (v1.0)', 'Llama 3 (v2.0)', 'F1=35%'],
    ['Llama 3 (v1.0)', 'Llama 3 (v1.0)', 'F1=30%'], ['甲组', '甲组', 'F2=35%'],
  ])('文献变动时保留不同下标、版本、指标与同值读数 %s / %s / %s', (name, target, reading) => {
    const claim = name + ' (2024) [1] F1=30%', left = '原表，' + claim + '。';
    const right = '复测，乙组 [2] (2023) ' + reading + '。', next = right.replace('乙组', target);
    const quiz = '> ' + claim + '。', input = page([left, right, quiz, first.before].join('\n\n'));
    const edits = [edit(left, left.replace(name, '乙组')), edit(right, next), edit(quiz, quiz.replace('30', '35')), first];
    for (const order of [edits, [...edits].reverse()]) {
      expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
        content: [left, next, quiz, first.after].join('\n\n'), accepted: 2, rejected: 2,
      });
    }
  });

  it.each([
    ...transferReadings, ['F1=30%', 'F1=35%', true], ['温度为 30 ℃', '温度约为 35 ℃', true],
  ] as const)('同段换名时按完整对象和指标区分“%s”和“%s”', (claim, other, related) => {
    const question = '题目说“' + claim + '”。';
    const quote = edit(question, question.replace('3', '4'));
    for (const [a, b, left, right, sep] of [
      ['乙组', '丙组', '的', '的', '。'], ['乙组', '丙组', ' [1] ', ' [2] ', '。'],
      ['甲组', '乙组', ' [1]、[2] ', ' [3] ', '，'], ['第1组', '第2组', '的', '的', '而'],
      ['Llama 3', 'Llama 4', ' [1], [2] ', ' [3] ', ' / '], ['Llama 4', 'Llama 3', ' [3] ', ' [1], [2] ', ' / '],
      ['甲组[1]', '甲组[2]', ' ', ' ', '；'],
    ]) {
      const body = (x: string, y: string) => x + left + claim + sep + y + right + other + '。';
      const source = body(a, b), input = page([source, question, first.before].join('\n\n'));
      for (const target of [a, '新' + a]) {
        const next = body(b, target), linked = related && target === a;
        for (const changes of [[edit(source, next)], [edit(a + left, b + left), edit(b + right, target + right)]]) {
          expect(applyVerificationEdits(input, changes, 'self').content).toContain(next);
          const all = [...changes, quote, first];
          for (const order of [all, [...all].reverse()]) {
            expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
              content: [linked ? source : next, question, first.after].join('\n\n'),
              accepted: linked ? 1 : changes.length + 1, rejected: linked ? changes.length + 1 : 1,
            });
          }
        }
      }
    }
  });

  it.each([
    ['甲组', ' [1], [2]', ' [3]'], ['甲组', ' [1]、[2]', ' [3]'], ['甲组', ' [1]', ' [2]，[3]'],
    ['甲组[1]', ' ［1］，［2］', ' ［3］'], ['Llama 3', ' [1, p. 2]、[2]', ' [3], [4]'],
    ['乙班', ' [1]; [2]', ' [3]'], ['BERT-base', ' [1]–[2]', ' [3]'],
  ])('同段及跨段互换 %s 时保留整串出处 %s 的边界', (name, refs, other) => {
    const metric = 'F1=30%', full = name + refs + ' ' + metric;
    const left = '同一测试集上，' + full + '。', right = '同一测试集上，乙组' + other + ' F1=35%。';
    const changes = [edit(left, left.replace(name, '乙组')), edit(right, right.replace('乙组', name))];
    for (const gap of ['', '\n\n']) for (const claim of [metric, full]) {
      const quiz = '> [!quiz] 自测\n> 读数为“' + claim + '”吗？\n>\n> ---\n>\n> 是。';
      const input = page([left + gap + right, quiz, first.before].join('\n\n'));
      expect(applyVerificationEdits(input, changes, 'self').content).toContain(name + other + ' F1=35%');
      const all = [...changes, edit(quiz, quiz.replace('30', '35')), first];
      for (const order of [all, [...all].reverse()]) {
        expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
          content: input.content.replace(first.before, first.after), accepted: 1, rejected: 3,
        });
      }
    }
  });

  it.each([
    ['A', 'B', 'Accuracy'], ['A', 'B', 'AUC'], ['R', 'S', 'Recall@10'], ['BERT', 'Other', 'BERTScore'],
    ['R', 'S', 'MRR'], ['X', 'Y', 'ScoreX'], ['甲组', '乙组', '甲组内准确率'], ['Model', 'Other', 'Model Score'],
    ['C', 'B', 'Accuracy'], ['A', 'B', 'accuracy'],
  ])('换名 %s 和 %s 时不从指标 %s 中间切开', (a, b, metric) => {
    const claim = metric + '=30%', revision = metric + '=35%';
    for (const join of [': ', '的', ' [1], [2] ']) for (const gap of [' ', '\n\n']) {
      const left = a + join + claim + '.', right = b + join + revision + '.';
      const next = b + join + claim + '.', other = a + join + revision + '.';
      const changes = [edit(left, next), edit(right, other)];
      for (const q of [claim, a + join + claim]) {
        const quiz = '> [!quiz] 自测\n> ' + a + ' 的读数为“' + q + '”吗？\n>\n> ---\n>\n> 是。';
        const input = page([left + gap + right, quiz, first.before].join('\n\n'));
        expect(applyVerificationEdits(input, changes, 'self').content).toContain(next + gap + other);
        const all = [...changes, edit(quiz, quiz.replace(claim, revision)), first];
        for (const order of [all, [...all].reverse()]) {
          expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
            content: input.content.replace(first.before, first.after), accepted: 1, rejected: 3,
          });
        }
      }
    }
  });

  it.each(['A', 'BERT', '甲组'])('给 %s 补录读数时区分原主语、相似名称和另一指标', name => {
    const metric = name + 'Score', q = metric + '=30%', join = ' [1], [2] ';
    const original = name + join + q + '。', other = '乙组' + join + q + '。';
    const question = '题目说“' + q + '”。';
    const quote = edit(question, question.replace('30', '35'));
    for (const body of [original, original + original, original + other]) {
      const input = page([body, question, first.before].join('\n\n'));
      for (const [label, measure, linked] of [
        [name, metric, true], [name, metric + 'X', false], [name + name, metric, false],
        ['新' + name, metric, false], ['乙组', metric, body.includes(other)],
      ] as const) {
        const row = label + join + measure + '=35%。';
        for (const next of [body + row, row + body]) {
          const patch = edit(body, next);
          expect(applyVerificationEdits(input, [patch], 'self').content).toContain(next);
          expect(applyIndependentVerificationEdits(input, [patch, quote, first], 'self')).toMatchObject({
            content: [linked ? body : next, question, first.after].join('\n\n'),
            accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
          });
        }
      }
    }
  });

  it.each(['F1=30%', 'P@10=30%', 'R²=30%'])('大写组名和百分比指标 %s 分开写，算式仍保留前置因子', claim => {
    const question = '题目说“' + claim + '”。';
    for (const prefix of ['A', 'F', 'Let A', '2 × A', 'A ×', 'A-1', 'f(A)']) {
      const body = prefix + ' ' + claim + '.', linked = prefix.length === 1;
      const input = page([body, question, first.before].join('\n\n'));
      const next = body.replace('30', '35');
      const all = [edit(body, next), edit(question, question.replace('30', '35')), first];
      expect(applyIndependentVerificationEdits(input, all, 'self')).toMatchObject({
        content: [linked ? body : next, question, first.after].join('\n\n'),
        accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
      });
    }
  });

  it.each([
    ['第 1 组的', '准确率为 30%', '第 2 组的召回率为 35%', false],
    ['第 1 组的', '准确率为 30%', '第 2 组的准确率为 35%', false],
    ['第 1 组的', '准确率为 30%', '第 1 组的准确率上限为 35%', false],
    ['第 1 组的', '准确率为 30%', '第 1 组的准确率为 35%', true],
    ['', 'F1=30%', 'F2=35%', false], ['', 'F1=30%', 'F10=35%', false],
    ['', 'Recall@10=30%', 'Recall@100=35%', false],
    ['A ', 'F1=30%', 'A F2=35%', false], ['A[1] ', 'F1=30%', 'A[1] F1=35%', true],
    ['Llama 3 ', 'F1=30%', 'Llama 4 F1=35%', false], ['Llama 3 ', 'F1=30%', 'Llama 3 F1=35%', true],
    ['高一（1）班的', '温度为 30 ℃', '高一（1）班的温度为 35 ℃', true],
    ['模型 [1], [2] ', 'P@10=30%', '模型 [1], [2] P@10=35%', true],
  ] as const)('编号属于名称时，完整引语和短引语分别核对 %s%s 与 %s', (label, reading, other, linked) => {
    const left = label + reading, right = other + '。', changed = right.replace('35', '40');
    for (const q of new Set([left, reading])) {
      const quiz = '> [!quiz] 自测\n> “' + q + '”吗？\n>\n> ---\n>\n> 是。';
      const quote = edit(quiz, quiz.replace('30', '32'));
      for (const mode of ['窄改', '整段', '追加']) {
        const body = left + '。' + (mode === '追加' ? '' : right), next = left + '。' + changed;
        const input = page([body, quiz, first.before].join('\n\n'));
        const patch = mode === '窄改' ? edit(right, changed) : edit(body, next);
        expect(applyVerificationEdits(input, [patch], 'self').content).toContain(next);
        expect(() => applyVerificationEdits(input, [quote], 'self')).toThrow(/verbatim/);
        for (const order of [[patch, quote, first], [first, quote, patch]]) {
          expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
            content: [linked ? body : next, quiz, first.after].join('\n\n'),
            accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
          });
        }
      }
    }
  });

  it.each([
    ['第 1 组 3 人缺考', '第 2 组 5 人缺考', false], ['第 1 组 3 人缺考', '第 1 组 5 人迟到', false],
    ['第 1 组 3 人缺考', '第 1 组 5 人缺考', true], ['甲班有 3 人参赛', '甲班有 5 人获奖', false],
    ['高一（1）班的温度为 30 ℃', '高一（1）班的温度为 35 ℃', true],
    ['模型 [1], [2] 准确率为 30%', '模型 [1], [2] 准确率为 35%', true],
  ] as const)('带编号的引语按对象和动作核对 %s 与 %s', (claim, other, linked) => {
    const question = '题目说“' + claim + '”。';
    const quote = edit(question, question.replace('3', '4'));
    const body = claim + (claim.includes('30') ? ' / ' : '。') + other + '。';
    const next = body.replace('5', '8');
    const input = page([body, question, first.before].join('\n\n'));
    const patch = edit(body, next);
    expect(applyVerificationEdits(input, [patch], 'self').content).toContain(next);
    expect(applyIndependentVerificationEdits(input, [patch, quote, first], 'self')).toMatchObject({
      content: [linked ? body : next, question, first.after].join('\n\n'),
      accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
    });
  });

  it.each([
    ['本月', '上月'], ['第一轮', '第二轮'], ['2024 年', '2025 年'],
    ['甲组本月', '甲组上月'], ['甲组在本月，', '甲组在上月，'], ['本月，甲组', '上月，甲组'],
  ])('同名读数区分%s和%s', (a, b) => {
    const claim = '得分=30 分', question = '题目说“' + claim + '”。';
    const quote = edit(question, question.replace('30', '35'));
    for (const prefix of [a, b]) for (const gap of ['。', '，', '而', ' / ']) {
      const body = a + claim + gap + prefix + '得分=40 分。';
      const next = body.replace('40', '45');
      const input = page([body, question, first.before].join('\n\n'));
      const patch = edit(body, next), linked = prefix === a;
      expect(applyVerificationEdits(input, [patch], 'self').content).toContain(next);
      expect(applyIndependentVerificationEdits(input, [patch, quote, first], 'self')).toMatchObject({
        content: [linked ? body : next, question, first.after].join('\n\n'),
        accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
      });
    }
  });

  it('“第一轮甲组”仍指甲组，更正乙组出处时保留两个读数', () => {
    const body = '甲组准确率=30%。乙组准确率=30%（见表 2）。';
    const question = '题目说“准确率=30%”。';
    const input = page([body, question, first.before].join('\n\n'));
    const next = '第一轮' + body.replace('见表 2', '见图 3');
    const edits = [edit(body, next), edit(question, question.replace('30', '35')), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: [next, question, first.after].join('\n\n'), accepted: 2, rejected: 1,
    });
  });

  it.each([['不含上限', true], ['见图 4', false]] as const)('同段另有相同原话，仍按原位置核对局部改动 %s', (note, linked) => {
    const claim = '平均分在 30 至 40 分之间';
    const body = '甲组' + claim + '。乙组' + claim + '（见附表）。';
    const question = '题目说“' + claim + '”。';
    const input = page([body, question, first.before].join('\n\n'));
    const edits = [edit('见附表', note), edit(question, question.replace('之间', '之间，不含上限')), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: [linked ? body : body.replace('见附表', note), question, first.after].join('\n\n'),
      accepted: linked ? 1 : 2, rejected: linked ? 2 : 1,
    });
  });

  it.each(['原式为 ', '表达式是 '])('省略乘号时看系数与变量的完整边界 %s', prefix => {
    const question = '题目说“x=30”。', term = '2 x=30';
    for (const already of [false, true]) {
      const text = prefix + (already ? term : 'x=30') + '。';
      const next = prefix + (already ? '2 x=31' : term) + '。';
      const input = page([text, question, first.before].join('\n\n'));
      const quote = edit(question, question.replace('x=30', already ? 'x=35' : term));
      expect(applyIndependentVerificationEdits(input, [edit(text, next), quote, first], 'self')).toMatchObject({
        content: [already ? next : text, question, first.after].join('\n\n'),
        accepted: already ? 2 : 1, rejected: already ? 1 : 2,
      });
    }
  });

  it.each([
    ['误差', '小于 2 ℃', true], ['另看', '图 4', false], ['误差', '见图 4', false],
  ] as const)('同段多条建议共同形成“%s%s”，与一次改完结果一致', (label, value, linked) => {
    const claim = '温度为 30 ℃';
    const question = '题目说“' + claim + '”。';
    const quote = edit(question, question.replace(claim, claim + '（误差小于 2 ℃）'));
    for (const intro of ['', '甲项目，' + claim + '。乙项目，']) {
      const body = intro + claim + '（详见表 2）。';
      const input = page([body, question, first.before].join('\n\n'));
      const prefix = intro ? [edit('甲项目', '第一轮的甲项目'), edit('乙项目', '乙')] : [];
      for (const pieces of [[edit('详见', label), edit('表 2', value)], [edit('详见表 2', label + value)]]) {
        const corrections = [...prefix, ...pieces];
        const next = corrections.reduce((s, e) => s.replace(e.before, e.after), body);
        expect(applyVerificationEdits(input, corrections, 'self').content).toContain(next);
        const edits = [corrections[0], quote, ...corrections.slice(1), first];
        for (const order of [edits, [...edits].reverse(), [first, ...corrections.slice(1), quote, corrections[0]]]) {
          expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
            content: [linked ? body : next, question, first.after].join('\n\n'),
            accepted: linked ? 1 : corrections.length + 1, rejected: linked ? corrections.length + 1 : 1,
          });
        }
      }
    }
  });

  it('合稿沿用实际写入的去重结果，不把原有后缀算成第二处改动', () => {
    const claim = '温度为 30 ℃', body = '实测说明，' + claim + '（见表 2）。';
    const question = '题目说“' + claim + '”。';
    const input = page([body, question, first.before].join('\n\n'));
    const edits = [edit('实测', '实测说明'), edit('表 2', '附表 3'), edit(question, question.replace('30', '32')), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: [body.replace('表 2', '附表 3'), question, first.after].join('\n\n'),
      accepted: 2, rejected: 2,
    });
  });

  it.each([0, 50, 99])('同一建议命中重复原话，仍保留原文（修改位置索引 %i）', index => {
    const claim = '温度低于 30 ℃', sentence = '本次要求：' + claim + '。';
    const text = sentence.repeat(100), question = '题目说“' + claim + '”。';
    const changed = sentence.repeat(index) + sentence.replace('30', '40') + sentence.repeat(99 - index);
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [edit(text, changed), edit(question, question.replace('30', '40')), first];
    expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(changed);
    for (const order of [edits, [...edits].reverse()]) {
      expect(applyIndependentVerificationEdits(input, order, 'self')).toMatchObject({
        content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
      });
    }
  });

  it.each(['达标线低于 30 分', '达标线低于 **30** 分'])('同一建议改动两端，保留中间的 “%s”', claim => {
    const text = '一班按' + claim + '的规则，录取 10 名学生。';
    const body = edit(text, text.replace('一班', '二班').replace('10', '11'));
    const question = '规则为“达标线低于 30 分”。';
    const quoted = edit(question, question.replace('30', '35'));
    const input = page([text, question, first.before].join('\n\n'));
    const expected = input.content.replace(text, body.after).replace(first.before, first.after);
    expect(applyVerificationEdits(input, [body, first], 'self').content).toBe(expected);
    expect(applyIndependentVerificationEdits(input, [body, quoted, first], 'self')).toMatchObject({
      content: expected, accepted: 2, rejected: 1,
    });
  });

  it.each(['。', '才能入选。'])('原处改了断言，不能用移到其他规则中的同一句来解除关联 %s', end => {
    const text = '一班按达标线低于 30 分的规则，录取 10 名学生。';
    const body = edit(text, '二班按达标线低于 35 分的规则，录取 11 名学生。另一组仍要求达标线低于 30 分' + end);
    const question = '规则为“达标线低于 30 分”。';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [body, edit(question, question.replace('30', '35')), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
    });
  });

  it.each([
    ['但达标线低于 30 分的班级共有 10 个。', '达标线低于 30 分的班级共有 11 个。'],
    ['一班按达标线低于 30 分的规则，录取 10 名。', '二班按达标线低于 **30** 分的规则，录取 11 名。'],
    ['一班按达标线低于 **30** 分的规则，录取 10 名。', '二班按达标线低于30分的规则，录取 11 名。'],
    ['达标线低于 30 分的班级共有 10 个。', '但达标线低于 30 分的班级共有 11 个。'],
    ['规则为达标线低于 30 分。', '规则为达标线低于 30 分（见表 2）。'],
    ['要求达标线低于 30 分。', '要求达标线低于 30 分（误差见表 2）。'],
    ['要求达标线低于 30 分。', '要求达标线低于 30 分（不含其他项目）。'],
    ['要求达标线低于 30 分。', '要求达标线低于 30 分（第 2 轮，误差见表 2）。'],
    ['要求达标线低于 30 分。', '要求达标线低于 30 分，录取 10 名。'],
    ['达标线低于 30 分。', '但达标线低于 30 分。'],
    ['达标线低于 30 分。', '另有十人报名，达标线低于 30 分。'],
    ['达标线低于 30 分。', '本期；达标线低于 30 分。'],
    ['本期，达标线低于 30 分。', '达标线低于 30 分。'],
    ['甲班达标线低于 30 分。', '乙班达标线低于 35 分，甲班达标线低于 30 分。'],
    ['甲班达标线低于 30 分。', '另有十人报名，本次甲班达标线低于 30 分。'],
    ['甲班达标线低于 30 分。', '另有十人报名，甲班的达标线低于 30 分。'],
    ['原来有 300 人，达标线低于 30 分的共有 10 人。', '达标线低于 30 分的共有 11 人。'],
    ['甲班达标线低于 30 分。', '本次甲班达标线低于 30 分，乙班达标线低于 35 分。'],
    ['达标线低于 30 分。', '本次另有十人申请。达标线低于 30 分。'],
    ['按上期数据。达标线低于 30 分。', '按上期数据。另有十人申请。达标线低于 30 分。'],
    ['要求达标线低于 30 分。', '要求达标线低于 30 分。另录取 10 名。'],
    ['规则为达标线低于 30 分。', '本期规定达标线低于 30 分。'],
    ['原来有 300 人，达标线低于 30 分的共有 10 人。', '这次有 1,200 人，达标线低于 30 分的共有 120 人。'],
  ])('保留原位置的断言仍能独立修改相邻语境 %s', (text, after) => {
    const question = '规则为“达标线低于 30 分”。';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [edit(text, after), edit(question, question.replace('30', '35')), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(text, after).replace(first.before, first.after), accepted: 2, rejected: 1,
    });
  });

  it.each([
    ['按旧规定，甲班达标线低于 30 分。', '甲班达标线低于 35 分，乙班达标线低于 30 分。'],
    ['原规定如下。甲班达标线低于 30 分。', '甲班达标线低于 35 分。乙班达标线低于 30 分。'],
    ['甲班达标线低于 30 分。', '甲班达标线低于 35 分（乙班达标线低于 30 分）。'],
    ['甲班达标线低于 30 分。', '乙班达标线低于 30 分，甲班达标线低于 35 分。'],
    ['甲班达标线低于 30 分。', '乙班达标线低于 30 分，甲班达标线不应再超过 30 分。'],
    ['甲班达标线低于 30 分。', '甲班达标线低于 35 分而乙班达标线低于 30 分。'],
    ['甲班达标线低于 30 分。', '甲班达标线低于 35 分但乙班达标线低于 30 分。'],
  ])('即使分句序号相同，另一班的副本也不能代替原来的读数 %s', (text, after) => {
    const question = '题目说“达标线低于 30 分”。';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [edit(text, after), edit(question, question.replace('30', '35')), first];
    expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
    });
  });

  it.each([
    ['上次，甲班相差不到 3 分。', '甲班相差不超过 3 分，乙班相差不到 3 分。'],
    ['甲班相差不到 3 分。', '乙班相差不到 3 分，甲班相差不超过 3 分。'],
    ['甲班相差不到 3 分。', '乙班相差不到 3 分，甲班相差超过 3 分。'],
    ['甲班相差不到 3 分。', '乙班相差不到 3 分，甲班相差至少 4 分。'],
    ['甲班相差不到 3 分。', '乙班相差不到 3 分，甲班相差不准超过 3 分。'],
    ['甲班相差不到 3 分。', '乙班相差不到 3 分，甲班相差 4 分。'],
    ['甲班相差不到 3 分。', '乙班相差不到 3 分，甲班相差大于等于 3 分。'],
  ])('另一对象的副本不能掩盖比较条件的变化 %s', (text, after) => {
    const question = '题目说“相差不到 3 分”。';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [edit(text, after), edit(question, question.replace('不到', '不超过')), first];
    expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
    });
  });

  it.each([
    ['exceed 30 points', 'Candidates must exceed 30 points to pass.', 'Candidates must', 'Candidates must not'],
    ['exceed 30 points', 'The scores exceed 30 points.', 'The scores', 'The scores never'],
    ['exceed 30 points', 'The scores exceed 30 points.', 'The scores', 'The scores cannot'],
    ['exceed 30 points', 'The scores exceed 30 points.', 'The scores', 'The scores cannot ever'],
    ['exceed 30 points', 'The scores exceed 30 points.', 'The scores', "The scores don't"],
    ['超过 30%', '误差超过 30%。', '误差', '误差没有再'],
    ['超过 30%', '比率超过 30%。', '比率', '比率不需要'],
    ['exceed 30 points', 'Candidates must **exceed 30 points**.', 'Candidates must', 'Candidates must not'],
    ['below 30', 'The speed is below 30 as shown.', 'as shown.', 'km/h as shown.'],
    ['below 30', 'The speed is below 30\u00a0as shown.', 'as shown.', 'km/h as shown.'],
    ['below 30', 'The speed is **below 30** as shown.', 'as shown.', 'km/h as shown.'],
  ])('仅选相邻原文时也要跨词间空白核对新增否定或单位 %s %s', (claim, text, before, after) => {
    const question = '题目说“' + claim + '”。';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [edit(before, after), edit(question, question.replace('30', '35')), first];
    for (const stage of ['self', 'triage'] as const) {
      expect(applyVerificationEdits(input, [edits[0]], stage).content).toContain(after);
      expect(applyIndependentVerificationEdits(input, edits, stage)).toMatchObject({
        content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
      });
    }
  });

  it.each([
    ['限额低于 30 元', '/人'],
    ['限额低于 30 元', '/（人·天）'],
    ['限额低于 30 元', '/(人·天)'],
    ['限额低于 30 元', '／人'],
    ['限额低于 30 元', '每人'],
    ['用量低于 30 mg', '/kg'],
    ['用量低于 30 mg', ' kg⁻¹'],
    ['功率低于 30 W', ' h'],
    ['功率低于 30 kW', ' h'],
    ['功率低于 30 MW', ' h'],
    ['排放低于 30 g', ' km⁻¹'],
    ['总量低于 30 千瓦', '小时'],
    ['功耗低于 30 瓦', '小时'],
    ['速度低于 30 m', ' s⁻¹'],
    ['速度低于 30 m', ' s^−1'],
    ['用量低于 30 mg', ' per day'],
    ['功率低于 30', '瓦特'], ['电压低于 30', '伏特'], ['频率低于 30', '赫兹'],
    ['音量低于 30', '分贝'], ['费用低于 30', '澳元'], ['电流低于 30', '安培'],
    ['电阻低于 30', '欧姆'], ['拉力低于 30', '牛顿'], ['温度低于 30', '开尔文'], ['频率低于 30', '千赫兹'],
    ['用量低于 30 mg', ' kg ⁻¹'],
    ['总量不超过 30 万', '工时'], ['用量不超过 30', '工日'], ['工期低于 30 万', '人工时'],
    ['预算不超过 30 万', '澳元'], ['预算不超过 30 亿', '美元'], ['价格低于 30 万', '元'],
    ['总量低于 30 万', '千瓦时'], ['总量低于 30 万千瓦', '时'], ['总量低于 30 万千瓦', '小时'],
    ...['万人', '万人次', '万人时', '万名学生', '万位考生', '万份', '千人', '百万吨', '亿人', '千万名参赛选手',
    ].map(unit => ['不超过 30', ' ' + unit]),
    ['预算不超过 30 万亿', '日元'], ['工时低于 30 万人', '时'], ['频率低于 30 万赫', '兹'],
    ['数值低于 30 km', '/h'],
  ])('原稿已含复合单位或修订时补入分母，按完整条件分别判断 %s %s', (claim, extra) => {
    const question = '题目说“' + claim + '”。';
    const example = '乙组' + claim;
    const withUnit = example + extra + '。';
    for (const added of [false, true]) {
      const text = added ? example + '。' : withUnit;
      const after = added ? withUnit : withUnit.replace('30', '35');
      const input = page([text, question, first.before].join('\n\n'));
      const edits = [edit(text, after), edit(question, question.replace('30', '35')), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(text, added ? text : after).replace(first.before, first.after),
        accepted: added ? 1 : 2, rejected: added ? 2 : 1,
      });
    }
  });

  it.each([
    ['报名人数', '人', '才会开班'], ['报名人数', '人', '才有资格'], ['费用', '元', '就能申请'],
    ['实际耗时', '工时', '才可完成'],
  ])('量词后紧接条件时核对完整读数 %s %s %s', (subject, unit, suffix) => {
    const question = '题目说“不超过 30”。';
    for (const add of [true, false]) {
      const old = subject + '不超过 30 ' + (add ? '' : unit) + suffix + '。';
      const next = subject + '不超过 ' + (add ? '30 ' : '35 ') + unit + suffix + '。';
      const input = page([old, question, first.before].join('\n\n'));
      const edits = [edit(old, next), edit(question, question.replace('30', add ? '30 ' + unit : '40')), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(next);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(old, add ? old : next).replace(first.before, first.after),
        accepted: add ? 1 : 2, rejected: add ? 2 : 1,
      });
    }
  });

  it('前置独立分句并更正人数，不影响同一分句里完整保留的原断言', () => {
    const text = '甲班达标线低于 30 分的共有 10 人。';
    const after = '另有十人报名，甲班达标线低于 30 分的共有 11 人。';
    const question = '题目说“甲班达标线低于 30 分”。';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [edit(text, after), edit(question, question.replace('30', '35')), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(text, after).replace(first.before, first.after), accepted: 2, rejected: 1,
    });
  });

  it.each(['-30 ℃', '30 ℉', '31 °C', '负 30 ℃'])('另一个地点的气温不能代替改成 %s 的原读数', revised => {
    const text = '甲地气温低于 30 ℃。';
    const after = '乙地气温低于 30 ℃，甲地气温低于 ' + revised + '。';
    const question = '题目说“气温低于 30 ℃”。';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [edit(text, after), edit(question, question.replace('30 ℃', revised)), first];
    expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
    });
  });

  it.each(['-30 ℃', '30 ℉', '31 °C'])('比较两地时按相邻数字核对主语，原地点改成 %s', revised => {
    const text = '甲地气温低于 30 ℃。';
    const question = '题目说“气温低于 30 ℃”。';
    const input = page([text, question, first.before].join('\n\n'));
    const firstPlace = '甲地气温低于 ' + revised, secondPlace = '乙地气温低于 30 ℃';
    for (const after of [firstPlace + '而' + secondPlace + '。', secondPlace + '而' + firstPlace + '。']) {
      const edits = [edit(text, after), edit(question, question.replace('30 ℃', revised)), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
      });
    }
  });

  it.each([' / ', ' whereas ', '而', '但', '，'])('两个班级的陈述用 %s 相连，保留甲班可单独补入乙班的读数', join => {
    const text = '甲班达标线低于 30 分。';
    const after = '甲班达标线低于 30 分' + join + '乙班达标线低于 35 分。';
    const question = '题目说“达标线低于 30 分”。';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [edit(text, after), edit(question, question.replace('30', '35')), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(text, after).replace(first.before, first.after), accepted: 2, rejected: 1,
    });
  });

  it.each([
    ['气温低于 30 ℃', '气温低于 -30 ℃。旧版误写为气温低于 30 ℃。', true],
    ['气温低于 30 ℃', '气温低于 30 ℉ 而乙地气温低于 30 ℃。', true],
    ['达标线低于 30 分', '达标线不应再超过 30 分。乙班达标线低于 30 分。', true],
    ['气温低于 30 ℃', '乙地气温低于 30 ℃。气温低于 30 ℉。', true],
    ['达标线低于 30 分', '达标线低于 30 分。乙班达标线低于 35 分。', false],
    ['达标线低于 30 分', '乙班达标线低于 35 分。达标线低于 30 分。', false],
    ['气温低于 30 ℃', '气温低于 30 ℃。乙地气温低于 -30 ℃。', false],
    ['30 人中，3 位学生缺考', '乙组30 人中，4 位学生缺考而且本次调整后30 人中，3 位学生缺考。', false],
    ['30 人中，3 位学生缺考', '乙组30 人中，4 位学生缺考而是30 人中，3 位学生缺考。', false],
  ] as const)('没有前文的原句按分句起点核对 %s → %s', (claim, after, changed) => {
    const text = claim + '。', question = '题目说“' + claim + '”。';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [edit(text, after), edit(question, question.replace('30', '35')), first];
    expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(text, changed ? text : after).replace(first.before, first.after),
      accepted: changed ? 1 : 2, rejected: changed ? 2 : 1,
    });
  });

  it.each(['km/h', '℃', '°C', '%', 'mg/kg', 'μm', 'm²', 'kWh'])('单位 %s 前的空格只用于比较断言，不改变严格选区', unit => {
    const question = '题目说“本项低于 30 ' + unit + '”。';
    const a = '此前本项低于 30 ' + unit + '，人数 10 人。', b = a.replace('30 ', '30');
    const adjusted = b.replace('此前', '当前').replace('10', '11');
    for (const [text, after, changed] of [[a, adjusted, false], [b, b.replace('30', '31'), true]] as const) {
      const input = page([text, question, first.before].join('\n\n'));
      const edits = [edit(text, after), edit(question, question.replace('30', '31')), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(text, changed ? text : after).replace(first.before, first.after),
        accepted: changed ? 1 : 2, rejected: changed ? 2 : 1,
      });
    }
  });

  it.each([
    ['达标线低于 30 分', '，乙班达标线低于 40 分', '达标线低于 35 分，乙班达标线低于 30 分', true],
    ['气温低于 30 ℃', '，乙地气温低于 45 ℃', '气温低于 -30 ℃，乙地气温低于 30 ℃', true],
    ['达标线低于 30 分', '', '本次达标线低于 30 分，乙班达标线低于 35 分', false],
    ['超过 30% 即可', '', '超过 30% 即可，乙班超过 50% 即可', false],
    ['超过 30%', '，乙班超过 40%', '超过 30%，乙班不超过 30%', false],
  ] as const)('原句 %s%s 变成 %s 时按断言的原位置和主语核对', (claim, suffix, next, changed) => {
    const text = claim + suffix + '。', after = next + '。', question = '题目说“' + claim + '”。';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [edit(text, after), edit(question, question.replace('30', '35')), first];
    expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(text, changed ? text : after).replace(first.before, first.after),
      accepted: changed ? 1 : 2, rejected: changed ? 2 : 1,
    });
  });

  it.each(['\n\n', '\n\n\n', '\r\n\r\n'])('独立建议在另一段的句首断言之前，不得跨过块边界 %j', gap => {
    const text = '达标线低于 30 分。', question = '题目说“达标线低于 30 分”。';
    const input = page([first.before, text, question].join(gap));
    const quoted = edit(question, question.replace('30', '35'));
    for (const edits of [[first, quoted], [first, edit(text, text.replace('30', '35')), quoted]]) {
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(first.before, first.after), accepted: 1, rejected: edits.length - 1,
      });
    }
  });

  it.each(['与完整模型相差不到 3 分', '达标线低于 30 分', '3 人缺考', '3 人缺考，2 人迟到', '3 人缺考（共 30 人）'])(
    '普通引用与正文中的同一断言共同退回，网页只登记独立建议 %s', claim => {
      const text = '据统计，' + claim + '。', block = '> ' + claim + '。';
      const input = page([text, block, first.before].join('\n\n'));
      const edits = [text, block].map(value => edit(value, value.replace('3', '4'))).concat(first);
      const web = edits.map(({ before }, i) => ({
        excerpt: before, query: '独立查证' + i, reason: '核对', results: [{ url: url + i, title: '勘误', snippet: source }],
      }));
      const cited = edits.map(({ before, after }, i) => ({ before, after, citations: [{ url: url + i, quote: source }] }));
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(edits[0].after);
      expect(() => applyVerificationEdits(input, [edits[1]], 'self')).toThrow(/verbatim/);
      expect(applyIndependentVerificationEdits(input, cited, web)).toMatchObject({
        content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2, cited: [{ url: url + 2 }],
      });
    },
  );

  it.each(['2024 年', '2024 年 12 月 3 日', '2025-01-31 的', '第一轮', '第 2 轮', '本次', '当前', '根据统计，最新', '修订后', '本轮', '此前', '本学期', '新规定中', '此次', '本次调整后', '本次修订后的'])('句首增加“%s”也要核对原处指标', intro => {
    const text = '达标线低于 30 分。', question = '题目说“达标线低于 30 分”。';
    const input = page([text, question, first.before].join('\n\n'));
    for (const changed of [true, false]) {
      const revised = text.replace('30', '35');
      const after = intro + (changed ? revised : text) + '乙班' + (changed ? text : revised);
      const edits = [edit(text, after), edit(question, question.replace('30', '35')), first];
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(text, changed ? text : after).replace(first.before, first.after),
        accepted: changed ? 1 : 2, rejected: changed ? 2 : 1,
      });
    }
  });

  it.each([
    ['## 版本公约', '另有对照。'], ['## 记录', '以下是对照数据。'], ['## 版本公约', '以上是对照数据。'],
    ['## 记录', '以内层为准。'], ['## 说明', '补充说明。'],
  ])('修饰词不能跨过上下段落 %s 与 %s', (before, after) => {
    const statement = '达标线低于 30 分';
    for (const quote of ['> ' + statement + '。', '题目说“' + statement + '”。']) {
      const marked = quote.replace('30', '**30**');
      const input = page([before, statement, after, marked, first.before].join('\n\n'));
      const revision = [edit(statement, statement.replace('30', '35')), edit(marked, marked.replace('30', '35')), first];
      expect(applyVerificationEdits(input, [revision[0]], 'self').content).toContain('35');
      expect(applyIndependentVerificationEdits(input, revision, 'self')).toMatchObject({
        content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
      });
    }
  });

  it.each([['人', '工作日'], ['人', '天'], ['人', '月'], ['千瓦', '时'], ['瓦', '时'], ['人', '次']])(
    '核对 %s 后新增或已经存在的 %s，不能截短单位', (unit, suffix) => {
      const claim = '用量低于 30 ' + unit, short = '乙组' + claim + '。', full = '乙组' + claim + suffix + '。';
      const question = '题目说“' + claim + '”。';
      for (const [text, after, changed] of [[short, full, true], [full, full.replace('30', '35'), false]] as const) {
        const input = page([text, question, first.before].join('\n\n'));
        const edits = [edit(text, after), edit(question, question.replace(claim, changed ? claim + suffix : claim.replace('30', '35'))), first];
        expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
        expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
          content: input.content.replace(text, changed ? text : after).replace(first.before, first.after),
          accepted: changed ? 1 : 2, rejected: changed ? 2 : 1,
        });
      }
    },
  );

  it.each([
    ['3 人缺考，2 人迟到', '4 人缺考，2 人迟到'],
    ['3 人缺考，2 人迟到', '3 人缺考，4 人迟到'],
    ['3 人缺考（共 30 人）', '4 人缺考（共 30 人）'],
    ['30 人中，3 位学生缺考', '30 人中，4 位学生缺考'],
    ['达标线低于 30 分', '达标线低于 35 分'],
    ['与完整模型相差不到 3 分', '与完整模型相差不超过 3 分'],
  ])('对齐多个分句时按完整原话查找 %s', (claim, changed) => {
    const text = claim + '。', question = '题目说“' + claim + '”。';
    const input = page([text, question, first.before].join('\n\n'));
    for (const after of [
      changed + '。旧稿误写为' + text,
      ...['，而', '而', '但', '然而', '而且', '而是'].map(join => '旧稿误写为' + claim + join + '本次调整后' + changed + '。'),
    ]) {
      const edits = [edit(text, after), edit(question, question.replace(claim, changed)), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
      });
    }
  });

  it.each([
    ['本次', '当前'], ['本次调整后', '本轮'], ['此次', '最新修订后'], ['本期', ''],
    ['2024 年', '2025 年'], ['第 1 轮', '第 2 轮'], ['第一轮', '第二轮'],
    ['第一轮统一复测中', '第二轮统一复测中'], ['春季普查中', '秋季普查中'],
  ])('两版的前言从“%s”改成“%s”，核对读数是否仍属于原来的班级', (intro, next) => {
    const claim = '达标线低于 30 分', question = '题目说“' + claim + '”。';
    const other = claim.replace('30', '40');
    const text = intro + '甲班' + claim + '，乙班' + other + '。';
    const input = page([text, question, first.before].join('\n\n'));
    for (const swap of [true, false]) {
      const after = next + '甲班' + (swap ? other : claim) + '，乙班' + (swap ? claim : other.replace('40', '50')) + '。';
      const edits = [edit(text, after), edit(question, question.replace(claim, other)), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(text, swap ? text : after).replace(first.before, first.after),
        accepted: swap ? 1 : 2, rejected: swap ? 2 : 1,
      });
    }
  });

  it.each(['不需要', '没有再', '未能', '不得再'])('句首原话前加“%s”，后文仍有副本也要共同退回', negative => {
    const claim = '超过 30%', text = claim + '。', question = '题目说“' + claim + '”。';
    const input = page([text, question, first.before].join('\n\n'));
    for (const prefix of ['', '本次调整后']) {
      const after = prefix + negative + text + '旧要求为' + text;
      const edits = [edit(text, after), edit(question, question.replace(claim, negative + claim)), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
      });
    }
  });

  it.each(['的任务有 5 项。', '至 40 人时。', '到 40 人时。', '以上。', '以内。'])(
    '人时是完整工时单位，后文为“%s”', tail => {
      const claim = '不超过 30 人', question = '题目说“' + claim + '”。';
      const text = '甲项目耗工' + claim + '时' + tail;
      const input = page([text, question, first.before].join('\n\n'));
      const edits = [edit(text, text.replace('30', '35')), edit(question, question.replace('30', '40')), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(edits[0].after);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(text, edits[0].after).replace(first.before, first.after), accepted: 2, rejected: 1,
      });
    },
  );

  it('人员改为工时，受保护的引文与正文两处都退回', () => {
    const claim = '不超过 30 人', text = '甲项目投入' + claim + '的任务有 5 项。';
    const question = '题目说“' + claim + '”。';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [text, question].map(value => edit(value, value.replace(claim, claim + '时'))).concat(first);
    expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(edits[0].after);
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
    });
  });

  it.each([
    ['甲班（A 组）', '乙班（B 组）'], ['在甲班，', '在乙班，'], ['甲班，', '乙班，'],
    ['甲班，第一轮', '乙班，第一轮'], ['甲班（A组）的', '乙班（B组）的'],
    ['甲班（A组）的本次', '乙班（B组）的本次'], ['甲班（A组）第一轮的', '乙班（B组）第一轮的'],
    ['甲班（A组）本次考试的', '乙班（B组）本次考试的'],
    ['甲班，2024 年 12 月', '乙班，2024 年 12 月'], ['甲班，2024 年的', '乙班，2024 年的'],
    ['甲班（A 组），', '乙班（B 组），'], ['在甲班（1 组），', '在乙班（2 组），'],
    ['甲班（与去年相同）', '乙班（与去年相同）'], ['甲班(1)', '乙班(2)'],
  ])('核对“%s”与“%s”所指的读数，括注或逗号不截短主语', (a, b) => {
    const claim = '达标线低于 30 分', other = '达标线低于 40 分';
    const question = '题目说“' + claim + '”。', text = a + claim + '；' + b + other + '。';
    const input = page([text, question, first.before].join('\n\n'));
    for (const swap of [true, false]) {
      const after = a + (swap ? other : claim) + '；' + b + (swap ? claim : other.replace('40', '50')) + '。';
      const edits = [edit(text, after), edit(question, question.replace(claim, other)), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(text, swap ? text : after).replace(first.before, first.after),
        accepted: swap ? 1 : 2, rejected: swap ? 2 : 1,
      });
    }
  });

  it.each([
    '（A组）', '（第 1 组）', '（实测）', '（A组（上午））', '（A组），', '（第二轮）',
    '（1）', '（A1）', '（A-1）', '（实验组 1）',
    '（第 1、2 组）', '（实验组 1，实测）', '（第 1 至 2 组）', '（见表 1）', '（见附图 2，复测）',
    '（见表 1.2）', '（见表 1、2）', '（见图 2-1）', '（实验组 1、2）', '（图 1-1、1-2）',
  ])(
    '更改主语后的括注 %s 时仍按两班各自的读数判断修改', note => {
      const claim = '达标线低于 30 分', other = '达标线低于 35 分', question = '题目说“' + claim + '”。';
      const text = (a: string, b: string, label: string) => '甲班' + label + a + '；乙班' + b + '。';
      for (const adding of [true, false]) for (const swap of [true, false]) {
        const body = text(claim, other, adding ? '' : note);
        const after = text(swap ? other : claim, swap ? claim : other.replace('35', '40'), adding ? note : '');
        const input = page([body, question, first.before].join('\n\n'));
        const edits = [edit(body, after), edit(question, question.replace(claim, other)), first];
        expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
        expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
          content: input.content.replace(body, swap ? body : after).replace(first.before, first.after),
          accepted: swap ? 1 : 2, rejected: swap ? 2 : 1,
        });
      }
    },
  );

  it.each([
    ['时速低于 30 km/h', '时速低于 30 km / h'],
    ['密度低于 30 kg/m³', '密度低于 30 kg / m³'],
    ['用量低于 30 mg/kg', '用量低于 30 mg/ kg'],
    ['用量低于 30 mg/kg', '用量低于 30 mg /kg'],
    ['用量低于 30 mg/(kg·d)', '用量低于 30 mg / (kg·d)'],
    ['用量低于 30 mg/(kg·d)', '用量低于 30 mg / ( kg · d )'],
    ['用量低于 30 mg/（kg·d）', '用量低于 30 mg / （kg · d）'],
    ['用量低于 30 mg/(kg·h)', '用量低于 30 mg / (kg · h)'],
    ['耗电量低于 30 kWh', '耗电量低于 30 kW h'],
    ['用量低于 30 mg kg⁻¹', '用量低于 30 mg kg ⁻¹'],
    ['速度低于 30 m s^-1', '速度低于 30 m s ^-1'],
    ['用量低于 30 mg·kg⁻¹', '用量低于 30 mg · kg⁻¹'],
  ])('单位连接符两侧的空白不改变完整引语 %s', (plain, spaced) => {
    for (const [quote, value] of [[plain, spaced], [spaced, plain]]) {
      const text = '据统计，' + value + '。', question = '题目说“' + quote + '”。';
      const input = page([text, question, first.before].join('\n\n'));
      const edits = [text, question].map(item => edit(item, item.replace('30', '40'))).concat(first);
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(edits[0].after);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
      });
    }
  });

  it.each([
    ['（第一轮）', '（第二轮）'], ['（2024 年）', '（2025 年）'],
    ['', '在第 2 轮，'], ['第1轮', '，第2轮，'],
    ['，在第1轮，', '在第2轮，'], ['在第 1 轮，', '，在第 2 轮，'],
    ['，', '在第 1 轮'], ['，', '在第 1 轮考试时，'],
    ['在第 1 轮', '在第 2 轮考试中'], ['在第 1 轮考试中', '在第 2 轮'],
    ['在本次考试中', '在下次复测时'], ['，', ''], ['', '，'],
    ['在第 1 轮，', '在第 2 轮，'], ['第 1 轮', '第 2 轮'],
    ['在本次考试中，', '在下次考试中，'], ['在本次考试中', '在下次考试中'],
    ['2024 年春季', '2025 年秋季'], ['于第 1 轮考试时，', '于第 2 轮考试时，'],
    ['，在第 1 轮，', '，在第 1 轮，'], ['，在 2024 年，', '，在 2025 年，'],
    ['（在第 1 轮）', '（在第 2 轮）'], ['，在本次考试中，', '，在下次考试中，'],
    ['（于第 1 轮考试时）的', '（于第 2 轮考试时）的'], ['，第1轮测试，', '，第2轮考试，'],
    ['，本次考试，', '，本次考试，'], ['，第一轮考试，', '，第二轮考试，'],
    ['，本次考试，', '，下次考试，'], ['（本轮复测）的', '（下轮复测）的'],
  ])('同一主语后的修饰从“%s”改到“%s”，按两组原值分别判断', (old, next) => {
    const claim = '达标线低于 30 分', other = '达标线低于 40 分';
    const question = '题目说“' + claim + '”。';
    for (const reverse of [false, true]) for (const swap of [true, false]) {
      const statement = (when: string, a: string, b: string) => reverse
        ? '乙班' + when + b + '而甲班' + when + a + '。'
        : '甲班' + when + a + '；乙班' + when + b + '。';
      const text = statement(old, claim, other);
      const input = page([text, question, first.before].join('\n\n'));
      const after = statement(next, swap ? other : claim, swap ? claim : other.replace('40', '50'));
      const edits = [edit(text, after), edit(question, question.replace(claim, other)), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(text, swap ? text : after).replace(first.before, first.after),
        accepted: swap ? 1 : 2, rejected: swap ? 2 : 1,
      });
    }
  });

  it.each([
    ['达标线低于 30 分', '达标线高于 30 分'], ['总成绩超过 30%', '总成绩不超过 30%'],
    ['超过 30%', '低于 30%'], ['不低于 30 分', '低于 30 分'], ['至少 3 人', '至多 3 人'],
    ['分数 ≥ 30 分', '分数 ≤ 30 分'], ['≥ 30 分', '≤ 30 分'], ['3 人缺考', '4 人缺考'],
  ])('轮次和比较关系同时变动，原话“%s”仍须留在原班级', (claim, other) => {
    for (const [old, next] of [['在第 1 轮考试中', '在第 2 轮考试中'], ['第1轮', ''], ['，', '在本次考试中'], ['', '']]) {
      for (const reverse of [true, false]) for (const swap of [true, false]) {
        const statement = (when: string, a: string, b: string) => reverse
          ? '乙班' + when + b + '而甲班' + when + a + '。'
          : '甲班' + when + a + '；乙班' + when + b + '。';
        const text = statement(old, claim, other);
        const question = '题目说“' + claim + '”。';
        const input = page([text, question, first.before].join('\n\n'));
        const after = statement(next, swap ? other : claim, swap ? claim : other.replace(/[34]/, '5'));
        const edits = [edit(text, after), edit(question, question.replace(claim, other)), first];
        expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
        expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
          content: input.content.replace(text, swap ? text : after).replace(first.before, first.after),
          accepted: swap ? 1 : 2, rejected: swap ? 2 : 1,
        });
      }
    }
  });

  it.each([
    ['地气温', '高于 30 ℃', '高于 30 ℉'], ['地气温', '不高于 30 ℃', '不高于 -30 ℃'],
    ['地气温', '低于 -30 ℃', '低于 30 ℃'], ['地气温', '≥ 30 ℃', '≤ -30 ℉'],
    ['班', '3 人达标', '3 人不达标'], ['班', '3 人缺考', '3 人没有缺考'],
    ['班', '至少 3 人', '至少 3 人次'], ['班', '超过 30 分', '超过 30 分钟'],
  ])('同一对象换轮次后，另一对象的原话不能抵消温标、符号或谓语变化 %s %s %s', (name, claim, other) => {
    for (const reverse of [true, false]) for (const swap of [true, false]) {
      const statement = (round: number, a: string, b: string) => {
        const when = name + '在第 ' + round + ' 轮' + (name === '班' ? '考试中' : '测量中');
        return (reverse ? '乙' + when + b + '而甲' + when + a : '甲' + when + a + '；乙' + when + b) + '。';
      };
      const old = statement(1, claim, other);
      const next = statement(2, swap ? other : claim, swap ? claim : other.replace('3', '4'));
      const question = '题目说“' + claim + '”。';
      const input = page([old, question, first.before].join('\n\n'));
      const edits = [edit(old, next), edit(question, question.replace(claim, other)), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(next);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(old, swap ? old : next).replace(first.before, first.after),
        accepted: swap ? 1 : 2, rejected: swap ? 2 : 1,
      });
    }
  });

  it.each([
    ['3 人达标', '3 人不达标'], ['3 名学生达标', '3 名学生未达标'], ['3 人缺考', '3 人迟到'],
    ['低于 30 ℃', '低于 -30 ℃'], ['≥ 30 ℃', '≤ -30 ℉'], ['至少 3 人', '至少 3 人次'],
  ])('无主语的原话改动后，不能用另一对象的副本抵消 %s', (claim, other) => {
    for (const lead of ['', '本轮']) for (const reverse of [true, false]) for (const swap of [true, false]) {
      const old = lead + claim + '。';
      const a = lead + (swap ? other : claim);
      const b = '乙班' + (swap ? claim : other);
      const next = (reverse ? b + '而' + a : a + '。' + b) + '。';
      const question = '题目说“' + claim + '”。';
      const input = page([old, question, first.before].join('\n\n'));
      const edits = [edit(old, next), edit(question, question.replace(claim, other)), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(next);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(old, swap ? old : next).replace(first.before, first.after),
        accepted: swap ? 1 : 2, rejected: swap ? 2 : 1,
      });
    }
  });

  it.each([
    ['3 人达标', '3 人不达标'], ['至少 3 人', '至少 3 人次'], ['低于 30 ℃', '低于 30 ℉'],
  ])('无主语读数与另有逗号或括注的对象分开核对 %s', (claim, other) => {
    for (const intro of ['', '在第 1 轮中']) for (const owner of ['乙班，', '乙班（第 1 轮）', '乙班，在本轮，', '乙班在第 1 轮中']) {
      for (const swap of [true, false]) {
        const old = intro + claim + '。';
        const next = intro + (swap ? other : claim) + '。' + owner + (swap ? claim : other) + '。';
        const question = '题目说“' + claim + '”。';
        const input = page([old, question, first.before].join('\n\n'));
        const edits = [edit(old, next), edit(question, question.replace(claim, other)), first];
        expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(next);
        expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
          content: input.content.replace(old, swap ? old : next).replace(first.before, first.after),
          accepted: swap ? 1 : 2, rejected: swap ? 2 : 1,
        });
      }
    }
  });

  it.each([
    ['30 人中，3 位学生缺考', '30 人中，4 位学生缺考'],
    ['3 人缺考，2 人迟到', '3 人缺考，4 人迟到'],
    ['3 人缺考（共 30 人）', '3 人缺考（共 40 人）'],
    ['30 人中，3 人达标，2 人获奖', '30 人中，3 人达标，4 人获奖'],
  ])('交换后续读数时不能用另一班的读数抵消原话改动 %s', (claim, other) => {
    const question = '题目说“' + claim + '”。';
    for (const intro of ['本轮，', '在第 1 轮中，', '']) for (const reverse of [false, true]) {
      const statement = (a: string, b: string) => (reverse
        ? '乙班' + b + '而' + intro + a : intro + a + '；乙班' + b) + '。';
      const text = statement(claim, other);
      const input = page([text, question, first.before].join('\n\n'));
      for (const swap of [true, false]) {
        const after = statement(swap ? other : claim, swap ? claim : other.replace('4', '5'));
        const edits = [edit(text, after), edit(question, question.replace(claim, other)), first];
        expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
        expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
          content: input.content.replace(text, swap ? text : after).replace(first.before, first.after),
          accepted: swap ? 1 : 2, rejected: swap ? 2 : 1,
        });
      }
    }
  });

  it.each([
    ['3 人缺考（共 30 人）', '3 人缺考（共 40 人）'],
    ['3 位学生迟到（1 人早退）', '3 位学生迟到（2 人早退）'],
  ])('上一句带轮次和人数括注时，后面的独立读数不继承前一班级 %s', (claim, other) => {
    const question = '题目说“' + claim + '”。';
    for (const swap of [true, false]) {
      const text = '乙班（第 1 轮）' + other + '，本轮，' + claim + '。';
      const after = '乙班（第 1 轮）' + (swap ? claim : other.replace('3', '5')) + '，本轮，' + (swap ? other : claim) + '。';
      const input = page([text, question, first.before].join('\n\n'));
      const edits = [edit(text, after), edit(question, question.replace(claim, other)), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(text, swap ? text : after).replace(first.before, first.after),
        accepted: swap ? 1 : 2, rejected: swap ? 2 : 1,
      });
    }
  });

  it.each([
    ['达标线低于 30 分', '达标线高于 30 分', '达标线高于 50 分'],
    ['30 人中，3 位学生缺考', '30 人中，4 位学生缺考', '30 人中，5 位学生缺考'],
    ['3 人达标', '3 人不达标', '5 人不达标'],
    ['低于 30 ℃', '低于 -30 ℃', '低于 -50 ℃'],
  ])('读数前的轮次或年份不会抹掉另一班的名称 %s', (claim, other, updated) => {
    const question = '题目说“' + claim + '”。';
    const pairs = [
      ...['在第 1 轮中', '2024 年', '在第 2 轮考试中'].map(time => [time + '，', '乙班' + time + '，']),
      ...['高一（2）班', '高一（2）班在第 2 轮中', '2班', '第 2 组', 'B2', '实验组 2', '2 号机组'].map(name => ['', name + '，']),
    ];
    for (const [intro, owner] of pairs) for (const reverse of [true, false]) {
      const statement = (a: string, b: string) => (reverse
        ? owner + b + '而' + a : intro + a + '。' + owner + b) + '。';
      const text = statement(claim, other);
      const input = page([text, question, first.before].join('\n\n'));
      for (const swap of [true, false]) {
        const after = statement(swap ? other : claim, swap ? claim : updated);
        const edits = [edit(text, after), edit(question, question.replace(claim, other)), first];
        expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
        expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
          content: input.content.replace(text, swap ? text : after).replace(first.before, first.after),
          accepted: swap ? 1 : 2, rejected: swap ? 2 : 1,
        });
      }
    }
  });

  it.each([
    ['负载功率低于 30 千瓦', '当负载功率低于 30 千瓦时，设备自动停机。', true],
    ['负载功率低于 30 千瓦', '当负载功率低于 30 千瓦 时，设备自动停机。', true],
    ['负载功率低于 30 千瓦', '当负载功率低于 30 千瓦时设备自动停机。', true],
    ['负载功率低于 30 千瓦', '当负载功率低于 30 千瓦时会自动停机。', true],
    ['耗电量低于 30 千瓦时', '当耗电量低于 30 千瓦时 时电价不变。', true],
    ['低于 30 千瓦', '当耗电量低于 30 千瓦时电价不变。', false],
    ['低于 30 千瓦', '只有额定功率低于 30 千瓦时才可使用。', true],
    ['不超过 30 万千瓦时', '当本月耗电量不超过 30 万千瓦时 时，电价不变。', true],
    ['低于 30 千瓦', '当耗电量低于 30 千瓦时，费用减半。', false],
    ['低于 30 千瓦', '当耗电量低于 30 千瓦时时，费用减半。', false],
    ['低于 30 千瓦时', '当负载功率低于 30 千瓦时，设备自动停机。', false],
    ['低于 30 千瓦时', '当负载功率低于 30 千瓦时设备自动停机。', false],
    ['低于 30 千瓦时', '当日耗电量低于 30 千瓦时，费用减半。', true],
    ['低于 30 人时', '当报名人数低于 30 人时，活动取消。', false],
    ['低于 30 人时', '当总工时低于 30 人时，另行排班。', true],
    ['低于 30 人', '当报名人数低于 30 人时，活动取消。', true],
    ['负载功率低于 30 千瓦时', '当负载功率低于 30 千瓦时，设备自动停机。', true],
    ['低于 30 千瓦', '当负载功率（实测）低于 30 千瓦时，设备自动停机。', true],
    ['低于 3,000 千瓦', '当负载功率（实测）低于 3,000 千瓦时，设备自动停机。', true],
    ['低于 3,000 千瓦时', '当负载功率（实测）低于 3,000 千瓦时，设备自动停机。', false],
    ['低于 3,000 人时', '当总工时（实测）低于 3,000 人时，按天结算。', true],
    ['低于 3,000 人', '当总工时（实测）低于 3,000 人时，按天结算。', false],
    ['低于 30 千瓦时', '当负载功率（实测）低于 30 千瓦时，设备自动停机。', false],
    ['低于 30 人', '当总工时（实测）低于 30 人时，费用减半。', false],
    ['低于 30 人时', '当总工时（实测）低于 30 人时，费用减半。', true],
    ['低于 30 人时', '当总工时（实测，含准备时间）低于 30 人时，费用减半。', true],
    ['报名人数低于 30 人时', '当报名人数低于 30 人时，活动取消。', true],
  ] as const)('功率、电量、人数和工时按各自的完整单位核对条件中的“时” %s %s', (claim, text, shared) => {
    const question = '题目说“' + claim + '”。';
    const input = page([text, question, first.before].join('\n\n'));
    const revise = (value: string) => value.includes('3,000') ? value.replace('3,000', '4,000') : value.replace('30', '35');
    const after = revise(text);
    const edits = [edit(text, after), edit(question, revise(question)), first];
    expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(text, shared ? text : after).replace(first.before, first.after),
      accepted: shared ? 1 : 2, rejected: shared ? 2 : 1,
    });
  });

  it.each(['as before.', 'to pass.'])('英文句号后的旧断言不能替代原句，网页不登记退回的证据 %s', ending => {
    const text = 'Rule A states that scores must exceed 30 points to pass.';
    const after = 'New rule A states that scores must exceed 35 points. Rule B states that scores must exceed 30 points ' + ending;
    const question = 'The question quotes “scores must exceed 30 points”.';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [edit(text, after), edit(question, question.replace('30', '35')), first];
    const web = edits.map(({ before }, i) => ({
      excerpt: before, query: '校验' + i, reason: '核对', results: [{ url: url + i, title: '勘误', snippet: source }],
    }));
    const cited = edits.map(({ before, after }, i) => ({ before, after, citations: [{ url: url + i, quote: source }] }));
    expect(applyIndependentVerificationEdits(input, cited, web)).toMatchObject({
      content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2, cited: [{ url: url + 2 }],
    });
  });

  it.each([
    ['总成绩超过 30% 时通过。', '总成绩不超过 30% 时免试。'],
    ['出勤率超过 30%。', '出勤率不应当超过 30%。'],
    ['费用超过 30%。', '费用不准超过 30%。'],
    ['出勤率超过 30%。', '出勤率不再超过 30%。'],
    ['出勤率超过 30%。', '出勤率不应再超过 30%。'],
    ['出勤率超过 30%。', '出勤率未曾超过 30%。'],
    ['成绩超过 30% 才能通过。', '成绩不应超过 30% 才能通过。'],
    ['成绩超过 30% 才能通过。', '成绩不应该超过 30% 才能通过。'],
    ['成绩超过 30% 才能通过。', '成绩不可以超过 30% 才能通过。'],
    ['原规定，超过 30% 时通过。', '现规定，不超过 30% 时通过。'],
    ['原规定，超过 30% 时通过。', '现规定，未超过 30% 时通过。'],
    ['原规定超过 30% 即可。', '新规定超过 35% 即可。旧规定超过 30% 即可。'],
    ['该班超过 30% 即可。', '该班不超过 30% 即可。另一班超过 30% 即可。'],
    ['该班超过 30% 即可。', '该班低于 30% 即可。另一班超过 30% 即可。'],
    ['该班超过 30% 即可。', '该班低于 30% 即可，另一班超过 30% 即可。'],
    ['甲班，超过 30% 即可。', '乙班，超过 35% 即可。甲组，超过 30% 即可。'],
    ['原规定，超过 30% 时通过。', '现规定，不**超过 30%** 时核对。'],
  ])('保留字面片段仍改变了比较含义，正文和学习辅助一同保留 %s', (text, after) => {
    const question = '题干说“超过 30%”。';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [edit(text, after), edit(question, question.replace('超过', '不超过')), first];
    const expected = { content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2 };
    for (const stage of ['self', 'triage'] as const) {
      expect(applyVerificationEdits(input, [edits[0]], stage).content).toContain(after);
      expect(applyIndependentVerificationEdits(input, edits, stage)).toMatchObject(expected);
    }
    const web = edits.map(({ before }, i) => ({
      excerpt: before, query: '独立核实' + i, reason: '核对', results: [{ url: url + i, title: '勘误', snippet: source }],
    }));
    const cited = edits.map(({ before, after }, i) => ({ before, after, citations: [{ url: url + i, quote: source }] }));
    expect(applyIndependentVerificationEdits(input, cited, web)).toMatchObject({
      ...expected, cited: [{ url: url + 2 }],
    });
  });

  it.each([
    ['超过 30%', '总成绩**超过 30%**。', '总成绩不**超过 30%**。'],
    ['超过 30%', '总成绩 超过 30%。', '总成绩不 超过 30%。'],
    ['考试不超过 30 分', '本次考试不超过 30 分。', '本次考试不超过 30 分钟。'],
    ['比值低于 30', '比值低于 30。', '比值低于 30%。'],
    ['成绩超过 30', '成绩超过 30。', '成绩超过 30 分。'],
    ['车速低于 30', '车速低于 30。', '车速低于 30 km/h。'],
    ['车速低于 30', '车速低于 30。', '车速低于 30\u00a0km/h。'],
    ['车速低于 30', '车速低于 30。', '车速低于 30\u202fkm/h。'],
    ['温度低于 30', '温度低于 30。', '温度低于 30 ℃。'],
    ['温度低于 30', '温度低于 30。', '温度低于 30 °C。'],
  ])('新增单位或越过排版添加否定会改变原话含义 %s', (claim, text, revised) => {
    const question = '题目说“' + claim + '”。';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [edit(text, revised), edit(question, question.replace('30', '35')), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
    });
  });

  it.each([
    ...['-30', '−30', '+30', '＋30', '－30', '− 30', '-30.5', '30'].map(value => {
      const upper = value + ' ℃也算合格';
      return [upper, '甲项目-40 ℃ 至 ' + upper + '。'];
    }),
    ['-30% 也算合格', '甲项目-40% 至 -30% 也算合格。'], ['-30°C 也算合格', '甲项目-40°C to -30°C 也算合格。'],
    ...['km/h', 'mg/kg', 'kg · m', 'kg / h'].map(unit => [
      '30 ' + unit + ' 也算合格', '甲项目 20 ' + unit + ' 至 30 ' + unit + ' 也算合格。',
    ]),
    ['30% 是上限', '原定 20% 至 30% 是上限。'], ['30 人达标', '原定 20 至 30 人达标。'],
    ['30 人达标', '原定 20 人到 30 人达标。'], ['30 分即可通过', '原定 20～30 分即可通过。'],
    ['30 分即可通过', '原定 20 分–30 分即可通过。'], ['30 hours is the limit', '原定 20 to 30 hours is the limit.'],
    ['超过 30%', '另一班不超过 30%。'],
    ['超过 30%', '另一班不应当超过 30%。'],
    ['超过 30%', '另一班不再超过 30%。'],
    ['超过 30%', '费用不准超过 30%。'],
    ['超过 30%', '另一班未曾超过 30%。'],
    ['超过 30%', '误差没有再超过 30%。'],
    ['不超过 30 人', '当前甲项目投入不超过 30 人时的任务有 5 项。'],
    ['不超过 30 人', '甲项目工作量不超过 30 人时，预算不变。'],
    ['不超过 30 人', '实际耗时不超过 30 人时，预算不变。'],
    ['不超过 30 人', '甲项目工作量不超过 30 人时预算不变。'],
    ['超过 30%', '比率不需要超过 30%。'],
    ['exceed 30 points', 'The scores never exceed 30 points.'],
    ['exceed 30 points', 'The scores cannot exceed 30 points.'],
    ['exceed 30 points', 'The scores cannot ever exceed 30 points.'],
    ['exceed 30 points', 'The scores should not ever exceed 30 points.'],
    ['exceed 30 points', 'The scores don’t ever exceed 30 points.'],
    ['exceed 30 points', 'The scores don’t exceed 30 points.'],
    ['温度低于 30', '温度低于 30 ℃。'],
    ['温度低于 30', '温度低于 30 °C。'],
    ['低于 30 分', '另一班不得低于 30 分。'],
    ['exceed 30 points', 'Other classes do not exceed 30 points.'],
    ['$x<30$', '原式为 $x > 30$。'],
    ['$x=30$', '原式为 $y!x=30$。'],
    ['$x=30$', '原式为 $g(x=30)$。'],
    ['$x=130$', '原式为 $x=1 30$。'],
    ['x=130', '原式为 x=1 30。'], ['A B=30', '原式为 AB=30。'],
    ['R²=30', '按原文，R = 30。'], ['f(x)=30', '按原文，f(y) = 30。'],
    ['准确率=30%', '按原文，准确率 > 30%。'], ['准确率=30%', '按原文，准确率 = -30%。'],
    ['次数=130', '按原文，次数 = 1 30。'], ['A B=30', '按原文，AB = 30。'],
    ['误差=30', '按原文，相对误差=30。'], ['损失=30', '按原文，交叉熵损失=30。'],
    ['精确率=30%', '按原文，宏平均精确率 = 30%。'], ['甲班平均分=30', '按原文，乙班平均分 = 30。'],
    ['$x=\\frac{30}{21}$', '原式为 $x=\\frac{30} {2 1}$。'],
    ['$x=\\frac{30}{\\text{A B}}$', '原式为 $x=\\frac{30}{\\text{AB}}$。'],
    ['$x=\\sqrt{30}+1$', '原式为 $x=\\sqrt { 30 + 1 }$。'],
    ['$\\text{A B}=30$', '原式为 $\\text{AB}=30$。'],
    ['$\\text{A-B}=30$', '原式为 $\\text{A - B}=30$。'],
  ])('不同的原条件不能因包含 “%s” 而误合组', (claim, text) => {
    const question = '题目说“' + claim + '”。';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [edit(text, text.replace('30', '31')), edit(question, question.replace('30', '35')), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(text, edits[0].after).replace(first.before, first.after), accepted: 2, rejected: 1,
    });
  });

  it.each(['-1', ' - 1', '\\times 2', '(1+2)', '!', '^2', '_{i}', '+1', '−1'])(
    '在同一公式内增补 %s 会改变原话，原本不同的两个式子仍可独立勘误', suffix => {
      const short = '$x=30$', long = '$x=30' + suffix + '$';
      const question = '题目说“' + short + '”。';
      for (const same of [true, false]) {
        const body = '勘误前：' + (same ? short : long) + '。';
        const after = same ? body.replace(short, long) : body.replace('30', '40');
        const input = page([body, question, first.before].join('\n\n'));
        const edits = [edit(body, after), edit(question, question.replace(short, same ? long : '$x=35$')), first];
        expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
        expect(() => applyVerificationEdits(input, [edits[1]], 'self')).toThrow(/verbatim/);
        expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
          content: input.content.replace(body, same ? body : after).replace(first.before, first.after),
          accepted: same ? 1 : 2, rejected: same ? 2 : 1,
        });
      }
    },
  );

  it.each([
    ['3^2+1', '3^{2+1}'], ['3_2+1', '3_{2+1}'], ['3+2^1', '{3+2}^1'],
    ['3^{21}', '3^21'], ['\\sqrt{3}+1', '\\sqrt{3+1}'], ['\\frac{3}{2}+1', '\\frac{3}{2+1}'],
    ['\\frac{3}{21}', '\\frac{32}{1}'],
  ])('原式 %s 与 %s 中的运算范围不同，不能按相同字符复用', (a, b) => {
    const short = '$x=' + a + '$', long = '$x=' + b + '$';
    const question = '题目说“' + short + '”。';
    for (const change of [true, false]) {
      const body = '原式为 ' + (change ? short : long) + '。';
      const after = change ? body.replace(short, long) : body.replace('3', '4');
      const input = page([body, question, first.before].join('\n\n'));
      const edits = [edit(body, after), edit(question, change ? question.replace(short, long) : question.replace('3', '5')), first];
      expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
      expect(() => applyVerificationEdits(input, [edits[1]], 'self')).toThrow(/verbatim/);
      expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
        content: input.content.replace(body, change ? body : after).replace(first.before, first.after),
        accepted: change ? 1 : 2, rejected: change ? 2 : 1,
      });
    }
  });

  it.each(['x=30-1', 'x=30 - 1', 'x=30 * 2', 'x=30(1+2)', 'x=30^2', 'x=30_2', '2*x=30', '3/x=30',
    'x=30!+1', 'x=30/(-1)', 'x=30*Pi', 'x=30－1', 'x=30[a+b]'])(
    '普通段落中的等式不能从 %s 中截出 x=30，补入运算也应核对', long => {
      const question = '题目说“x=30”。';
      for (const same of [true, false]) {
        const body = '原式为 ' + (same ? 'x=30' : long) + '。';
        const after = same ? body.replace('x=30', long) : body.replace('30', '40');
        const input = page([body, question, first.before].join('\n\n'));
        const edits = [edit(body, after), edit(question, question.replace('x=30', same ? long : 'x=35')), first];
        expect(applyVerificationEdits(input, [edits[0]], 'self').content).toContain(after);
        expect(() => applyVerificationEdits(input, [edits[1]], 'self')).toThrow(/verbatim/);
        expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
          content: input.content.replace(body, same ? body : after).replace(first.before, first.after),
          accepted: same ? 1 : 2, rejected: same ? 2 : 1,
        });
      }
    },
  );

  it('英文原句内部改变比较关系并另起一句保留旧说法，不能当成相邻插入', () => {
    const text = 'Candidates must exceed 30 points to pass.';
    const after = 'Candidates must not exceed 30 points to pass. Others must exceed 30 points to pass.';
    const question = 'The question says “exceed 30 points”.';
    const input = page([text, question, first.before].join('\n\n'));
    const edits = [edit(text, after), edit(question, question.replace('30', '35')), first];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject({
      content: input.content.replace(first.before, first.after), accepted: 1, rejected: 2,
    });
  });

  it('不同外查问题若改同一引语的含义也要一起回退，不登记弃稿引用', () => {
    const text = '复测结果超过 10 分。';
    const quote = '提示为“复测结果超过 10 分”。';
    const other = '另一处复测结果超过 10 分钟。';
    const input = page([text, quote, other, first.before].join('\n\n'));
    const evidence = ['复测不高于 10 分。', '复测不高于 10 分。', '耗时不超过 10 分钟。', source];
    const proposals = [text, quote, other, first.before].map((before, i) => ({
      before, after: i === 3 ? first.after : before.replace('超过', '未超过'),
      citations: [{ url: url + i, quote: evidence[i] }],
    }));
    const stage = proposals.map(({ before }, i) => ({
      excerpt: before, query: '单独查询' + i, reason: '核对', results: [{ url: url + i, title: '报告', snippet: evidence[i] }],
    }));
    const result = applyIndependentVerificationEdits(input, proposals, stage);
    expect(result.content).toBe(input.content.replace(first.before, first.after).replace(other, proposals[2].after));
    expect(result.cited.map(c => c.url)).toEqual([url + 2, url + 3]);
    expect(result).toMatchObject({ accepted: 2, rejected: 2 });
  });

  it('同一引语的短读数不匹配更长的数字，既有严格入口通过时不拆分', () => {
    const a = edit('记录超过 30。', '记录超过 35。');
    const bad = edit('原话“记录超过 3”。', '原话“记录超过 4”。');
    const input = page([a.before, bad.before, first.before].join('\n\n'));
    expect(applyIndependentVerificationEdits(input, [first, bad, a], 'self')).toMatchObject({
      content: input.content.replace(first.before, first.after).replace(a.before, a.after),
      accepted: 2, rejected: 1,
    });
    const edits = [first, a];
    expect(applyIndependentVerificationEdits(input, edits, 'self')).toMatchObject(applyVerificationEdits(input, edits, 'self'));
  });

  it.each([32, 33])('一次建议跨 %i 条不同数值引语时限制局部恢复的全文核对量', count => {
    const statements = Array.from({ length: count }, (_, i) => '“人数为 ' + i + '”').join('、');
    const proposal = edit(statements, '数据已更正。');
    const input = page([statements, first.before].join('\n\n'));
    const apply = () => applyIndependentVerificationEdits(input, [first, proposal], 'self');
    if (count > 32) expect(apply).toThrow(/verbatim/);
    else expect(apply()).toMatchObject({ accepted: 1, rejected: 1 });
  });

  it('不能保留依赖被拒绝前提的计算，间接依赖与候选顺序无关', () => {
    const a = '产出为 200。', b = '合计为 600。';
    const content = [base + '，单价为 10。', a, b].join('\n\n');
    const edits = [
      { kind: 'calculation', before: b, after: '合计为 750。', quote: a },
      first, bad, { kind: 'calculation', before: a, after: '产出为 250。', quote: '单价为 10。' },
    ];
    for (const order of [edits, [...edits].reverse()]) {
      const result = applyIndependentVerificationEdits(page(content), order, 'self');
      expect(result.rejected).toBe(3);
      expect(result.content).toBe(content.replace(first.before, first.after));
    }
  });

  it('仅回退相互重叠的提议及其同段修订', () => {
    const collision = edit('示例', '例子');
    const result = applyIndependentVerificationEdits(page(base), [first, collision, edit(bad.before, '变体 `old`')], 'self');
    expect(result.rejected).toBe(2);
    expect(result.content).toBe(base.replace(first.before, first.after));
  });

  it('跨过多个块、混入无证据旧格式或定位不唯一时不拆分', () => {
    for (const extra of [
      { before: bad.before, after: bad.after }, edit('不存在', '存在'), edit('', '补充'),
      edit('重复', '唯一'), edit(bad.before + '\n\n重复', '改写 `new`'),
      { ...bad, kind: 'custom' }, { ...bad, after: undefined }, null,
    ]) {
      expect(() => applyIndependentVerificationEdits(page(base + '\n\n重复\n\n重复'), [first, extra], 'self')).toThrow();
    }
    expect(() => applyIndependentVerificationEdits(page(base), [bad], 'self')).toThrow(/code/);
  });

  it('不能借独立恢复吞入未选的段落或引入地址', () => {
    const sneak = edit('第三段', '第三段\n\n## 偷插标题');
    const link = edit('第四段', '[第四段](https://other.example.org/)');
    const input = page([base, '第三段', '第四段'].join('\n\n'));
    expect(applyIndependentVerificationEdits(input, [sneak, link, bad, first], 'self')).toMatchObject({
      rejected: 3, content: input.content.replace(first.before, first.after),
    });
  });

  it('归一后属于同一个公式的修订不能分离', () => {
    const content = first.before + '\n\n\\[\na=1\n\nb=2\n\\]';
    const edits = [first, edit('a=1', 'a=3'), edit('b=2', '`b=7`')];
    const result = applyIndependentVerificationEdits(page(content), edits, 'self');
    expect(result.rejected).toBe(2);
    expect(result.content).toBe(content.replace(first.before, first.after));
  });

  it('同一外查问题的不同位置同时回退，其他问题只用自己的证据', () => {
    const second = edit('另处为 12%。', '另处为 25%。');
    const content = [base, second.before].join('\n\n');
    const proposal = (item: typeof first) => ({ before: item.before, after: item.after, citations: [{ url, quote: source }] });
    const stage = [first, bad, second].map(e => ({
      ...evidence(e.before, source)[0], query: e === first ? '第一项' : '第二项',
    }));
    const result = applyIndependentVerificationEdits(page(content), [first, bad, second].map(proposal), stage);
    expect(result).toMatchObject({
      content: content.replace(first.before, first.after), rejected: 2, cited: [stage[0].results[0]],
    });
  });

  it('全部可用时保持原有严格入口的输出，不因附加恢复而限制正常核查', () => {
    const changes = Array.from({ length: 40 }, (_, i) => edit('读数' + i + '。', '改正读数' + i + '。'));
    const full = page(changes.map(e => e.before).join('\n\n'));
    expect(applyIndependentVerificationEdits(full, changes, 'self')).toMatchObject({
      ...applyVerificationEdits(full, changes, 'self'), rejected: 0,
    });
  });

  it('不把后一段包进新列表项来冒充同类同数量的块', () => {
    const item = '- 列表原句', next = '- 受保护段落';
    const group = edit(item, '- 首项\n- 新项');
    const draft = [base, item, next].join('\n\n');
    const result = applyIndependentVerificationEdits(page(draft), [bad, first, group], 'self');
    expect(result.content).toBe(draft.replace(first.before, first.after));
  });

  it('数量超过局部恢复界限时仍保留失败整批的原稿', () => {
    const others = Array.from({ length: 32 }, (_, i) => edit('独立读数' + i + '。', '已改正' + i + '。'));
    const draft = [bad.before, ...others.map(item => item.before)].join('\n\n');
    expect(() => applyIndependentVerificationEdits(page(draft), [bad, ...others], 'self')).toThrow(/code/);
  });
});

it.each([
  ['−25%', 118], ['-25%', 118], ['−**25%**', 117], ['0.25%', 118], ['− 25%', 118],
] as const)('不能在重叠部分把 %s 的后半段当作 25%% 的依据（填充 %i）', (reading, padding) => {
  const text = 'Data. '.repeat(210) + '\n\nPrevious rate: ' + reading + '\n\n'
    + ' text'.repeat(padding) + '\n\n' + ' next'.repeat(580);
  const revise = (relevantChunks: { text: string }[]) => applyVerificationEdits(
    { content: '本次变化率为 20%。', relevantChunks },
    [{ kind: 'source', before: '20%', after: '25%', quote: '25%' }], 'self');
  expect(() => revise([{ text }])).toThrow(/evidence/);
  const chunks = chunkText(text, 'plain');
  expect(chunks).toHaveLength(2);
  expect(chunks[0].text).toContain(reading);
  expect(() => revise(chunks)).toThrow(/evidence/);
  expect(revise([...chunks, { text: '本次记录为 25%。' }]).content).toContain('25%');
});

it.each([
  [0, '**−**25%', '25%'], [0, '**−** 25%', '25%'], [0, '−&nbsp;25%', '25%'],
  [4, '−$25\\%$', '25\\%'], [2, '−$25$', '25'], [5, '− $ 25\\% $', '25\\%'],
  [0, '−\\(25\\%\\)', '25\\%'], [3, '-$25\\%$', '25\\%'], [0, '**−**25', '25'],
  [0, '−<em>25%</em>', '25%'], [0, '−[25%](https://example.org)', '25%'],
] as const)('切点偏移 %i 时，保留 %s 的排版与符号', (shift, value, fragment) => {
  const text = '中'.repeat(53 - shift) + '值为' + value + '这里。' + '中'.repeat(57);
  const excerpts = new VerificationExcerpts();
  expect(excerpts.has(text, fragment)).toBe(false);
  const blocks = chunkText(text, 'markdown', { target: 56, overlap: 0 });
  expect(blocks.map(b => b.text).join('')).toBe(text);
  expect(blocks.some(b => excerpts.has(b.text, fragment))).toBe(false);
  expect(blocks.some(b => b.text.includes(value))).toBe(true);
});

describe('逐字摘录保留数值的前提', () => {
  it.each([
    ['−**25%**', '25%'], ['−**25%**', '**25%**'], ['−  **25%**', '25%'],
    ['**−** **25%**', '25%'], ['−*25%*', '25%'],
    ['−𝟚𝟝%', '𝟚𝟝%'], ['−𝟚𝟝%', '𝟝%'], ['𝟘.𝟚𝟝%', '𝟚𝟝%'], ['𝟘.𝟚𝟝%', '𝟘'],
    ['𝟙 𝟚𝟝𝟘%', '𝟚𝟝𝟘%'], ['𝟚𝟝 %', '𝟚𝟝'], ['𝟚𝟝%', '𝟚'],
    ['≤25%', '25%'], ['≥ 25%', '25%'], ['±25%', '25%'], ['≈25%', '25%'],
    ['−_25%_', '_25%_'], ['<25%', '25%'], ['>25%', '25%'], ['<=25%', '25%'], ['>= 25%', '25%'],
  ])('连续的 %s 不能截取 %s 来支持无条件正值', (value, quote) => {
    const snippet = '值为' + value + '这里。';
    const before = '20%', after = '25%', content = '本期收益率为20%。';
    expect(uniqueExcerptStart(snippet, value)).toBe(2);
    expect(uniqueExcerptStart(snippet, quote)).toBe(-1);
    expect(() => applyVerificationEdits({ content, relevantChunks: [{ text: snippet }] },
      [{ before, after, quote, kind: 'source' }], 'self')).toThrow(/evidence/);
    expect(() => applyVerificationEdits({ content }, [{ before, after, citations: [{ url, quote }] }],
      evidence(before, snippet))).toThrow(/Citation/);
  });

  it.each([
    ['- **25%**', '25%'], ['> 25%', '25%'], ['<em>25%</em>', '25%'],
    ['值为 25%，另见 a > b', '25%'], ['> 未达标的值为 25%', '25%'], ['𝟚𝟝% 与 𝟘.𝟚𝟝 等价', '𝟘.𝟚𝟝'],
    ['取值 __25%__ 如上', '__25%__'], ['标题 _abc_ 如上', '_abc_'],
    ['😀𝟚𝟝% 已完成', '𝟚𝟝%'], ['25% 之后是另一个数字 𝟙', '25%'],
  ])('列表、引用和普通数字中仍可摘出完整内容 %s', (text, token) => {
    expect(uniqueExcerptStart(text, token)).toBe(text.indexOf(token));
  });
});

describe('比较符与读数跨块', () => {
  it.each([
    '≤', '≥', '≈', '±', '<', '>', '<=', '>=', '!=', '≠', '∓', '≦', '≧', '**≤**',
    '&le;', '&gt;', '&minus;', '&#8804;', '&#x2265;', '−&nbsp;', '−<em>', '≤\n', '±\r\n', '－', '**−**',
  ])('%s 和读数之间有空白时仍须一起保留', sign => {
    const original = sign + ' 25%' + (sign.endsWith('<em>') ? '</em>' : '');
    const text = '中'.repeat(960) + '值为' + original + '很强' + '中'.repeat(60);
    const excerpts = new VerificationExcerpts();
    expect(excerpts.has(text, '25%')).toBe(false);
    for (const kind of ['plain', 'markdown'] as const) {
      const chunks = chunkText(text, kind);
      expect(chunks.some(c => c.text.includes(original))).toBe(true);
      expect(chunks.some(c => excerpts.has(c.text, '25%'))).toBe(false);
      expect(chunks.some(c => excerpts.has(c.text, original))).toBe(true);
      expect(() => applyVerificationEdits(
        { content: '本期收益率为20%。', relevantChunks: chunks },
        [{ before: '20%', after: '25%', kind: 'source', quote: '25%' }], 'self',
      )).toThrow(/evidence/);
    }
  });

  it.each(['le', 'leq', 'ge', 'geq', 'lt', 'gt', 'ne', 'neq', 'approx', 'pm', 'mp'])(
    '公式中的比较命令 %s 不能与数字分离', command => {
      const quote = '25\\%';
      const reading = '\\' + command + ' ' + quote;
      const text = '中'.repeat(960) + '值为 $x ' + reading + '$。' + '中'.repeat(60);
      const excerpts = new VerificationExcerpts();
      expect(excerpts.has(text, quote)).toBe(false);
      expect(excerpts.has(text, reading)).toBe(true);
      const chunks = chunkText(text, 'markdown');
      expect(chunks.some(c => c.text.includes(reading))).toBe(true);
      expect(chunks.some(c => excerpts.has(c.text, quote))).toBe(false);
    });
});

it.each(['-', '+', '>'])('保留 %s 之前的行内语境，不能把有符号读数变成列表或引用', symbol => {
  for (const text of [
    '中'.repeat(997) + '值为' + symbol + ' 25%很强' + '中'.repeat(60),
    'Data. '.repeat(210) + '\n\nPrevious rate: First. ' + symbol + ' 25%\n\n' + ' text'.repeat(113) + '\n\n' + ' next'.repeat(580),
  ]) {
    const excerpts = new VerificationExcerpts();
    expect(excerpts.has(text, '25%')).toBe(false);
    for (const kind of ['plain', 'markdown'] as const) {
      const chunks = chunkText(text, kind);
      expect(chunks.some(c => excerpts.has(c.text, '25%'))).toBe(false);
      expect(chunks.some(c => c.text.includes(symbol + ' 25%'))).toBe(true);
    }
  }
});

describe('含排版的读数跨块', () => {
  it.each([
    '−<span class="num">25%</span>',
    '≥ <span title="读数 > 0">25%</span>',
    '≤<span style="color: red"> 25%</span>',
    '−[ 25% ](docs/v2)', '−[[中文标题|25%]]',
    '$x = -{25\\%}$', '$x \\leq\\,25\\%$', '$x \\leq\\,\\text{25\\%}$',
    '\\(x = -{25\\%}\\)', '≤\u200b 25%', '− \u200b 25%',
  ])('不能截掉 %s 的限定条件', value => {
    const quote = value.includes('25\\%') ? '25\\%' : '25%';
    const text = '中'.repeat(997) + '值为' + value + '很强' + '中'.repeat(65);
    const excerpts = new VerificationExcerpts();
    expect(excerpts.has(text, quote)).toBe(false);
    for (const kind of ['markdown', 'plain'] as const) {
      const chunks = chunkText(text, kind);
      expect(() => applyVerificationEdits(
        { content: '本次变化率为 20%。', relevantChunks: chunks },
        [{ kind: 'source', before: '20%', after: '25%', quote }], 'self',
      )).toThrow(/evidence/);
      expect(chunks.some(c => c.text.includes(value))).toBe(true);
      expect(chunks.some(c => excerpts.has(c.text, value))).toBe(true);
      expect(chunks.every(c => c.tokenCount <= 1120)).toBe(true);
      const raw = chunkText(text, kind, { overlap: 0 });
      expect(raw.map(c => c.text).join('')).toBe(text);
      expect(raw.every(c => c.tokenCount <= 1000)).toBe(true);
    }
  });
});

it.each([
  ['**−**<!--m test-->25%', '25%'], ['&le;<!--m test-->25%', '25%'], ['!=<!--m test-->25%', '25%'],
  ['1 <span title="x">025%</span>', '025%'], ['1 <b>025%</b>', '025%'], ['1 \u200b025%', '025%'],
  ['0.**25%**', '25%'], ['1 **025%**', '025%'], ['1 **025%**', '1'], ['25**%**', '25'],
  ['25 **%**', '25'], ['0.**25%**', '0'],
])('分组、单位和符号中的排版不能使 %s 独立摘出 %s', (value, quote) => {
  const text = '值为' + value + '这里。';
  const excerpts = new VerificationExcerpts();
  expect(excerpts.has(text, quote)).toBe(false);
  expect(excerpts.has(text, value)).toBe(true);
  for (const offset of [0, 1, 2, 3, 4, 5]) {
    const raw = '中'.repeat(53 - offset) + text + '中'.repeat(57);
    const chunks = chunkText(raw, 'markdown', { target: 56, overlap: 0 });
    expect(chunks.map(c => c.text).join('')).toBe(raw);
    expect(chunks.some(c => excerpts.has(c.text, quote))).toBe(false);
    expect(chunks.some(c => c.text.includes(value))).toBe(true);
  }
});

it.each([
  ['[−](docs/v1) 25%', '25%'], ['[[abc|≤]] 25%', '25%'], ['\\(\\leq\\) 25%', '25%'],
  ['$\\text{−}$ 25%', '25%'], ['25 &percnt;', '25'], ['25 &#x25;', '25'], ['25 &#37;', '25'],
  ['[−](<docs/v1> "text in English") 25%', '25%'], ['\\(25\\) \\(\\%\\)', '25'],
  ['25 [％](url)', '25'], ['25 \\(\\%\\)', '25'], ['25 [[percent|%]]', '25'], ['25 **&percnt;**', '25'],
  ['25 ![%](doc/foo)', '25'], ['25\n![‰](doc/foo)', '25'], ['25\u202f![&#37;](doc/foo)', '25'],
  ['Rate[−](scale(v2)) 25%.', '25%'], ['25 [％](url).', '25'], ['25 &percnt;.', '25'],
])('分开排版的比较符或单位仍与读数同块 %s', (value, quote) => {
  const text = '中'.repeat(960) + '值为' + value + '很强' + '中'.repeat(65);
  const excerpts = new VerificationExcerpts();
  expect(excerpts.has(text, quote)).toBe(false);
  for (const kind of ['plain', 'markdown'] as const) {
    const chunks = chunkText(text, kind);
    expect(() => applyVerificationEdits(
      { content: '本次变化率为 20%。', relevantChunks: chunks },
      [{ kind: 'source', before: '20%', after: '25%', quote }], 'self',
    )).toThrow(/evidence/);
    expect(chunks.some(c => c.text.includes(value))).toBe(true);
    expect(chunks.some(c => excerpts.has(c.text, value))).toBe(true);
  }
});

it.each([
  [960, '1  225%', '225%'], [997, '1\t025%', '025%'], [960, '1  025%', '025%'],
  [960, '≤\\\n25%', '25%'], [960, '≤\\\r\n25%', '25%'], [960, '−\\\r25%', '25%'],
  [960, '− ½', '½'], [997, '−⅓', '⅓'], [960, '≤ Ⅻ', 'Ⅻ'], [960, '≤ 𝟚𝟝%', '𝟚𝟝%'],
  [960, '1\n025%', '025%'], [960, '1\\\n025%', '025%'], [960, '1  \n 225.5%', '225.5%'],
  [960, '1  **225**%', '225'], [997, '≤\t½', '½'], [960, '−   ¼', '¼'],
] as const)('第 %i 字后的读数 %j 不因分块产生新的逐字依据', (n, value, quote) => {
  const text = '中'.repeat(n) + '值为' + value + '很强' + '中'.repeat(60);
  const apply = (relevantChunks: Array<{ text: string }>) => applyVerificationEdits(
    { content: '本次变化率为 20%。', relevantChunks },
    [{ kind: 'source', before: '20%', after: quote, quote }], 'self',
  );
  expect(() => apply([{ text }])).toThrow(/evidence/);
  for (const kind of ['plain', 'markdown'] as const) {
    const chunks = chunkText(text, kind);
    expect(() => apply(chunks)).toThrow(/evidence/);
    expect(chunks.some(c => c.text.includes(value))).toBe(true);
    const raw = chunkText(text, kind, { overlap: 0 });
    expect(raw.map(c => c.text).join('')).toBe(text);
    expect(raw.every(c => c.tokenCount <= 1000 && c.tokenCount === countTokens(c.text))).toBe(true);
  }
});

it.each([
  [960, '− 〇.25%', '〇.25%'], [960, '≤ 〇%', '〇%'], [960, '≤ 〡〥%', '〡〥%'],
  [995, '1〇25%', '25%'], [997, '−〇', '〇'], [960, '− 𖿴', '𖿴'],
  [960, '1 〇%', '〇%'], [960, '〇 25%', '25%'], [960, '1\t〇25%', '〇25%'],
] as const)('数字属于汉字时也不让分块产生截短依据 %i %j', (n, value, quote) => {
  const text = '中'.repeat(n) + '值为' + value + '很强' + '中'.repeat(65);
  const excerpts = new VerificationExcerpts();
  expect(excerpts.has(text, quote)).toBe(false);
  for (const kind of ['plain', 'markdown'] as const) {
    const chunks = chunkText(text, kind);
    expect(() => applyVerificationEdits(
      { content: '本次变化率为 20%。', relevantChunks: chunks },
      [{ kind: 'source', before: '20%', after: quote, quote }], 'self',
    )).toThrow(/evidence/);
    expect(chunks.some(chunk => chunk.text.includes(value))).toBe(true);
  }
});

it.each(['\x601999\x60', '<i>1999</i>', '\x60\\] 1999\x60', '<b>x</b> \x601999\x60'])(
  '注释中出现闭栏后，后续注释里的 %s 仍不能作为修订依据', mark => {
    for (const nl of ['\r', '\n', '\r\n']) {
      const text = ['\\[', 'z=42 % \\]', '% ' + mark, '-15', '\\]', '', '后文 \\(x\\)'].join(nl);
      const view = new VerificationExcerpts();
      expect(view.has(text, '1999')).toBe(false);
      expect(view.find(text, '-15')).toBe(text.indexOf('-15'));
      const visible = text + ' 上一版发表于1999年。';
      expect(view.find(visible, '1999')).toBe(visible.lastIndexOf('1999'));
      expect(() => applyVerificationEdits(
        { content: '该论文发表于2000年。', relevantChunks: [{ text }] },
        [{ kind: 'source', before: '2000', after: '1999', quote: '1999' }], 'self',
      )).toThrow(/evidence/);
    }
  },
);

it.each(['𑷠𑷡𑷢𑷣𑷤𑷥𑷦𑷧𑷨𑷩', '𖿴𖿵𖿶'])('两套 Node 22 都按 Unicode 17 的数字保护 %s', symbols => {
  const view = new VerificationExcerpts();
  for (const digit of symbols) {
    const number = digit + digit + digit;
    const text = '中'.repeat(960) + '值为− ' + digit + '很强' + '中'.repeat(65);
    const chunks = chunkText(text, 'markdown');
    expect(view.has(text, digit)).toBe(false);
    expect(view.has(text, '− ' + digit)).toBe(true);
    expect(chunks.some(c => c.text.includes('− ' + digit))).toBe(true);
    expect(chunks.some(c => view.has(c.text, digit))).toBe(false);
    expect(view.has('值为1 ' + number + '%', number + '%')).toBe(false);
    expect(view.has('值为' + digit + '.25%', '25%')).toBe(false);
    expect(view.has('值为**−** **' + digit + '**', digit)).toBe(false);
    expect(view.has('值为' + digit + '%', digit)).toBe(false);
    expect(view.has('值为' + digit + '2', '2')).toBe(false);
  }
});

it.each(['𑷧', '𖿴', '𝟟'])('引文中的补充平面数字 %s 也受保护', value => {
  const edit = { kind: 'source', before: value, after: '25', quote: '更正为25' };
  const relevantChunks = [{ text: '更正为25' }];
  expect(() => applyVerificationEdits({ content: '原注写作“' + value + '”。', relevantChunks }, [edit], 'self'))
    .toThrow(/verbatim/);
  const content = value + ' = 24';
  expect(() => applyVerificationEdits({ content, relevantChunks: [...relevantChunks, { text: content }] }, [edit], 'self'))
    .toThrow(/verbatim/);
});

it.each([
  ['~~~txt', '~~~'], ['~~~', '~~~~~'], ['~~~txt', ''], ['\x60\x60\x60txt', '\x60\x60\x60\x60'],
  ['\x60\x60\x60\x60txt', '\x60\x60\x60\x60'], ['<pre>', '</pre>'], ['<div>', '</div>'],
  ['$$', '$$$'], ['> ~~~txt', '> ~~~'],
])('重叠不能脱离代码或公式的容器 %j，把符号改成列表或引用', (open, close) => {
  for (const sign of ['-', '+', '>']) {
    const prefix = open.startsWith('>') ? '> ' : '';
    const block = [open, prefix + '甲'.repeat(180), prefix + sign + ' 25%', close].join('\n');
    const text = '中'.repeat(780) + '\n\n' + block + '\n\n' + '中'.repeat(65);
    const excerpts = new VerificationExcerpts();
    expect(excerpts.has(text, '25%')).toBe(false);
    for (const kind of ['plain', 'markdown'] as const) {
      const raw = chunkText(text, kind, { overlap: 0 });
      expect(raw.map(c => c.text).join('')).toBe(text);
      expect(raw.every(c => c.tokenCount <= 1000)).toBe(true);
      for (const chunks of [raw, chunkText(text, kind)]) {
        expect(chunks.every(c => c.tokenCount === countTokens(c.text) && c.tokenCount <= 1120)).toBe(true);
        expect(() => applyVerificationEdits(
          { content: '本次变化率为 20%。', relevantChunks: chunks },
          [{ kind: 'source', before: '20%', after: '25%', quote: '25%' }], 'self',
        )).toThrow(/evidence/);
      }
    }
  }
});

it.each([
  ['~~~txt', '~~~'], ['\x60\x60\x60js', '\x60\x60\x60\x60'], ['<pre>', '</pre>'], ['$$', '$$'],
])('跨多块的 %j 片段须回到原来的范围核实，仍可采用旁边的有效依据', (open, close) => {
  for (const kind of ['plain', 'markdown'] as const) {
    const text = [open, '甲'.repeat(1050), '- 25%', '余量 135%', close, '', '公开说明，另一组结果为35%。'].join('\n');
    const chunks = chunkText(text, kind);
    const late = chunks.find(c => c.text.includes('- 25%'))!;
    expect(late.text).not.toContain(open === '$$' ? '甲'.repeat(1050) : open + '\n甲');
    const check = (quote: string) => applyVerificationEdits(
      { content: '本次变化率为 20%。', relevantChunks: [late] },
      [{ kind: 'source', before: '20%', after: quote, quote }], 'self',
    );
    expect(() => check('25%')).toThrow(/evidence/);
    if (/^[~\x60]/.test(open)) {
      expect(check('- 25%').content).toContain('- 25%');
      expect(check('135%').content).toContain('135%');
    } else {
      expect(() => check('135%')).toThrow(/evidence/);
    }
    expect(check('35%').content).toContain('35%');
  }
});

it('一块内的同一句摘录先命中隐藏区时，继续核对其他位置', () => {
  const source = ['<pre>', '甲'.repeat(1050), '例 25%', '</pre>', '', '另一组为25%。'].join('\n');
  const late = chunkText(source, 'markdown').at(-1)!;
  expect(late.text.split('25%')).toHaveLength(3);
  expect(applyVerificationEdits(
    { content: '另一组为20%。', relevantChunks: [late] },
    [{ kind: 'source', before: '20%', after: '25%', quote: '25%' }], 'self',
  ).content).toBe('另一组为25%。');
});

it.each([
  ['\\[', '\\]'], ['\\(', '\\)'], ['$', '$'], ['$$', '$$'],
])('跨块的 %s 公式不能把注释年份当作原文', (open, close) => {
  for (const nl of ['\n', '\r', '\r\n']) {
    const text = ['前文 \\(z\\)', '', open, 'x+'.repeat(1050) + 'x', open === '\\[' ? '- 25' : '-25', '% 1999', '+y', close, '', '尾句。'].join(nl);
    const view = new VerificationExcerpts();
    expect(view.has(text, '1999')).toBe(false);
    for (const kind of ['plain', 'markdown'] as const) {
      const chunks = chunkText(text, kind);
      expect(chunks.map(c => c.tokenCount).every(n => n <= 1120)).toBe(true);
      expect(() => applyVerificationEdits(
        { content: '发表于2000年。', relevantChunks: chunks },
        [{ kind: 'source', before: '2000', after: '1999', quote: '1999' }], 'self',
      )).toThrow(/evidence/);
    }
  }
});

it.each(['\\[', '\\('])('超长原生 %s 的同排注释不能单独拿来作证', open => {
  const close = open === '\\[' ? '\\]' : '\\)';
  const text = open + 'x+'.repeat(1050) + 'x % 1999' + close;
  const view = new VerificationExcerpts();
  expect(view.has(text, '1999')).toBe(false);
  const chunks = chunkText(text, 'markdown');
  expect(chunks.some(c => view.hasSource(c, '1999'))).toBe(false);
});

it.each([
  ['<!--', ' -->'], ['<span title="', '">test</span>'], ['[正文](https://example.test/', ')'],
  ['[正文][doc]\n\n[doc]: https://example.org/', ''], ['[^hidden]: ', ''],
  ['$', '\n+y$'], ['\\(', '\n+y\\)'],
])('切开超长标记 %j 后不得引用原本隐藏的 1999', (open, close) => {
  const before = open.startsWith('[') && open.includes('https:') ? '/1999' : ' 1999';
  const text = open + 'x+'.repeat(1050) + (close.includes('+y') ? 'x %' : 'x') + before + close;
  const view = new VerificationExcerpts();
  expect(view.has(text, '1999')).toBe(false);
  for (const kind of ['markdown', 'plain'] as const) {
    const chunks = chunkText(text, kind);
    expect(chunks.some(c => view.hasSource(c, '1999'))).toBe(false);
    expect(chunkText(text, kind, { overlap: 0 }).map(c => c.text).join('')).toBe(text);
  }
});

it.each(['标题', '**不同标题**', '别名 $x$'])('切开 Wiki 链接时隐藏目标不能替代 %s', alias => {
  const text = '[[' + 'x+'.repeat(1050) + 'x/1999|' + alias + ']]\n\n末句。';
  const view = new VerificationExcerpts();
  expect(view.has(text, '1999')).toBe(false);
  const chunks = chunkText(text, 'markdown');
  expect(chunks.some(c => view.hasSource(c, '1999'))).toBe(false);
  expect(chunks.some(c => view.hasSource(c, '末句'))).toBe(true);
});

it.each([
  ['[资料][1999]', '1999', '[1999]: https://example.org/doc', false],
  ['![图][1999]', '1999', '[1999]: https://example.org/doc', false],
  ['正文[^1999]', '1999', '[^1999]: 尾注。', false],
  ['[资料][1999]', '资料', '[1999]: https://example.org/doc', true],
  ['![1999][foot]', '1999', '[foot]: https://example.org/doc', true],
  ['[1999]', '1999', '[1999]: https://example.org/doc', true],
  ['−<span>25%</span>', '−<span>25%</span>', '', true],
  ['−<span>25%</span>', '25%', '', false],
  ['<b>25%</b>', '<b>25%</b>', '', true],
] as const)('隔块定义与行内标签 %s 的摘录 %s 服从全文可见范围', (raw, quote, definition, found) => {
  const text = definition + '\n\n' + '甲'.repeat(1080) + '\n\n' + raw + '\n\n终句';
  const view = new VerificationExcerpts();
  expect(view.has(text, quote)).toBe(found);
  const chosen = chunkText(text, 'markdown').at(-1)!;
  expect(view.hasSource(chosen, quote)).toBe(found);
});


it.each([
  '<!--' + '汉'.repeat(1190) + ' London -->',
  '\\[' + 'x+'.repeat(1200) + 'x % London\n\\]',
  '|a|b|\n|---|---|\n|a|b|' + '汉'.repeat(1200) + ' London |',
  '[标签](https://example.org/' + 'x+'.repeat(1100) + '/London)',
])('不含数字时仍按原文判断跨块隐藏的地名 %#', source => {
  const view = new VerificationExcerpts();
  expect(view.has(source, 'London')).toBe(false);
  for (const kind of ['markdown', 'plain'] as const) {
    const chunks = chunkText(source + '\n\n正文提到 Paris。', kind);
    expect(chunks.some(c => view.hasSource(c, 'London'))).toBe(false);
    expect(chunks.some(c => view.hasSource(c, 'Paris'))).toBe(true);
  }
});


it.each([
  ['[−][id] 25%', 'id', '25%'], ['![≤][id] 25%', 'id', '25%'],
  ['[≤][] 25%', '≤', '25%'], ['[−] 25%', '−', '25%'],
  ['−[25%][id]', 'id', '25%'], ['−![25%][id]', 'id', '25%'],
  ['25[％][id]', 'id', '25'], ['[0.][id]25%', 'id', '25%'],
  ['1 [225%][id]', 'id', '225%'], ['−[^a]25%', '^a', '25%'],
])('不能忽略在另一块定义的读数条件 %s', (reading, id, quote) => {
  const line = '前文值为' + reading + '很强。';
  const definition = '[' + id + ']: https://example.org/';
  const view = new VerificationExcerpts();
  for (const order of [[line, definition], [definition, line]]) {
    const text = order.join('\n\n' + '中'.repeat(1300) + '\n\n') + '\n';
    expect(view.has(text, quote)).toBe(false);
    for (const kind of ['markdown', 'plain'] as const) {
      const chunks = chunkText(text, kind);
      expect(chunks.filter(c => c.text.includes(quote)).length).toBeGreaterThan(0);
      expect(chunks.some(c => view.hasSource(c, quote))).toBe(false);
      expect(() => applyVerificationEdits(
        { content: '实际读数是20%。', relevantChunks: chunks },
        [{ kind: 'source', before: '20%', after: quote, quote }], 'self',
      )).toThrow(/evidence/);
    }
  }
});

it('原文相同的有效读数只在所选块的命中位置作证', () => {
  const text = ['值为[−][id] 25%。', '中'.repeat(1300), '另有一组为25%。', '[id]: https://example.org/'].join('\n\n');
  const view = new VerificationExcerpts();
  const chunks = chunkText(text, 'markdown');
  expect(view.has(text, '25%')).toBe(true);
  for (const c of chunks) expect(view.hasSource(c, '25%')).toBe(c.text.includes('另有一组'));
  expect(view.hasSource(chunks[0], '[−][id] 25%')).toBe(true);
  expect(view.hasSource(chunks[0], 'https://example.org/')).toBe(false);
  expect(JSON.parse(JSON.stringify(chunks[0]))).toEqual({
    id: chunks[0].id, text: chunks[0].text, heading: chunks[0].heading, tokenCount: chunks[0].tokenCount,
  });
});


it.each(['\\verb|%|', '\\verb*#%#', '\\verb*B% $$B', '\\verb!% \\]!'])('公式字面文字 %s 中的百分号不遮住同排证据', verb => {
  const math = '$$\n' + verb + ' = 2024 % 1999\n$$';
  const e = new VerificationExcerpts();
  expect(e.has(math, '2024')).toBe(true);
  expect(e.has(math, '1999')).toBe(false);
});


it.each(['示例($$)', 'TODO:$$', '($$)', '旧值$$', '$$'])('后面有孤立标记时仍隐藏公式注释 %s', note => {
  for (const nl of ['\n', '\r\n', '\r']) {
    const raw = ['$$', 'z=42 % ' + note, '% 1999', '-15', '$$', '', '后文。', '', '$$'].join(nl);
    const e = new VerificationExcerpts();
    expect(e.has(raw, '1999')).toBe(false);
    expect(e.has(raw, '-15')).toBe(true);
  }
});

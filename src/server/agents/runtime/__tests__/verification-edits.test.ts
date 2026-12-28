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

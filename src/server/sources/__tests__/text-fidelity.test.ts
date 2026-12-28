import { expect, it } from 'vitest';
import { classifyInput } from '@/lib/ingest-input';
import { prepareIngest, fillInlineContent } from '../../services/ingest-prep';
import { parseSource } from '../parser-registry';
import { loadSourceForIngest } from '../source-loader';
import { cleanSourceText } from '../source-cleaner';
import { chunkText, countTokens } from '../source-chunker';

function inline(filename: string, text: string) {
  const { cleanText } = parseSource(filename, text);
  const prep = prepareIngest([{ sourceId: 's', filename, cleanText }]);
  return fillInlineContent(prep.chunkRefs, prep.chunkStore).map(ref => ref.content).join('');
}

it.each(['data.txt', 'record.md', 'article.mdx'])('%s 数量、空列、引号、缩进和特殊空白按原顺序到达采集入口', filename => {
  const data = '    def measure():\n        return "a  b"\n10² = 100，1 m³，CO₂，10⁻³，3½，①，㎎。\n' +
    '\t样本\t温度\t时间\nA\t\t-3.5\t\nB\t0.004\t5.6\t\n“A  B” ≠ “A B”\n0  1  10\n2     40';
  expect(inline(filename, data)).toBe(data);
  expect(inline(filename, '“A  B” is not “A B”')).toBe('“A  B” is not “A B”');
});

it.each(['paper.md', 'note.mdx'])('%s 首行分隔线或围栏不吞正文', filename => {
  for (const body of [
    '---\n这是一条资料，测定值 42%。\n组二 73%。', '---\n正文 128.5\n---\n脚注 3',
    '---\n# 一组数据\n---\n结论', '----\n表格 19.95\n----\n32.0',
    '---\n# 数学\n\n$$a:b$$\n---\n10⁻³', '---\n---\n结论 8.4',
  ]) expect(inline(filename, body)).toBe(body);
  for (const fence of ['~~~', '```', '````']) {
    const body = fence + 'python\nprint("0")\n\n\n\nprint("3")\n' + fence + '\n\n正文';
    expect(inline(filename, body)).toBe(body);
  }
  expect(inline(filename, '    a\n\n\n    b')).toBe('    a\n\n\n    b');
  expect(inline(filename, '~~~\na\n\n\nb\n~~~\n')).toBe('~~~\na\n\n\nb\n~~~\n');
});

it.each(['```', '~~~'])('成对分隔线内的 %s 代码围栏保留字段示例和缩进', fence => {
  const snippet = fence + 'python\ndef report():\n    return {"score": 72.9}\n' + fence;
  for (const text of ['---\n' + snippet + '\n---\n正文', '---\n# 方法\n\n' + snippet + '\n---\n正文']) {
    expect(inline('example.md', text)).toBe(text);
  }
});

it.each([
  '| Label | score |\n| :--- | ---: |\n| a | 2 |',
  'Label | score\n:--- | ---:\na | 2',
  '[^ref]: 得分是 72.9。',
  '[^ref]: 得分是 72.9。\n\n    第二行结果: 74.2',
  '![plot](x.jpg)',
  '![plot: 72.9](x.jpg "对照")',
  '> 得分: 72.9',
  '分析\n\n$$\nx: 2\n$$',
  '分析\n\n~~~yaml\nvalue: 72.9\n~~~',
  '- ```yaml\n  status: 72\n  ```',
  '1. ~~~python\n   if ok:\n       return 42\n   ~~~',
  '- 第一组\n  - ```yaml\n    status: 72\n    ```',
  'Display the string `value: 72.9` here.',
  '$x: 72.9$',
  '- **Score**: 72.9\n- **Loss**: 0.33',
  '- [[other-subject:Title]]: 72\n- [[Page|另一组]]: 74',
  '- [title](x): 72\n- [report](y): 75',
  '[[other-subject:Title]]: 72',
  '[title](x): 72',
  '- `score()`: 72',
  '- 用 `x: 1`\n- 用 $y: 2$',
  '参考 **结果: 72.9**。后测 ~~旧值: 71.2~~。',
  '附图\n\n![结果 [1] 得分: 72.9](plot.png)',
])('开头分隔线之间的 Markdown 内容块整体保留 %s', block => {
  const original = '---\n' + block + '\n---\n正文 12';
  expect(inline('example.md', original)).toBe(original);
});

it.each([['-', '```'], ['1.', '~~~'], ['*', '````'], ['12)', '~~~~']])(
  '保留列表 %s 内首行和后续的 %s 代码块中的连续空行',
  (marker, fence) => {
    const indent = ' '.repeat(marker.length + 1);
    const code = fence + 'python\n' + indent + 'a = """1\n\n\n\n' + indent + '4"""\n' + indent + fence;
    const input = marker + ' ' + code + '\n\n' + indent + code + '\n\n\n\n结论';
    expect(inline('example.md', input)).toBe(input.replace('\n\n\n\n结论', '\n\n结论'));
  },
);

it('保留 Markdown 中原生预格式化块和多行公式内的空行', () => {
  const text = '<pre>1\n\n\n\n4</pre>\n\n$$\nx=2\n\n\n\n+3\n$$';
  expect(inline('example.md', text)).toBe(text);
});

it('保留脚注里代码块的连续空行', () => {
  const text = '值[^v]\n\n[^v]:\n    ~~~txt\n    1\n\n\n\n    4\n    ~~~';
  expect(inline('example.md', text)).toBe(text);
});

it.each(['1.', '1)', '+', '*'])('分隔线中的 Markdown 列表 %s 保留行内标注及读数', marker => {
  const next = marker.length === 1 ? marker : '2' + marker.slice(-1);
  for (const item of ['**Score**', '[来源](doc.md)', '[[lab:Measurement]]', '`score()`', '$S$', '__Score__']) {
    const original = '---\n# 实验\n\n' + marker + ' ' + item + ': 72.9\n' + next
      + ' **Loss**: 0.33\n---\n正文';
    expect(inline('data.md', original)).toBe(original);
  }
});

it.each(['$S$', '~~Score~~'])('标题后的短横线列表以 %s 标注实验读数时保留正文', label => {
  const entries = '- ' + label + ': 72.9\n- $A$: 0.33';
  const text = '---\n# 实验\n\n' + entries + '\n---\n正文';
  expect(inline('data.md', text)).toBe(text);
  expect(inline('data.md', text.replace('---', '--- yaml'))).toBe('正文');
  expect(inline('data.md', '---\n' + entries + '\n---\n正文')).toBe('正文');
  expect(inline('data.md', text.replace('72.9', 'secret'))).toBe('正文');
  expect(inline('data.md', text.replace('$A$', '__private__'))).toBe('正文');
  expect(inline('data.md', text.replace('$A$', 'private'))).toBe('正文');
});

it('标题后的实验读数混用各种合法行内标注时按清单整体识别', () => {
  const labels = ['**Score**', '$S$', '~~Score~~', '[参考](lab.md)', '[[lab:Score]]', '`score()`'];
  for (const a of labels) for (const b of labels) {
    const raw = '---\n# 实验\n\n- ' + a + ': 72.9\n- ' + b + ': 0.33\n---\n正文';
    expect(inline('example.md', raw)).toBe(raw);
    expect(() => inline('example.md', raw.replace('0.33', '"secret'))).toThrow(/文件头/);
  }
});

it.each(['72.9%', '−0.33', '72.9 ± 0.4', '0.03 ms', '4×10²', '3/5', '.9', '<0.5'])(
  '带单位、符号或区间的混合列表保留完整读数 %s', reading => {
    for (const label of ['**Score**', '[Score](doc)']) {
      const body = '---\n# 实验\n\n- ' + label + ': ' + reading + '\n- $A$: 0.33\n---\n正文';
      expect(inline('data.md', body)).toBe(body);
      expect(() => inline('data.md', body.replace('$A$', 'private'))).toThrow(/文件头/);
      expect(() => inline('data.md', body.replace('0.33', '[private'))).toThrow(/文件头/);
    }
  },
);

it('合法文件头仅作元数据，自动识别的无标题粘贴同样排除自定义字段', () => {
  for (const opener of ['---', '---   ', '---yaml', '--- yaml']) {
    for (const closer of ['---', '...']) {
      const document = '\uFEFF' + opener + '\r\ntitle: 一组数据\r\nyear: 2026\r\nprivate: secret-88\r\n' + closer + '\r\n    价格 7.20';
      expect(classifyInput(document)).toBe('markdown');
      expect(parseSource('x.md', document).metadata).toMatchObject({ title: '一组数据', year: 2026 });
      expect(inline('x.md', document)).toBe('    价格 7.20');
    }
  }
});

it.each(['', '---\n', '...\n'])('分隔线之间已闭合的原生 pre 块保留字段示例与内部结束线 %s', inner => {
  for (const tag of ['pre', 'PRE class="code"']) {
    const example = '<' + tag + '>\nvalue: 72.1\n' + inner + 'score: 81.3\n</pre>';
    const input = '---\n# Examples\n\n' + example + '\n---\nTail';
    expect(inline('example.md', input)).toBe(input);
    const secret = '---\n' + example + '\nprivate: "INTERNAL\n---\nTail';
    expect(() => inline('example.md', secret)).toThrow(/文件头/);
  }
  expect(() => inline('example.md', '---\n<pre>\nprivate: [INTERNAL\n---\nTail')).toThrow(/文件头/);
  expect(inline('example.md', '---\n<pre>: 1\nprivate: secret\n---\nTail')).toBe('Tail');
});

it.each(['---', '...'])('代码围栏内的 YAML 分隔线 %s 不会静默截断标题和首个读数', mark => {
  for (const name of ['x.md', 'x.mdx']) {
    for (const opening of ['\x60'.repeat(3) + 'yaml title="Result: 2"', '~~~yaml', '~~~yaml title="Score"']) {
      const text = ['---', '# Example', '', opening, 'a: 2', mark, 'b: 3', opening.slice(0, 3), '---', 'Public'].join('\n');
      expect(inline(name, text)).toBe(text);
    }
    const overlap = ['---', '# Example', '', '~~~yaml title="Result: 2"', 'a: 2', mark, 'b: 3', '~~~', '---', 'Public'].join('\n');
    // 截到第一处分隔符在 YAML 中构成合法映射。不得把这段潜在元数据混入正文。
    expect(() => inline(name, overlap)).toThrow(/文件头.*围栏/);
    expect(inline(name, overlap.replace(/^---/, '--- yaml'))).toBe('b: 3\n~~~\n---\nPublic');
    expect(inline(name, '---\n~~~: 1\nprivate: secret\n' + mark + '\n~~~\nvisible\n~~~')).toBe('~~~\nvisible\n~~~');
  }
});

it.each(['&doc |', '!!str |', '&secret [INTERNAL|42', '!!str "INTERNAL|42', '!label &k |', 'INTERNAL\\|42', '&doc | # local'])(
  'GFM 表格后的 YAML 标签、锚点与转义竖线不提供列边界 %s', value => {
    const text = '---\nName | Score\n---|---\nA | 1\nprivate: ' + value + '\n  INTERNAL\n---\nBody';
    expect(() => inline('example.md', text)).toThrow(/文件头/);
  },
);

it.each(['~~~', '~~~~'])('成对波浪线代码围栏的标题带冒号时兼顾真正的 YAML 字段 %s', fence => {
  const text = '---\n# Example\n\n' + fence + 'python title="Result: 2"\ndef f():\n    return 72.9\n' + fence + '\n---\nPublic';
  for (const filename of ['x.md', 'x.mdx']) {
    expect(inline(filename, text)).toBe(text);
    expect(inline(filename, '---\n' + fence + ': 1\nprivate: secret\n---\nPublic')).toBe('Public');
    expect(() => inline(filename, '---\n' + fence + 'secret: [secret\n' + fence + '\n---\nPublic')).toThrow(/文件头/);
  }
});

it.each(['Tag: "live" | 17', 'name: [link](x) | 17', 'categories: ["tag"] | 2', '| name: "x" | 2 |'])(
  'GFM 表格第一格中闭合的标注仍作为正文保留 %s', row => {
    const raw = '---\nHeading | Number\n---|---\n' + row + '\n---\nPublic';
    expect(inline('x.md', raw)).toBe(raw);
  },
);

it.each(['private: |\n  INTERNAL-34', 'private: "INTERNAL|34', 'custom: [INTERNAL|35', 'private: | # local\n  INTERNAL-36'])(
  'GFM 表格后的字段内容中有竖线时不能混入资料 %s', field => {
    const body = '---\n# Example\n\n| 名称 | 数字 |\n|---|---|\n| 数值 | 18 |\n' + field + '\n---\n正文';
    expect(() => inline('x.md', body)).toThrow(/文件头/);
  },
);

it.each(['python title="Result: 2"', 'javascript {label: 42}', 'yaml # unit: m²'])(
  '分隔线之间已闭合的代码围栏允许有冒号的信息字符串 %s', info => {
    for (const fence of ['\x60'.repeat(3), '\x60'.repeat(4)]) {
      const text = '---\n# Example\n\n' + fence + info + '\ndef f():\n    return 72.9\n' + fence + '\n---\nReal';
      expect(inline('example.md', text)).toBe(text);
      expect(inline('example.mdx', text)).toBe(text);
      const fields = text.replace('\n---\nReal', '\nprivate: "internal\n---\nReal');
      expect(() => inline('example.mdx', fields)).toThrow(/文件头/);
    }
  },
);

it.each(['title:internal', 'broken title', '# 说明\ntitle:private\n\n# 仍为文件头'])(
  '未闭合的文件头首字段损坏时仍须检查后续字段 %s',
  first => {
    for (const value of ['secret', '[secret', '"secret', '{value: secret}']) {
      const raw = '---\n' + first + '\nprivate: ' + value + '\n\n# 正文\n实验 72.1';
      expect(() => inline('x.md', raw)).toThrow(/文件头/);
    }
  },
);

it('疑似未闭合或已损坏的文件头要求检查，既不误删正文也不外发字段', () => {
  for (const body of [
    '---\nsecret: abc\n# 研究', '---\ntitle: [abc\n---\n正文',
    '---\n- __private__: "secret\n---\npublic', '---\n_private_: "secret\n---\npublic',
    '---\n__private__: [secret\n---\npublic', '---\n- _private_: { a: secret\n---\npublic',
    '---\n- [[wiki]]: "secret\n---\npublic',
    '---\n- [title](x): "secret\n---\npublic',
    '---\n~~~name: [secret\n---\npublic',
    '---\n~~~secret: "secret\n---\npublic',
    '---\n~~~tag: 1\nprivate: "secret\n---\npublic',
    '---\n- ~~~name: [secret\n---\npublic',
    '---\n- red\n- private: secret\n正文', '---\n- red\n- private: [secret\n---\n正文',
    '---\n[secret, 2026]\n正文', '---\n[\n  { private: secret-88 }\n]\n正文',
    '---\n-\n  - private: secret\n正文', '---\n-\n  - private: [secret\n---\n正文',
    '---\n- red\n- [private: secret\n---\n正文', '---\n- red\n- [private: secret]\n正文',
    '---\n- [private, secret\n- [audience, admin]\n---\n正文',
    '---\n- x\n- y\nprivate: secret\n---\n正文', '---\n[[wiki]]\nprivate: secret\n---\n正文',
    '---\n[[wiki]]\nprivate: secret\n正文',
    '---\n[[wiki]]\n[private, secret]\n---\n正文',
    '---\n- [private, secret]\n- [link](https://example.org)\n---\n正文',
    '---\n- [x] 完成\n- [private, secret]\n正文',
    '---\n[^n]: 注释\nprivate: [secret\n---\n正文',
    '---\n![plot](x.jpg)\nprivate: secret\n---\n正文',
    '---\nprivate: secret\n\n| key | value |\n| --- | ---: |\n| id | 2 |\n---\n正文',
  ]) {
    expect(() => inline('x.md', body)).toThrow(/文件头/);
  }
});

it.each(['[来源](https://example.org)', '[[实验记录]]', '[[other-subject:Page]]',
  '[label]: docs/reference.txt "source"', '[label]: <doc with spaces.md>', '[label]: reference',
  '[来源]: https://example.org', '- 署名\n- 结论', '- [x] 完成\n- [ ] 未完'])('分隔线后是普通 Markdown 时保留原文 %s', line => {
  const text = '---\n' + line + '\n正文 15';
  expect(inline('x.mdx', text)).toBe(text);
  const between = '---\n' + line + '\n---\n正文 15';
  expect(inline('x.mdx', between)).toBe(between);
});

it('带注释的 YAML 标记、显式序列和结构化字段不进入正文，普通列表保留', () => {
  for (const header of [
    '--- # 保存于本地\nprivate: secret\n---',
    '---\nprivate: secret\n... # end',
    '---yaml\n- secret\n- 2026\n---',
    '---\n- private: secret\n---',
    '---\n- __private__: secret\n---',
    '---\n- [[private, field]]: secret\n---',
    '---\n- [[wiki]]: {private: secret}\n---',
    '---\n~~~: 1\nprivate: secret\n---',
    '---\n~~~name: secret\n---',
    '---\n- ~~~name: secret\n---',
    '---yaml\n1. **Score**: secret\n2. **Loss**: 0.33\n---',
    '--- yaml\n+ **Score**: secret\n+ **Loss**: 0.33\n---',
    '---\n+ **Score**: 72.9\nprivate: secret\n---',
    '---\n1. **Score**: 72.9\nprivate: secret\n---',
    '---\n"1. **Score**": secret\n---',
    '---\n- _private_: secret\n---',
    '---\n[secret, 2026]\n---',
    '---\n[[secret, 2026]]\n---',
    '---\n-\n  - private: secret\n---',
    '---\n- red\n- [private: secret]\n---',
    '---\n- - private: secret\n---',
    '---\n- [private, secret]\n- [audience, admin]\n---',
    '---\nprivate: |\n  ![plot](x.jpg)\n  [^n]: secret\n---',
    '---\nprivate: |\n  ~~~yaml\n  value: secret\n  ~~~\n---',
    '---\nprivate: "包含 `x: secret` 说明"\n---',
    '---\nprivate: "$score: secret$"\n---',
    '---\nprivate: "包含 **说明: secret**"\n---',
    '---\nprivate: |\n  $x: 73$\n  `y: secret`\n---',
    '---\n"field `x: 72.9`": secret\n---',
    '---\nprivate: |\n  | Key | score |\n  | --- | ---: |\n  | secret | 72.9 |\n---',
    '---\n    private: secret\n---',
  ]) {
    const doc = header + '\n正文 12%';
    expect(classifyInput(doc)).toBe('markdown');
    expect(inline('p.md', doc)).toBe('正文 12%');
  }
  const list = '---\n- 第一项\n- 第二项\n---\n结果';
  expect(inline('p.md', list)).toBe(list);
});

it('纯文本网址使用稳定的 HTML 来源名时不修改多行字符串，网址快照按同样文字分块', async () => {
  const { createUrlSourceIdentity } = await import('../url-source');
  const { fetchUrlSource } = await import('../url-fetcher');
  const source = createUrlSourceIdentity('https://example.org/sample.txt');
  const raw = 'raw = """1\n\n\n\n5"""\nprint(raw)';
  const loaded = await loadSourceForIngest({
    ...source, id: 'raw', subjectId: 'general', parsedAt: null,
    metadataJson: JSON.stringify({ kind: 'url', originUrl: source.originUrl }),
  }, 'general', { fetchUrlSource: url => fetchUrlSource(url, {
    resolver: async () => [{ address: '93.184.216.34', family: 4 }],
    transport: async () => ({
      status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' },
      body: (async function* () { yield Buffer.from(raw); })(), close() {},
    }),
  }) });
  expect(source.filename).toMatch(/\.html$/);
  expect(loaded.cleanText).toBe(raw);
  const first = { sourceId: 's', filename: source.filename, cleanText: loaded.cleanText };
  for (const inputs of [[first], [first, { ...first, sourceId: 't', cleanText: '资料' }]]) {
    const prep = prepareIngest(inputs);
    expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content).toBe(raw);
  }
});

it('简报按确认的文本读取，开头可以是分隔线或类似 YAML 的指令', async () => {
  const source = {
    id: 'prompt', subjectId: 'test', filename: 'brief.md', contentHash: 'test', parsedAt: null,
    metadataJson: JSON.stringify({ kind: 'prompt', topic: '测试' }),
  };
  for (const prompt of ['---\n条件为 4°C', '---\ntitle: 只用 2021 年数据\n---\n写 28.3 分']) {
    const loaded = await loadSourceForIngest(source, 'general', { getRawSourceContent: () => prompt });
    expect(loaded).toMatchObject({ kind: 'prompt', cleanText: prompt });
  }
});

it('单段包含超过十万处分隔符时，全文切块不受函数参数上限影响', () => {
  const sample = 'report summary\n\n' + 'a '.repeat(180_000) + '72.1';
  const chunks = chunkText(sample, 'markdown', { overlap: 0 });
  expect(chunks.map(chunk => chunk.text).join('') === sample).toBe(true);
  expect(chunks.every(chunk => chunk.tokenCount <= 1000)).toBe(true);
});

it('资料中的特殊 token 字面量作为普通文本计数与切块', () => {
  const text = '模型标记 <|endoftext|> 不能吞掉';
  expect(countTokens(text)).toBeGreaterThan(3);
  expect(inline('tokens.md', text)).toBe(text);
});

it.each(['markdown', 'plain'] as const)('%s 递归切分与硬切不丢字符，重叠只取自上一块并符合预算', kind => {
  const fragments = [
    '🧮'.repeat(1301), '    A' + '\n\n    B。'.repeat(61),
    '## 数值\n\n' + '🧮X⛰️𝑥\n\n---\n\n  缩进 \t，'.repeat(41),
    '第一行\n\n' + ('A'.repeat(130) + '🥳'.repeat(60) + '�').repeat(13) + '\n\n    ',
  ];
  for (const sample of fragments) {
    const text = cleanSourceText(sample, kind === 'plain' ? 'text' : 'markdown');
    const chunks = chunkText(text, kind, { target: 53, overlap: 0 });
    expect(chunks.map(c => c.text).join('') === text).toBe(true);
    expect(Math.max(...chunks.map(c => c.tokenCount))).toBeLessThanOrEqual(53);
    const withOverlap = chunkText(text, kind, { target: 53, overlap: 9 });
    expect(withOverlap.length).toBe(chunks.length);
    for (const [i, c] of withOverlap.entries()) {
      const own = chunks[i].text;
      expect(c.text.endsWith(own)).toBe(true);
      const extra = c.text.slice(0, c.text.length - own.length);
      expect((chunks[i - 1]?.text ?? '').endsWith(extra)).toBe(true);
      expect(c.text).not.toMatch(/[\uD800-\uDFFF]/u);
      expect(c.tokenCount).toBeLessThanOrEqual(62);
    }
  }
});

it.each(['---json', '--- json', '---\tJSON', '\uFEFF--- json'])('显式 JSON 文件头 %s 与粘贴共用元数据边界', marker => {
  for (const nl of ['\n', '\r\n', '\r']) {
    const fields = { title: '一组数据', private: 'local-only', nested: { value: 2026 } };
    const doc = [marker, JSON.stringify(fields, null, 2), '---', '    价格 7.20'].join(nl);
    expect(classifyInput(doc)).toBe('markdown');
    expect(parseSource('x.md', doc).metadata).toEqual(fields);
    expect(inline('x.mdx', doc)).toBe('    价格 7.20');
    expect(() => inline('x.md', [marker, '{"token": }', '---', '正文'].join(nl))).toThrow(/文件头/);
    expect(() => inline('x.md', [marker, JSON.stringify(fields)].join(nl))).toThrow(/文件头/);
  }
});


it.each(['\u2028', '\u2029'])('文件头只按 Markdown 行界结束，保留备注中的 %j', sep => {
  for (const nl of ['\n', '\r\n', '\r']) {
    for (const end of ['---', '...']) {
      for (const open of ['---', '--- yaml', '---yaml']) {
        for (const comment of ['# 附记' + sep + end, '# 附记' + sep + end + sep + '内部文字', '# 附记' + sep + end + ' # 说明']) {
          const text = [open, 'title: Doc', comment, 'local: private-note',
            'sources: ["https://example.org/?token=private"]', '---', '# 正文', '公开数字 42。'].join(nl);
          expect(classifyInput(text)).toBe('markdown');
          expect(parseSource('x.md', text).metadata).toMatchObject({ local: 'private-note', sources: ['https://example.org/?token=private'] });
          expect(inline('x.mdx', text)).toBe('# 正文\n公开数字 42。');
        }
      }
    }
  }
});

it.each(['\u2028', '\u2029'])('行内的 %j 不会创建标题或截短原文标题', sep => {
  const raw = '句中' + sep + '# 假标题\n# 真标题' + sep + '仍在标题里\n正文';
  const parsed = parseSource('note.md', raw);
  expect(parsed.cleanText).toBe(raw);
  expect(parsed.title).toBe('真标题' + sep + '仍在标题里');
});


it.each(['---', '--- yaml', '---yaml'])('重新采集合法 Wiki 文件时 %s 保留两道结束线间的备注边界', open => {
  for (const nl of ['\n', '\r', '\r\n']) {
    const common = ['title: Doc', 'created: 2026-12-28', 'updated: 2026-12-28', 'tags: []', 'sources: []'];
    const text = [open, ...common, '... # end', '# 编辑备注 https://example.org/?token=private', '---', '可见正文。'].join(nl);
    expect(classifyInput(text)).toBe('markdown');
    expect(inline('x.md', text)).toBe('可见正文。');
    expect(inline('x.mdx', text)).toBe('可见正文。');
    const ordinary = [open, 'type: note', '...', '# 普通正文', '---', '保留后文。'].join(nl);
    expect(inline('x.md', ordinary)).toBe('# 普通正文\n---\n保留后文。');
  }
});

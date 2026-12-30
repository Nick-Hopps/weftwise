import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function readSkill(id: string): string {
  return readFileSync(resolve(process.cwd(), `examples/skills/${id}.md`), 'utf8');
}
function versionOf(src: string): number {
  const m = src.match(/^version:\s*(\d+)\s*$/m);
  return m ? Number(m[1]) : -1;
}

/**
 * 版本判据是「不低于该能力落地的那一版」，不是相等。
 * describe 标题里的版本号说的是**这组契约是哪一版引入的**；此后每次为别的原因改 prompt
 * 都要抬版本号（`BUILTIN_UPGRADE_HASHES` 靠它升级用户 vault 里的副本），相等断言会把
 * 每一次无关改动都变成红灯，逼人改数字而不是读契约。真正该钉住的是下面那些能力断言。
 */
function expectAtLeastVersion(src: string, introducedIn: number) {
  expect(versionOf(src)).toBeGreaterThanOrEqual(introducedIn);
}

describe('ingest-writer skill 契约（v7 难点定向 + 文本产出）', () => {
  const src = readSkill('ingest-writer');
  it('版本不低于 7', () => {
    expectAtLeastVersion(src, 7);
  });
  it('消费 expositionDirective 输入', () => {
    expect(src).toContain('expositionDirective');
  });
  it('消费 difficulties 输入并按其分配讲解预算', () => {
    expect(src).toContain('difficulties');
    expect(src).toMatch(/explanatory budget/i);
  });
  it('文本产出契约：无 outputSchema、正文即输出、frontmatter 归系统', () => {
    expect(src).not.toContain('outputSchema');
    expect(src).toMatch(/body only|BODY only/i);
    expect(src).toMatch(/No YAML frontmatter/i);
  });
  it('转为讲解者（含 teaching/explain 字样）', () => {
    expect(src).toMatch(/teach|explain|exposit/i);
  });
  it('删除旧的"不得超出 chunk"硬约束', () => {
    expect(src).not.toContain('Do not invent facts not present in the chunks');
    expect(src).not.toContain('plain encyclopedic prose only');
  });
  it('保留 no-callout 指令（[!type] 禁令，避免与 enricher 冲突）', () => {
    expect(src).toContain('[!type]');
  });
  it('保留 no-translate 规则', () => {
    expect(src).toContain('Do NOT translate');
  });
});

describe.each([
  ['ingest-writer', 10],
  ['ingest-writer-section', 4],
])('%s 图位契约（spec 2026-12-01-figure-slots）', (id, introducedIn) => {
  const src = readSkill(id);
  it('版本不低于图位落地的那一版', () => expectAtLeastVersion(src, introducedIn));
  it('给出图位格式：figure 围栏与四个键', () => {
    expect(src).toContain('```figure');
    for (const key of ['caption:', 'why:', 'style:', 'aspect:']) expect(src).toContain(key);
    expect(src).toMatch(/`illustration`/);
  });
  it('由 writer 逐处判断，没有按页面类型的配额', () => {
    expect(src).toMatch(/no quota|not a quota|no per-page quota/i);
  });
  it('禁止用代码块或字符画模拟空间结构，但表格与列表不受限', () => {
    expect(src).toMatch(/Never simulate spatial structure/i);
    expect(src).toMatch(/tables? (and|or) lists?/i);
  });
  it('规格写法：页面语言、只写必需的事实、引号文字逐字、不写画风', () => {
    expect(src).toMatch(/languageDirective/);
    expect(src).toMatch(/only the facts the reader needs/i);
    expect(src).toMatch(/quote/i);
    expect(src).toMatch(/not .*drawing style|no drawing style/i);
  });
  it('不为精确地理形状留图位；faithful 档不留图位', () => {
    expect(src).toMatch(/geographic/i);
    expect(src).toMatch(/faithful/i);
  });
  it('规格密度规则（T9 验收后补）：条数、标记数、短标签、解释回正文、只画需要的范围', () => {
    expect(src).toMatch(/at most 5 items/i);
    expect(src).toMatch(/one idea per figure/i);
    expect(src).toMatch(/about 6 marks/i);
    expect(src).toMatch(/short label/i);
    expect(src).toMatch(/no parenthe/i);
    expect(src).toMatch(/explanation.*prose/i);
    expect(src).toMatch(/only the range/i);
  });
});

describe('reenrich-supplement 图位契约（spec 2026-12-01-reenrich-figure-slots）', () => {
  const src = readSkill('reenrich-supplement');
  const section = (text: string) => {
    const start = text.indexOf('## Figure slots');
    const rest = text.slice(start + 1);
    const next = rest.search(/\n## /);
    return start < 0 ? '' : text.slice(start, next < 0 ? undefined : start + 1 + next).trim();
  };

  it('版本不低于 v4', () => expectAtLeastVersion(src, 4));
  it('必须处理每一个模拟空间结构的文字块：换成图位 + 表格或列表（T3 验收：只写「可以」时模型只换了 1/4）', () => {
    expect(src).toMatch(/Replace every block that simulates spatial structure/i);
    expect(src).toMatch(/must not remain/i);
    expect(src).toMatch(/table or list/i);
  });
  it('事实保留是硬性条件', () => {
    expect(src).toMatch(/every fact in a replaced block must appear/i);
  });
  it('只有模拟空间结构的文字块可被替换；表格、列表、真实代码、序列不动', () => {
    expect(src).toMatch(/Only blocks that simulate spatial structure may be replaced/i);
    expect(src).toMatch(/sequences/i);
  });
  it('可以新增图位', () => {
    expect(src).toMatch(/Add a figure slot/i);
  });
  it('仍不新增 [!type] callout，但图位不是 callout', () => {
    expect(src).toContain('Do NOT add `[!type]` callouts');
    expect(src).toMatch(/figure slot is not a callout/i);
  });
  it('「Figure slots」一节与 ingest-writer 逐字一致', () => {
    const mine = section(src);
    expect(mine.length).toBeGreaterThan(500);
    expect(mine).toBe(section(readSkill('ingest-writer')));
  });
});

describe('规格写法规则（spec 2026-12-02-figure-spec-rules）', () => {
  const fromSpecRules = (text: string) => {
    const start = text.indexOf('## Figure slots');
    const from = text.indexOf('Writing the specification:', start);
    const rest = text.slice(from);
    const next = rest.search(/\n## /);
    return from < 0 ? '' : (next < 0 ? rest : rest.slice(0, next)).trim();
  };
  const RULES = [
    /Start from the real thing, then count its parts/,
    /ordinal name alone/,
    /One position convention for the whole figure/,
    /Point at a line or space twice/,
    /One label per spot/,
    /Quote only text that must appear/,
    /Say what is there, and count one kind of mark/,
    /Leave out incidental attributes/,
    /Keep the span short/,
  ];

  it.each([
    ['ingest-writer', 12],
    ['ingest-writer-section', 6],
    ['reenrich-supplement', 5],
  ])('%s：版本与八条规则', (id, introducedIn) => {
    const src = readSkill(id);
    expectAtLeastVersion(src, introducedIn);
    const rules = fromSpecRules(src);
    for (const rule of RULES) expect(rules).toMatch(rule);
  });
  it.each(['ingest-writer', 'ingest-writer-section', 'reenrich-supplement'])('%s：成熟文本记法不是字符画，保留代码块', (id) => {
    const rules = fromSpecRules(readSkill(id));
    expect(rules).toMatch(/established plain-text notation/i);
    expect(rules).toMatch(/chess move list/);
    expect(rules).toMatch(/directory tree/);
    expect(rules).toMatch(/do not slot it/i);
  });
  it('ingest-writer-section 从「Writing the specification」到节末与 ingest-writer 逐字一致', () => {
    const mine = fromSpecRules(readSkill('ingest-writer-section'));
    expect(mine.length).toBeGreaterThan(500);
    expect(mine).toBe(fromSpecRules(readSkill('ingest-writer')));
  });
  it('reenrich-supplement 第 3 条注明成熟文本记法不在替换范围', () => {
    const src = readSkill('reenrich-supplement');
    const rule3 = src.slice(src.indexOf('3. **Replace every block'), src.indexOf('4. **Add a figure slot**'));
    expect(rule3).toMatch(/established plain-text notation/i);
  });
  it('ingest-enricher v15：生图规格的精简版规则', () => {
    const src = readSkill('ingest-enricher');
    expectAtLeastVersion(src, 15);
    expect(src).toMatch(/real thing/i);
    expect(src).toMatch(/one position convention/i);
    expect(src).toMatch(/one kind of mark/i);
    expect(src).toMatch(/ordinal name alone/i);
  });
  it.each(['ingest-writer', 'ingest-writer-section', 'reenrich-supplement'])('%s：评审修订（标签给每条带标记的线、规则装进 5 条、旧示例不再是反例）', (id) => {
    const rules = fromSpecRules(readSkill(id));
    expect(rules).toMatch(/every line that carries a mark a quoted label placed outside the drawing/);
    expect(rules).toMatch(/all go in that one item/);
    expect(rules).toMatch(/are not incidental/);
    expect(rules).not.toContain('string 5, fret 3');
    expect(rules).not.toContain('how many strings and frets');
    expect(rules).toMatch(/written on one line/);
  });
  it('ingest-enricher：精简版同样给标签，且不笼统禁用 only', () => {
    const src = readSkill('ingest-enricher');
    expect(src).toMatch(/quoted label outside the drawing/);
    expect(src).toMatch(/point at a line or space by its label and by its count/i);
    expect(src).not.toMatch(/with no "only"/);
  });
  it('新规则不带单一领域的专用对象', () => {
    const rules = fromSpecRules(readSkill('ingest-writer'));
    const added = rules.slice(rules.indexOf('**Start from the real thing'), rules.indexOf('- Write it in the `languageDirective`'));
    expect(added.length).toBeGreaterThan(300);
    expect(added).not.toMatch(/fret|string|guitar|chord|弦|品/i);
  });
});

describe('ingest-enricher skill 契约（v9 难点锚定落点）', () => {
  const src = readSkill('ingest-enricher');
  it('版本不低于 9', () => {
    expectAtLeastVersion(src, 9);
  });
  it('消费 difficulties 输入并把 callout/配图优先锚定标注难点', () => {
    expect(src).toContain('difficulties');
    expect(src).toMatch(/flagged (hard )?concept/i);
  });
  it('explainForms 含 diagram 的难点若正文无图必须补图', () => {
    expect(src).toMatch(/explainForms.*diagram|diagram.*explainForms/i);
  });
  it('明确要求 `---` 前后各留一个空 `>` 行（缺空行会被解析成 setext 标题）', () => {
    expect(src).toMatch(/blank `>` line is REQUIRED both before and after/i);
    expect(src).toMatch(/setext/i);
  });
  it('禁止自造 问：/答： 标签前缀（存量受损块全部带这类标签）', () => {
    expect(src).toMatch(/Do NOT prefix the question or the answer with a label/i);
  });
  it('移除 intuition / example 两类（已属 writer 正文）', () => {
    expect(src).not.toContain('[!intuition]');
    expect(src).not.toContain('[!example]');
  });
  it('保留 quiz / pitfall / diagram / background 四类脚手架', () => {
    expect(src).toContain('[!quiz]');
    expect(src).toContain('[!pitfall]');
    expect(src).toContain('[!diagram]');
    expect(src).toContain('[!background]');
  });
  it('含 mermaid 语法守则（生成时纠错）', () => {
    expect(src).toMatch(/Mermaid 语法守则/);
    // 两类真实失败模式：未加引号的特殊字符标签 + 行尾空格
    expect(src).toContain('B["极小多项式 p(z)"]');
    expect(src).toMatch(/行尾/);
  });
  it('声明图片生图工具且页面身份由运行时注入', () => {
    expect(src).toContain('image.generate');
    expect(src).toContain('Markdown image');
    expect(src).not.toContain('Provide the current `pageSlug`');
  });
  it('v13：生图工具要逐项规格并会被核查；失败不插图（spec 2026-12-01-figure-slots）', () => {
    expect(src).not.toMatch(/concise visual request/i);
    expect(src).toMatch(/`items`/);
    expect(src).toMatch(/checked against/i);
    expect(src).toMatch(/`illustration`/);
    expect(src).toMatch(/type: 'failed'|"failed"|`failed`/);
    expect(src).toMatch(/do not insert any image/i);
  });
  it('v14：生图规格同样遵守密度规则', () => {
    expect(src).toMatch(/at most 5 items/i);
    expect(src).toMatch(/short label/i);
  });
  it('v13：已有图（含早先阶段留下的图示说明）不重复，缺图才生成；流程关系仍优先 Mermaid', () => {
    expect(src).not.toMatch(/MUST call `image\.generate` at least once/);
    expect(src).toMatch(/already contains.*(image|figure)/i);
    expect(src).toMatch(/text description/i);
    expect(src).toMatch(/spatial|visual appearance/i);
    expect(src).toMatch(/flow|relation/i);
  });
});

describe('ingest-verifier triage/apply 契约（核查正文 + apply mermaid 兜底）', () => {
  const triage = readSkill('ingest-verifier-triage');
  const apply = readSkill('ingest-verifier-apply');
  it('摘录里找不到的信息不能扩大为整篇论文没有报告', () => {
    for (const skill of [readSkill('ingest-verifier'), triage, apply]) {
      expect(skill).toMatch(/silence.*excerpt.*whole (?:document|paper)/i);
    }
  });
  it('相同事实的多处表述共用查询，修正后的图注可以独立阅读', () => {
    expect(triage).toMatch(/same query.*each occurrence/i);
    expect(apply).toMatch(/caption.*stand on its own/i);
  });
  it('triage v8 同时核对来源、图注和正文范围，优先搜索高风险断言', () => {
    expect(versionOf(triage)).toBe(8);
    expect(triage).not.toContain('Only consider claims inside');
    expect(triage).toMatch(/prose/i);
    expect(triage).toMatch(/captions/i);
    expect(triage).toMatch(/highest.risk first/i);
    expect(triage).toMatch(/denominator/i);
    expect(triage).toMatch(/experimental conditions/i);
  });
  it('apply v6 按所选断言核对摘录，正文允许局部修正', () => {
    expect(versionOf(apply)).toBe(6);
    expect(apply).not.toContain('Only change content inside');
    expect(apply).toMatch(/prose|anywhere/i);
    expect(apply).toMatch(/same claim/i);
    expect(apply).toMatch(/versions/i);
    expect(apply).toMatch(/verbatim.*snippet/i);
  });
  it('apply 含 mermaid 语法兜底规则', () => {
    expect(apply).toMatch(/[Mm]ermaid 语法兜底/);
    expect(apply).toContain('B["极小多项式 p(z)"]');
  });
});

describe('ingest-planner skill 契约（v5 工具名与注册表一致）', () => {
  const src = readSkill('ingest-planner');
  it('版本不低于 5', () => {
    expectAtLeastVersion(src, 5);
  });
  it('正文引用的工具名与 tools: 列表一致，不再是 2026-06-25 重命名前的 vault.*', () => {
    expect(src).not.toMatch(/vault\.(search|read)/);
    expect(src).toMatch(/`wiki\.search`[\s\S]*`wiki\.read`/);
  });
  it('告知 ingest 侧 wiki.search 是子串匹配，要用短词查', () => {
    expect(src).toMatch(/substring/i);
    expect(src).toMatch(/short/i);
  });
});

describe('ingest-writer-outline outputSchema 的 provider 兼容性（S1 补跑发现）', () => {
  it('schema 中不得出现数组式 type（anthropic strict schema 拒绝 type union）', () => {
    const raw = readSkill('ingest-writer-outline');
    const m = raw.match(/outputSchema: \|\n([\s\S]*?)\n---/);
    expect(m).toBeTruthy();
    const schema = JSON.parse(m![1]);
    const offenders: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (Array.isArray(node)) { node.forEach((v, i) => walk(v, `${path}[${i}]`)); return; }
      if (typeof node !== 'object' || node === null) return;
      const rec = node as Record<string, unknown>;
      if (Array.isArray(rec.type)) offenders.push(path);
      for (const [k, v] of Object.entries(rec)) walk(v, `${path}.${k}`);
    };
    walk(schema, '$');
    expect(offenders).toEqual([]);
  });
});

describe('直接进入一页也能核对关键推导', () => {
  it.each(['ingest-planner', 'ingest-writer', 'ingest-writer-outline', 'ingest-writer-section', 'ingest-enricher'])(
    '%s 背景仅作可选提示，明确简报优先', id => {
      expect(readSkill(id)).toMatch(/never.*paraphrase.*infer|never.*paraphrase.*imply/i);
      expect(readSkill(id)).toMatch(/readerContext.*optional.*brief.*priority/i);
    },
  );
  it('把关键起点写入大纲，导语按单字符串交付', () => {
    const s = readSkill('ingest-writer-outline');
    expect(s).toMatch(/lead.*one JSON string/i);
    expect(s).toMatch(/runningExample.*units.*intermediate/i);
  });
  it.each(['ingest-writer', 'ingest-writer-section'])('%s 正文足以独立复算', id => {
    const s = readSkill(id);
    expect(s).toMatch(/in the prose.*inputs.*units.*recompute/i);
    expect(s).not.toMatch(/verifier stage fact-checks the prose/i);
  });
  it.each(['ingest-writer', 'ingest-writer-section', 'reenrich-supplement'])('%s 图位有独立说明', id => {
    expect(readSkill(id)).not.toMatch(/bulleted text|text the reader sees/i);
    expect(readSkill(id)).toMatch(/^fallback: .*without the image/m);
  });
  it('自测核对前提，自检保护读者说明', () => {
    expect(readSkill('ingest-enricher')).not.toMatch(/bulleted text|text the reader sees/i);
    expect(readSkill('ingest-enricher')).toMatch(/check.*premise.*answer/i);
    expect(readSkill('ingest-verifier')).toMatch(/diagram.*drawing instructions/i);
  });
});

it('增益只为有依据的链接标明先修或应用，普通背景保持中性', () => {
  const text = readSkill('ingest-enricher');
  expect(text).toMatch(/\[!background\] 先修.*Prerequisites/);
  expect(text).toMatch(/\[!background\] 应用.*Applications/);
  expect(text).toMatch(/first body line.*wikilink/i);
  expect(text).toMatch(/never infer.*order/i);
});

describe('采集文章的来源定位、增量保留与迁移练习', () => {
  it.each([['ingest-writer', 14], ['ingest-writer-section', 8]] as const)(
    '%s 让读者在数字附近核对出处，区分说明性示例和实测结果', (id, version) => {
      const text = readSkill(id);
      expectAtLeastVersion(text, version);
      expect(text).toMatch(/locat(or|ion).*table.*(value|claim|result)/i);
      expect(text).toMatch(/never invent.*(locator|reference)/i);
      expect(text).toMatch(/teaching example.*(measured|reported)/i);
      expect(text).toMatch(/prerequisite.*first use/i);
      expect(text).toMatch(/secondary terms.*(headings|captions)/i);
      expect(text).toMatch(/full precision.*round/i);
      expect(text).toMatch(/intermediate.*(decision|choice)/i);
    },
  );
  it('大纲指定首次解释位置和各节的证据分工', () => {
    const text = readSkill('ingest-writer-outline');
    expectAtLeastVersion(text, 6);
    expect(text).toMatch(/first use.*(meaning|role)/i);
    expect(text).toMatch(/section.*owns.*comparison/i);
    expect(text).toMatch(/brief.*prerequisite.*first/i);
  });
  it('增量合并区分保留与新增，保留有效题干和资产', () => {
    const text = readSkill('ingest-writer');
    expect(text).toMatch(/existing.*quiz.*verbatim/i);
    expect(text).toMatch(/image.*(path|URL).*caption/i);
    expect(text).toMatch(/smallest.*change/i);
    expect(text).toMatch(/brief.*(evidence|source)/i);
  });
  it('已有练习计入覆盖，新题需要可解的变化和推理', () => {
    const text = readSkill('ingest-enricher');
    expectAtLeastVersion(text, 18);
    expect(text).toMatch(/existing.*callouts.*count/i);
    expect(text).toMatch(/transfer.*(condition|assumption)/i);
    expect(text).toMatch(/answer.*decisive step/i);
    expect(text).toMatch(/verbatim.*question/i);
    expect(text).toMatch(/\[!background\].*before.*first/i);
    expect(text).toMatch(/Mermaid.*rounded.*(values|results).*prose/i);
    expect(text).toMatch(/except.*prerequisite.*before/i);
  });

  it('分节推导给出能走完的迭代例子，不能假定关键中间结果', () => {
    const outline = readSkill('ingest-writer-outline');
    const section = readSkill('ingest-writer-section');
    expect(outline).toMatch(/iterative.*inputs.*stopping rule/i);
    expect(section).toMatch(/iterative.*completion.*successive decisions/i);
    expect(section).toMatch(/derive the final result.*starting inputs/i);
  });
});

describe('采集关联、推导和案例衔接', () => {
  it('规划理由明示引用目标，分节大纲分配链接和关键推导', () => {
    const plan = readSkill('ingest-planner');
    expectAtLeastVersion(plan, 7);
    expect(plan).toMatch(/rationale.*\[\[.*slug.*\]\].*existingPages/i);
    const outline = readSkill('ingest-writer-outline');
    expectAtLeastVersion(outline, 7);
    expect(outline).toMatch(/brief.*\[\[.*slug.*\]\]/i);
    expect(outline).toMatch(/intermediate.*(parameter|correction)/i);
  });

  it.each([['ingest-writer', 15], ['ingest-writer-section', 9]] as const)(
    '%s 在使用参数前解释并保留可复算步骤，内链必须有明确用途', (id, version) => {
      const text = readSkill(id);
      expectAtLeastVersion(text, version);
      expect(text).toMatch(/before.*(table|column).*first/i);
      expect(text).toMatch(/correction.*(initial|unadjusted)/i);
      expect(text).toMatch(/parameter.*(vary|change).*fixed/i);
      expect(text).toMatch(/\[\[slug.*\]\].*existingPages.*plan/i);
      expect(text).toMatch(/(return|resume).*(example|case).*(input|assumption)/i);
    },
  );

  it('大纲的术语约定给出首次出现的章节与白话解释', () => {
    const outline = readSkill('ingest-writer-outline');
    expectAtLeastVersion(outline, 8);
    expect(outline).toMatch(/terminology.*usage.*(section|lead).*plain/i);
  });

  it.each([['ingest-writer', 16], ['ingest-writer-section', 10]] as const)(
    '%s 在当前段落解释引入的次级术语并保留复算所需数据', (id, version) => {
      const text = readSkill(id);
      expectAtLeastVersion(text, version);
      expect(text).toMatch(/definition.*(unfamiliar|new).*clause/i);
      expect(text).toMatch(/(later|future).*(section|paragraph).*first/i);
      expect(text).toMatch(/aggregate.*(rows|values).*recomput/i);
    },
  );

  it('增强检查迟到的定义，缺失推导在背景中补充，不靠答案引入新事实', () => {
    const text = readSkill('ingest-enricher');
    expectAtLeastVersion(text, 20);
    expect(text).toMatch(/defined later.*\[!background\].*before/i);
    expect(text).toMatch(/background.*intermediate calculation/i);
    expect(text).toMatch(/answer must be derivable from the article/i);
  });

  it('追问时保留题图所属例子，增强只补真的缺口', () => {
    const writer = readSkill('ingest-writer');
    const enricher = readSkill('ingest-enricher');
    expect(writer).toMatch(/(insert|split).*(example|case).*(diagram|quiz)/i);
    expectAtLeastVersion(enricher, 19);
    expect(enricher).toMatch(/(example|case).*(diagram|quiz).*(input|assumption)/i);
    expect(enricher).toMatch(/existingPages.*(uses|relies|depends)/i);
  });

  it.each(['ingest-verifier', 'ingest-verifier-triage', 'ingest-verifier-apply'])(
    '%s 保留数值端点和原话，核对复述中的条件', id => {
      expect(readSkill(id)).toMatch(/equality.*(boundary|endpoint).*quot/i);
    },
  );
});

describe('采集的教学步骤与证据范围', () => {
  it('规划识别隐藏操作，大纲只给跨节结果一份精确表达式', () => {
    expect(readSkill('ingest-planner')).toMatch(/work backward.*initial.*update/i);
    const outline = readSkill('ingest-writer-outline');
    expect(outline).toMatch(/exact expression.*once/i);
    expect(outline).toMatch(/brief.*no precomputed/i);
    expect(outline).toMatch(/faithful.*source/i);
  });

  it.each(['ingest-writer', 'ingest-writer-section'])('%s 区分解释与动机，核对链接和无图可读性', id => {
    const text = readSkill(id);
    expect(text).toMatch(/author.*motive.*explicit/i);
    expect(text).toMatch(/same target.*paragraph/i);
    expect(text).toMatch(/wiki\.read.*specific/i);
    expect(text).toMatch(/surrounding prose.*without the image/i);
    expect(text).toMatch(/first update.*initial/i);
  });

  it('整篇限制重复推导，增强优先补上决定结果的缺步', () => {
    expect(readSkill('ingest-writer')).toMatch(/one worked example.*second/i);
    expect(readSkill('ingest-enricher')).toMatch(/before adding practice.*missing step/i);
  });

  it.each(['ingest-verifier', 'ingest-verifier-triage', 'ingest-verifier-apply'])(
    '%s 分别核对结果与作者意图', id => {
      expect(readSkill(id)).toMatch(/author.*intent.*separately/i);
    },
  );
});

describe('复采的推导终点和原始链接', () => {
  it('大纲分配网址首引章节，其他节保留定位，旧大纲按全篇提要判断', () => {
    const outline = readSkill('ingest-writer-outline');
    const section = readSkill('ingest-writer-section');
    expectAtLeastVersion(outline, 11);
    expectAtLeastVersion(section, 13);
    expect(outline).toMatch(/each distinct public URL.*first section.*brief/i);
    expect(outline).toMatch(/later briefs.*section or table/i);
    expect(section).toMatch(/all section briefs.*assigned section/i);
    expect(section).toMatch(/no assignment.*earliest/i);
    expect(section).toMatch(/previousSectionTail.*incomplete/i);
    expect(section).toMatch(/different fragments.*distinct/i);
  });

  it('规划和大纲限定每页讲到哪一步，避免每篇都要推演下一阶段', () => {
    for (const id of ['ingest-planner', 'ingest-writer-outline']) {
      expect(readSkill(id)).toMatch(/stopping point.*source.*brief/i);
    }
  });
  it.each(['ingest-writer', 'ingest-writer-section'])('%s 沿用跨页结果，核对合计和网址', id => {
    const prompt = readSkill(id);
    expect(prompt).toMatch(/URL verbatim.*identifier/i);
    expect(prompt).toMatch(/shared method.*derive/i);
    expect(prompt).toMatch(/check totals.*rounding/i);
  });
});

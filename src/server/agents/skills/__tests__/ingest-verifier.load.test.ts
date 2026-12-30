import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { BUILTIN_UPGRADE_HASHES } from '../builtin-manifest';
import { loadSkillsFromDir } from '../loader';

const EXAMPLES_DIR = join(process.cwd(), 'examples', 'skills');

describe('ingest-verifier skill 载入', () => {
  it('合法载入：id/tools 空/outputSchema', async () => {
    const { skills, degraded } = await loadSkillsFromDir(EXAMPLES_DIR);
    expect(degraded.find((d) => d.skillId === 'ingest-verifier')).toBeUndefined();
    const s = skills.find((k) => k.id === 'ingest-verifier');
    expect(s).toBeDefined();
    expect(s!.tools).toEqual([]); // P2 无工具（web 检索是 P3）
    expect(s!.outputSchema).toBeDefined();
    expect(s!.systemPrompt.toLowerCase()).toContain('callout');
  });
});

it('无外部资料时核对原文与可复算的数值，保留来源原话并注明矛盾', async () => {
  const { skills } = await loadSkillsFromDir(EXAMPLES_DIR);
  const prompt = skills.find(s => s.id === 'ingest-verifier')!.systemPrompt;
  expect(prompt).toMatch(/recompute.*on the page/i);
  expect(prompt).toMatch(/preserve.*source.*verbatim/i);
  expect(prompt).toMatch(/takes precedence.*including.*callout/i);
  expect(prompt).toMatch(/outside callouts.*verbatim/i);
  expect(prompt).toMatch(/no external evidence/i);
  expect(prompt).toMatch(/denominator/i);
  expect(prompt).toMatch(/append.*conflict/i);
  expect(prompt).toMatch(/experimental conditions/i);
  expect(prompt).not.toMatch(/only callouts may change|only judge content inside/i);
  expect(BUILTIN_UPGRADE_HASHES['ingest-verifier']).toContain('a9cf78eb4c3814053c4beee13b63fab2fdeec6714b318029b105fc7c8d487bb8');
});

it('内置自检只返回带依据的修改，并允许升级未自定义的 v4 至 v8', async () => {
  const { skills } = await loadSkillsFromDir(EXAMPLES_DIR);
  const self = skills.find(s => s.id === 'ingest-verifier')!;
  expect(self.outputSchema?.safeParse({ edits: [] }).success).toBe(true);
  expect(self.version).toBe(10);
  const local = { before: 'x', kind: 'source', quote: 'y' };
  expect(self.outputSchema?.safeParse({ edits: [{ ...local, after: 'y' }] }).success).toBe(true);
  expect(self.outputSchema?.safeParse({ edits: [local] }).success).toBe(false);
  expect(self.outputSchema?.safeParse({ edits: [{ before: 'x', after: 'y' }] }).success).toBe(false);
  expect(self.systemPrompt).toMatch(/unique.*non-overlapping/i);
  expect(BUILTIN_UPGRADE_HASHES['ingest-verifier']).toContain('c04287c11e47a4fd8e74950d2e334300cfe6bd2f14135320eac2c7e80df8afeb');
  expect(BUILTIN_UPGRADE_HASHES['ingest-verifier']).toContain('1263822aaf437deba3171f53cee55e1e2a53bd9f06cddfb23f8561fc7eb96033');
  expect(BUILTIN_UPGRADE_HASHES['ingest-verifier-triage']).toContain('64f316177410e78718d1b0e017f99335b93a5a5b6bc79fd115ef0714ba217817');
  expect(BUILTIN_UPGRADE_HASHES['ingest-verifier-apply']).toContain('4e703bbc2072364a2ae308bb980695f235810727e0c6c06e937ee3f7b4d44b6f');
});

it('材料只有别的条件或统计量时保留待核问题，不用另一项读数顶替', async () => {
  const { skills } = await loadSkillsFromDir(EXAMPLES_DIR);
  for (const id of ['ingest-verifier', 'ingest-verifier-triage']) {
    const prompt = skills.find(s => s.id === id)!.systemPrompt;
    expect(prompt).toMatch(/same subject.*metric.*conditions/i);
    expect(prompt).toMatch(/different.*statistic.*leave.*unchanged/i);
    expect(prompt).toMatch(/row.*column.*locator/i);
  }
  expect(BUILTIN_UPGRADE_HASHES['ingest-verifier']).toContain('b344473d4ab0b813a21174a219688cbc7fd96620c3a9d83edce8c02b7737606e');
  expect(BUILTIN_UPGRADE_HASHES['ingest-verifier-triage']).toContain('da85463520eaf7b89a3f9847d42d29c2a929ceb5b7e3685678a5234c9af243fa');
});

it('摘录沉默时不凭缺少细节删改，明确反证和限定条件仍需核查', async () => {
  const { skills } = await loadSkillsFromDir(EXAMPLES_DIR);
  const previous = [
    ['ingest-verifier', 10, 'ef4461705855d4f57f54778b0ca9e6544fcca444a65d59bcea32fa3706d2f350'],
    ['ingest-verifier-triage', 7, 'e35655d5dec79c0568e8091d0095af7f641d8576622f08867123eee6f23527ef'],
  ] as const;
  for (const [id, version, hash] of previous) {
    const skill = skills.find(s => s.id === id)!;
    expect(skill.version).toBe(version);
    expect(skill.systemPrompt).toMatch(/silence.*excerpt.*leave.*unchanged/i);
    expect(skill.systemPrompt).toMatch(/contradict.*qualifier/i);
    expect(skill.systemPrompt).toMatch(/retain.*metric.*condition/i);
    expect(BUILTIN_UPGRADE_HASHES[id]).toContain(hash);
  }
});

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

it('无外部资料时只改页内可证明的算错，保留来源原话', async () => {
  const { skills } = await loadSkillsFromDir(EXAMPLES_DIR);
  const prompt = skills.find(s => s.id === 'ingest-verifier')!.systemPrompt;
  expect(prompt).toMatch(/recompute.*on the page/i);
  expect(prompt).toMatch(/preserve.*source.*verbatim/i);
  expect(prompt).toMatch(/takes precedence.*including.*callout/i);
  expect(prompt).toMatch(/outside callouts.*verbatim/i);
  expect(prompt).toMatch(/no external evidence/i);
  expect(prompt).not.toMatch(/only callouts may change|only judge content inside/i);
  expect(BUILTIN_UPGRADE_HASHES['ingest-verifier']).toContain('a9cf78eb4c3814053c4beee13b63fab2fdeec6714b318029b105fc7c8d487bb8');
});

it('内置自检只返回修改，并允许升级未自定义的 v4', async () => {
  const { skills } = await loadSkillsFromDir(EXAMPLES_DIR);
  const self = skills.find(s => s.id === 'ingest-verifier')!;
  expect(self.outputSchema?.safeParse({ edits: [] }).success).toBe(true);
  expect(self.outputSchema?.safeParse({ edits: [{ before: 'x', after: 'y' }] }).success).toBe(true);
  expect(self.outputSchema?.safeParse({ edits: [{ before: 'x' }] }).success).toBe(false);
  expect(self.systemPrompt).toMatch(/unique.*non-overlapping/i);
  expect(BUILTIN_UPGRADE_HASHES['ingest-verifier']).toContain('c04287c11e47a4fd8e74950d2e334300cfe6bd2f14135320eac2c7e80df8afeb');
});

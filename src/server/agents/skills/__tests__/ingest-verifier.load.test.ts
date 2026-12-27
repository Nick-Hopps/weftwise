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

it('内置自检只返回带依据的修改，并允许升级未自定义的 v4、v5', async () => {
  const { skills } = await loadSkillsFromDir(EXAMPLES_DIR);
  const self = skills.find(s => s.id === 'ingest-verifier')!;
  expect(self.outputSchema?.safeParse({ edits: [] }).success).toBe(true);
  expect(self.version).toBe(6);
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

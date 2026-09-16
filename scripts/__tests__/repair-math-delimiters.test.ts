/**
 * repair 脚本的报告口径：形态 A 重铺（`reflowed`）必须与换定界符（`replacements`）、
 * 拒绝项（`skipped`）一样进入「需要修」的判定与逐文件报告行——否则整页只有 `$$\begin{aligned}`
 * 这类坏块的文件会从 dry-run 报告里彻底消失，复验也会把它当成「已无可归一项」放过。
 * 见 `docs/specs/2026-09-16-math-fence-reflow-and-lint.md` §6。
 */
import { describe, expect, it } from 'vitest';
import { hasRepairWork, remainingRepairWork, repairSummaryLine } from '../repair-math-delimiters';

const stats = (over: Partial<{ replacements: number; reflowed: number; skipped: number }>) => ({
  text: '',
  replacements: 0,
  reflowed: 0,
  skipped: 0,
  ...over,
});

describe('hasRepairWork', () => {
  it('replacements / reflowed / skipped 任一非零即需处理', () => {
    expect(hasRepairWork(stats({}))).toBe(false);
    expect(hasRepairWork(stats({ replacements: 1 }))).toBe(true);
    expect(hasRepairWork(stats({ reflowed: 1 }))).toBe(true);
    expect(hasRepairWork(stats({ skipped: 1 }))).toBe(true);
  });
});

describe('remainingRepairWork', () => {
  it('复验只计可自动归一的两类（replacements + reflowed），拒绝项不算', () => {
    expect(remainingRepairWork(stats({ replacements: 2, reflowed: 3, skipped: 5 }))).toBe(5);
    expect(remainingRepairWork(stats({ skipped: 5 }))).toBe(0);
  });
});

describe('repairSummaryLine', () => {
  it('分别列出换定界符、重铺围栏与拒绝项，零项不出现', () => {
    const line = repairSummaryLine({
      relativePath: 'wiki/s/a.md',
      replacements: 2,
      reflowed: 1,
      skipped: 0,
      derived: null,
    });
    expect(line).toContain('wiki/s/a.md');
    expect(line).toContain('换定界符 2 处');
    expect(line).toContain('重铺围栏 1 处');
    expect(line).not.toContain('拒绝');
  });

  it('只有重铺时也有完整一行', () => {
    const line = repairSummaryLine({
      relativePath: 'wiki/s/b.md',
      replacements: 0,
      reflowed: 3,
      skipped: 1,
      derived: null,
    });
    expect(line).toContain('重铺围栏 3 处');
    expect(line).toContain('1 处拒绝归一');
    expect(line).not.toContain('换定界符');
  });
});

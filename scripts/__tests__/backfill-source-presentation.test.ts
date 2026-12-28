import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseWebSnapshotPresentation } from '../backfill-source-presentation';

const RAW = [
  '# 从"国家"概念的出现到近代的全球史',
  '',
  'Source: https://news.gmw.cn/2026-01/content_36241753.htm',
  '',
  '国家概念的形成有一段漫长历史。',
  '',
  '第二段正文。',
].join('\n');

describe('parseWebSnapshotPresentation', () => {
  it('按原件声明读取网页快照，损坏的单份原件不阻断整批回填', () => {
    const root = mkdtempSync(join(tmpdir(), 'weftwise-backfill-'));
    try {
      const env = { ...process.env, VAULT_PATH: join(root, 'vault'), DATABASE_PATH: join(root, 'wiki.db') };
      const seed = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=commonjs', '-'], {
        env, encoding: 'utf8', input: `
          const subject = require('./src/server/db/repos/subjects-repo.ts').getFallbackSubject();
          const { saveRawSource } = require('./src/server/sources/source-store.ts');
          const body = Buffer.from('\\n\\nSource: https://example.org/a\\n\\nBody.\\n');
          saveRawSource(subject, 'web-valid.md', Buffer.concat([Buffer.from('# '), Buffer.from('d6d0cec4','hex'), body]), {textEncoding:'gbk'});
          saveRawSource(subject, 'web-bad.md', Buffer.from([0xff]));
        `,
      });
      expect(seed.status, seed.stderr).toBe(0);
      const check = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/backfill-source-presentation.ts', '--dry-run'], {
        env, encoding: 'utf8',
      });
      expect(check.status, check.stderr).toBe(0);
      expect(check.stdout).toContain('web-valid.md → 中文');
      expect(check.stderr).toMatch(/web-bad\.md.*编码/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('从导入格式的 raw 正文解析标题与首段描述', () => {
    expect(parseWebSnapshotPresentation(RAW)).toEqual({
      title: '从"国家"概念的出现到近代的全球史',
      description: '国家概念的形成有一段漫长历史。',
    });
  });

  it('标题为空时回退 Source 行的 hostname', () => {
    const raw = '# \n\nSource: https://www.worldhistory.org/1-18564/\n\n这是一段正文。';
    expect(parseWebSnapshotPresentation(raw)).toEqual({
      title: 'worldhistory.org',
      description: '这是一段正文。',
    });
  });

  it('正文首段是导航噪声时只回填标题', () => {
    const raw = [
      '# Cauchy–Schwarz inequality - Wikipedia',
      '',
      'Source: https://en.wikipedia.org/wiki/x',
      '',
      '![](/static/images/icons/enwiki-25.svg)',
      '',
      '[Skip to content](#main)',
    ].join('\n');
    expect(parseWebSnapshotPresentation(raw)).toEqual({
      title: 'Cauchy–Schwarz inequality - Wikipedia',
      description: undefined,
    });
  });

  it('缺少 Source 行或首行不是 H1 的文件不认作网页快照', () => {
    expect(parseWebSnapshotPresentation('# 标题\n\n没有来源行\n')).toBeNull();
    expect(parseWebSnapshotPresentation('普通笔记\n\nSource: https://a.com\n')).toBeNull();
  });

  it('只有标题没有正文时仍可回填标题', () => {
    expect(parseWebSnapshotPresentation('# 标题\n\nSource: https://a.com/x\n')).toEqual({
      title: '标题',
      description: undefined,
    });
  });
});

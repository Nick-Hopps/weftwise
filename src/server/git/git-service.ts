import { execFileSync } from 'node:child_process';
import simpleGit, { SimpleGit } from 'simple-git';
import fs from 'fs';
import path from 'path';
import { assertCredentialsOutsideVault } from '../config/codex-home';
import { assertModelKeyOutsideVault } from '../config/private-paths';
import { getConfig } from '../config/env';
import { ensureVaultRuntimeExcludes } from './vault-runtime-excludes';

/**
 * Returns a simple-git instance pinned to VAULT_PATH only.
 * CRITICAL: baseDir is always the vault path — never the app root.
 */
export function getVaultGit(): SimpleGit {
  const vaultPath = getConfig().vaultPath;
  return simpleGit({ baseDir: vaultPath });
}

/**
 * Ensure the vault directory has an initialized git repository.
 * Sets git user config within the vault repo so commits have an author.
 * Idempotent — safe to call multiple times.
 */
export async function ensureVaultRepo(): Promise<void> {
  const vaultPath = getConfig().vaultPath;

  assertCredentialsOutsideVault(vaultPath, 'vault');
  assertModelKeyOutsideVault(vaultPath, 'vault');
  // Create directory if it doesn't exist
  if (!fs.existsSync(vaultPath)) {
    fs.mkdirSync(vaultPath, { recursive: true });
  }

  const gitDir = path.join(vaultPath, '.git');
  const git = getVaultGit();

  if (!fs.existsSync(gitDir)) {
    await git.init();
  }

  ensureVaultRuntimeExcludes(vaultPath);

  // Set user config in the vault repo (local scope only)
  await git.addConfig('user.name', 'LLM Wiki', false, 'local');
  await git.addConfig('user.email', 'wiki@llm-wiki.local', false, 'local');

  // Ensure at least one commit exists so getVaultHead() never returns '' and
  // rollbackChangeset always has a valid preHead to restore to.
  const log = await git.log({ maxCount: 1 }).catch(() => ({ latest: null }));
  if (!log.latest) {
    const readmePath = path.join(vaultPath, '.llm-wiki', 'README.md');
    if (!fs.existsSync(path.dirname(readmePath))) {
      fs.mkdirSync(path.dirname(readmePath), { recursive: true });
    }
    if (!fs.existsSync(readmePath)) {
      fs.writeFileSync(readmePath, '# LLM Wiki Vault\n\nInitialized by weftwise.\n');
    }
    assertCredentialsOutsideVault(getConfig().vaultPath, 'vault');
    assertModelKeyOutsideVault(getConfig().vaultPath, 'vault');
    await git.add('.');
    await git.commit('Initial vault commit');
  }
}

/**
 * Returns the current HEAD SHA of the vault repository.
 */
export async function getVaultHead(): Promise<string> {
  const git = getVaultGit();
  const log = await git.log({ maxCount: 1 });
  return log.latest?.hash ?? '';
}

/**
 * 只保留 `git add` 能匹配的路径：磁盘上存在，或 Git index 中有该路径（或其下）的文件。
 * 从未存在过的 pathspec 会让整次 `git add` fatal，连带其余真实改动都提交不了
 * （见 docs/specs/2026-09-28-vault-commit-missing-paths.md）。
 */
async function filterStageablePaths(files: string[]): Promise<string[]> {
  const vaultRoot = getConfig().vaultPath;
  // 与 ls-files 的输出同一形态（vault 相对、无 ./ 前缀、无尾部 /），前缀比较才成立
  const normalized = [...new Set(files.map((file) =>
    path.posix.normalize(file.replace(/\\/g, '/')).replace(/\/+$/, '')))];
  const missing = normalized.filter((file) => !fs.existsSync(path.join(vaultRoot, file)));
  if (missing.length === 0) return normalized;
  const tracked = await listTrackedVaultFiles(missing);
  const isTracked = (file: string) =>
    tracked.some((t) => t === file || t.startsWith(`${file}/`));
  return normalized.filter((file) => !missing.includes(file) || isTracked(file));
}

/**
 * Stage specified files (or all files if not specified), commit with the given
 * message, and return the resulting commit SHA.
 * If there is nothing to commit, the current HEAD SHA is returned instead.
 * 指定 files 时，从未存在过（磁盘与 index 都没有）的路径会被跳过而非让暂存失败。
 */
export async function commitVaultChanges(
  message: string,
  files?: string[],
): Promise<string> {
  const git = getVaultGit();

  // Stage files
  if (files && files.length > 0) {
    const stageable = await filterStageablePaths(files);
    if (stageable.length > 0) await git.add(stageable);
  } else {
    assertCredentialsOutsideVault(getConfig().vaultPath, 'vault');
    assertModelKeyOutsideVault(getConfig().vaultPath, 'vault');
    await git.add('.');
  }

  // Check status — skip commit if working tree is clean
  const status = await git.status();
  if (status.staged.length === 0) {
    return getVaultHead();
  }

  const result = await git.commit(message);
  // result.commit may be empty on some versions; fall back to HEAD
  return result.commit || (await getVaultHead());
}

/**
 * 只提交当前 Git index，不再执行 `git add`。仅用于已严格校验路径归属的
 * 崩溃重放，避免已删除路径因 pathspec 不匹配而无法提交。
 */
export async function commitStagedVaultChanges(message: string): Promise<string> {
  const git = getVaultGit();
  const status = await git.status();
  if (status.staged.length === 0) return getVaultHead();
  const result = await git.commit(message);
  return result.commit || (await getVaultHead());
}

/**
 * 返回给定 vault-relative 路径中已进入 Git index 的子集。
 * 用 `-z`：默认 `core.quotePath` 会把非 ASCII 与 `"` 转义成带引号的八进制（中文 slug 很常见），
 * 与调用方手里的原始路径对不上。
 */
export async function listTrackedVaultFiles(files: string[]): Promise<string[]> {
  if (files.length === 0) return [];
  const raw = await getVaultGit().raw(['ls-files', '-z', '--', ...files]);
  return raw.split('\0').filter(Boolean);
}

/** 读取当前 Git index 中已 staged 的 vault-relative 路径。 */
export async function listStagedVaultFiles(): Promise<string[]> {
  return (await getVaultGit().status()).staged.map((file) => file.trim()).filter(Boolean);
}

/**
 * 在 `sinceSha..HEAD` 提交范围内查找 commit message 含给定标记的提交，
 * 返回其 SHA；找不到返回 null。`sinceSha` 为空/未提供时检索全部 log。
 *
 * 供崩溃恢复用：并发调度下本 changeset 的提交可能已不是 HEAD（崩溃后
 * 其他任务又正常提交过），标记必须在 preHead 之后的整个范围内查找。
 */
export async function findCommitWithMarker(
  marker: string,
  sinceSha?: string
): Promise<string | null> {
  const git = getVaultGit();
  try {
    const range = sinceSha ? [`${sinceSha}..HEAD`] : [];
    const raw = await git.raw(['log', ...range, '--pretty=format:%H%x1f%s']);
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      const idx = line.indexOf('\x1f');
      if (idx < 0) continue;
      const sha = line.slice(0, idx);
      const subject = line.slice(idx + 1);
      if (subject.includes(marker)) return sha;
    }
    return null;
  } catch {
    // 空仓库（无 HEAD）或非法 range → 视为未找到
    return null;
  }
}

/** 持有 vault 锁。只恢复 Saga 改写的文件，独立保存的原件和来源文件仅撤销暂存。 */
export async function restoreToHead(sha: string, paths: string[], stagedOnly: string[] = []): Promise<void> {
  const git = getVaultGit();
  // Git 提交成功后登记状态失败的同步补偿仍须恢复分支指针，但不能覆盖其他工作树内容。
  if (await getVaultHead() !== sha) await git.reset(['--soft', sha]);
  const staged = [...new Set([...paths, ...stagedOnly])];
  if (!staged.length) return;
  await git.raw(['--literal-pathspecs', 'reset', '-q', sha, '--', ...staged]);
  // 回到原索引后，只有原先受跟踪的变更文件需要检出。新页交给 cleanUntrackedPaths 清理。
  const tracked = await listTrackedVaultFiles(paths.map(file => ':(literal)' + file));
  if (tracked.length) await git.raw(['checkout-index', '--force', '--', ...tracked]);
}

/**
 * Remove untracked files limited to the given vault-relative paths.
 * Needed by rollback: resetting the index does not delete untracked files, and
 * create-entry pages are exactly untracked before their first commit.
 */
export async function cleanUntrackedPaths(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const git = getVaultGit();
  await git.clean('f', ['--', ...paths.map(file => ':(literal)' + file)]);
}

/**
 * Return the contents of a file as it existed at a given commit SHA.
 */
export async function getFileAtCommit(
  filePath: string,
  sha: string,
): Promise<string> {
  const git = getVaultGit();
  // git show <sha>:<path>
  const content = await git.show([`${sha}:${filePath}`]);
  return content;
}

/**
 * Return the unified diff between two commit SHAs.
 */
export async function getDiff(fromSha: string, toSha: string): Promise<string> {
  const git = getVaultGit();
  const diff = await git.diff([fromSha, toSha]);
  return diff;
}

/**
 * Returns true when the vault working tree has no uncommitted changes.
 */
export async function isClean(): Promise<boolean> {
  const git = getVaultGit();
  const status = await git.status();
  return status.isClean();
}

export interface VaultCommit {
  sha: string;
  date: string;
  message: string;
}

/**
 * 解析 `git log --pretty=format:%H%x1f%cI%x1f%s` 的原始输出。
 * 每行一个提交，字段用单元分隔符 \x1f 分隔（正文不会出现该字符）。
 */
export function parseGitLog(raw: string): VaultCommit[] {
  if (!raw) return [];
  const commits: VaultCommit[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\x1f');
    const sha = parts[0];
    if (!sha) continue;
    commits.push({
      sha,
      date: parts[1] ?? '',
      message: parts.slice(2).join('\x1f'),
    });
  }
  return commits;
}

/**
 * 取 vault git 提交日志（最新在前，默认上限 2000 条）。
 * 仅用于给时间线补充显示时间戳/commit message；列表完整性由 operations 表保证。
 */
export async function getVaultLog(limit = 2000): Promise<VaultCommit[]> {
  const git = getVaultGit();
  try {
    const raw = await git.raw([
      'log',
      '-n',
      String(limit),
      '--pretty=format:%H%x1f%cI%x1f%s',
    ]);
    return parseGitLog(raw);
  } catch {
    return [];
  }
}

/**
 * 仅提交列出的已跟踪删除，不触碰其他暂存内容。用于同步 SQLite 事务内的来源清理，
 * 避免异步等待期间同名文件被新上传占用。调用方持 vault 锁，文件已暂存到维护备份。
 */
export function commitRemovedSourceFiles(files: string[], message: string): void {
  const cwd = getConfig().vaultPath;
  if (!files.length || !fs.existsSync(path.join(cwd, '.git'))) return;
  const git = (args: string[]) => execFileSync('git', ['--literal-pathspecs', ...args], {
    cwd, encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const tracked = git(['ls-files', '-z', '--', ...files]).split('\0').filter(Boolean);
  if (tracked.some(file => !files.includes(file))) throw new Error('Unexpected source file');
  if (tracked.length) git(['commit', '--only', '-m', message, '--', ...tracked]);
}

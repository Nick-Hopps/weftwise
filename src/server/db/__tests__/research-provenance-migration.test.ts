import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
let previousDatabasePath: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'research-provenance-schema-'));
  previousDatabasePath = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  vi.resetModules();
});

afterEach(() => {
  process.env.DATABASE_PATH = previousDatabasePath;
  rmSync(dir, { recursive: true, force: true });
});

const NOW = '2026-07-13T00:00:00.000Z';

async function database() {
  const { getRawDb } = await import('../client');
  return getRawDb();
}

function insertSubject(
  db: Awaited<ReturnType<typeof database>>,
  id: string,
  slug: string,
) {
  db.prepare(`
    INSERT INTO subjects (id, slug, name, description, created_at, updated_at)
    VALUES (?, ?, ?, '', ?, ?)
  `).run(id, slug, slug, NOW, NOW);
}

function insertRun(
  db: Awaited<ReturnType<typeof database>>,
  id: string,
  subjectId: string,
  researchJobId: string,
) {
  db.prepare(`
    INSERT INTO research_runs (
      id, subject_id, research_job_id, origin, lint_job_id, topic,
      topics_json, queries_json, candidate_set_hash, status, version,
      created_at, updated_at
    ) VALUES (?, ?, ?, 'topic', NULL, 'topic', '[]', '[]', ?, 'awaiting-approval', 1, ?, ?)
  `).run(id, subjectId, researchJobId, `hash-${id}`, NOW, NOW);
}

describe('Research provenance schema', () => {
  it('创建 provenance 表、审批尝试归档与 Subject maintenance 字段', async () => {
    const db = await database();
    const tables = db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name LIKE 'research_%'
      ORDER BY name
    `).all() as Array<{ name: string }>;
    expect(tables.map((row) => row.name)).toEqual(expect.arrayContaining([
      'research_runs',
      'research_run_findings',
      'research_candidates',
      'research_approvals',
      'research_approval_attempts',
      'research_candidate_ingests',
    ]));

    const subjectColumns = db.prepare(`PRAGMA table_info(subjects)`).all() as Array<{ name: string }>;
    expect(subjectColumns.map((row) => row.name)).toEqual(expect.arrayContaining([
      'maintenance_state',
      'mutation_epoch',
    ]));

    const findingColumns = db.prepare(`PRAGMA table_info(research_run_findings)`).all() as Array<{ name: string }>;
    expect(findingColumns.map((row) => row.name)).toEqual(expect.arrayContaining([
      'snapshot_json',
      'verification_status',
      'verified_at',
      'verification_snapshot_json',
    ]));
  });

  it('拒绝非法状态、decision 与 verification status', async () => {
    const db = await database();
    insertSubject(db, 's1', 'subject-one');

    expect(() => db.prepare(`
      INSERT INTO research_runs (
        id, subject_id, research_job_id, origin, topics_json, queries_json,
        candidate_set_hash, status, version, created_at, updated_at
      ) VALUES ('run-bad', 's1', 'job-bad', 'topic', '[]', '[]', 'h', 'unknown', 1, ?, ?)
    `).run(NOW, NOW)).toThrow();

    insertRun(db, 'run-1', 's1', 'job-1');
    expect(() => db.prepare(`
      INSERT INTO research_run_findings
        (run_id, finding_id, snapshot_json, verification_status)
      VALUES ('run-1', 'finding-1', '{}', 'unknown')
    `).run()).toThrow();
    expect(() => db.prepare(`
      INSERT INTO research_candidates
        (id, run_id, normalized_url, snapshot_json, rank, decision)
      VALUES ('candidate-1', 'run-1', 'https://example.com', '{}', 0, 'unknown')
    `).run()).toThrow();
  });

  it('source identity、researchJobId、run approval 唯一；ingestJobId 可被多条 delivery 共用', async () => {
    const db = await database();
    insertSubject(db, 's1', 'subject-one');
    db.prepare(`
      INSERT INTO sources (id, subject_id, filename, content_hash, metadata_json)
      VALUES ('source-1', 's1', 'a.md', 'hash-a', '{}')
    `).run();
    expect(() => db.prepare(`
      INSERT INTO sources (id, subject_id, filename, content_hash, metadata_json)
      VALUES ('source-2', 's1', 'a.md', 'hash-a', '{}')
    `).run()).toThrow();

    insertRun(db, 'run-1', 's1', 'job-1');
    expect(() => insertRun(db, 'run-2', 's1', 'job-1')).toThrow();
    db.prepare(`
      INSERT INTO research_approvals (
        id, run_id, selected_candidate_ids_json, payload_hash,
        idempotency_key, coordinator_job_id, created_at
      ) VALUES ('approval-1', 'run-1', '[]', 'payload-1', 'key-1', 'coordinator-1', ?)
    `).run(NOW);
    expect(() => db.prepare(`
      INSERT INTO research_approvals (
        id, run_id, selected_candidate_ids_json, payload_hash,
        idempotency_key, coordinator_job_id, created_at
      ) VALUES ('approval-2', 'run-1', '[]', 'payload-2', 'key-2', 'coordinator-2', ?)
    `).run(NOW)).toThrow();

    db.prepare(`
      INSERT INTO research_candidates (
        id, run_id, normalized_url, snapshot_json, rank, decision, approval_id, decided_at
      ) VALUES ('candidate-1', 'run-1', 'https://example.com', '{}', 0, 'approved', 'approval-1', ?)
    `).run(NOW);
    db.prepare(`
      INSERT INTO research_candidate_ingests (
        approval_id, candidate_id, run_id, normalized_url, status,
        ingest_job_id, operation_ids_json, touched_pages_json,
        attempt_count, created_at, updated_at
      ) VALUES ('approval-1', 'candidate-1', 'run-1', 'https://example.com',
        'queued', 'ingest-1', '[]', '[]', 1, ?, ?)
    `).run(NOW, NOW);
    db.prepare(`
      INSERT INTO research_candidates (
        id, run_id, normalized_url, snapshot_json, rank, decision, approval_id, decided_at
      ) VALUES ('candidate-2', 'run-1', 'https://example.com/two', '{}', 1, 'approved', 'approval-1', ?)
    `).run(NOW);
    // 多源 ingest job：同一 run 的多条 delivery 共用一个 ingest_job_id
    expect(() => db.prepare(`
      INSERT INTO research_candidate_ingests (
        approval_id, candidate_id, run_id, normalized_url, status,
        ingest_job_id, operation_ids_json, touched_pages_json,
        attempt_count, created_at, updated_at
      ) VALUES ('approval-1', 'candidate-2', 'run-1', 'https://example.com/two',
        'queued', 'ingest-1', '[]', '[]', 1, ?, ?)
    `).run(NOW, NOW)).not.toThrow();
  });

  it('接受 awaiting-ingest run 状态与 fetched / auth-required / skipped delivery 状态', async () => {
    const db = await database();
    insertSubject(db, 's1', 'subject-one');
    insertRun(db, 'run-1', 's1', 'job-1');
    expect(() => db.prepare(
      `UPDATE research_runs SET status = 'awaiting-ingest' WHERE id = 'run-1'`,
    ).run()).not.toThrow();
    db.prepare(`
      INSERT INTO research_approvals (
        id, run_id, selected_candidate_ids_json, payload_hash,
        idempotency_key, coordinator_job_id, created_at
      ) VALUES ('approval-1', 'run-1', '[]', 'payload-1', 'key-1', 'coordinator-1', ?)
    `).run(NOW);
    for (const [index, status] of ['fetched', 'auth-required', 'skipped'].entries()) {
      db.prepare(`
        INSERT INTO research_candidates (
          id, run_id, normalized_url, snapshot_json, rank, decision, approval_id, decided_at
        ) VALUES (?, 'run-1', ?, '{}', ?, 'approved', 'approval-1', ?)
      `).run(`candidate-${index}`, `https://example.com/${index}`, index, NOW);
      expect(() => db.prepare(`
        INSERT INTO research_candidate_ingests (
          approval_id, candidate_id, run_id, normalized_url, status,
          operation_ids_json, touched_pages_json, attempt_count, created_at, updated_at
        ) VALUES ('approval-1', ?, 'run-1', ?, ?, '[]', '[]', 0, ?, ?)
      `).run(`candidate-${index}`, `https://example.com/${index}`, status, NOW, NOW)).not.toThrow();
    }
  });

  it('存量库（旧 CHECK 与 ingest_job 唯一索引）启动时重建并保留数据', async () => {
    const { default: Database } = await import('better-sqlite3');
    const legacy = new Database(process.env.DATABASE_PATH!);
    legacy.exec(`
      CREATE TABLE subjects (
        id TEXT PRIMARY KEY NOT NULL, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '', augmentation_level TEXT NOT NULL DEFAULT 'standard',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO subjects (id, slug, name, created_at, updated_at) VALUES ('s1', 'one', 'One', '${NOW}', '${NOW}');
      CREATE TABLE research_runs (
        id TEXT PRIMARY KEY NOT NULL,
        subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        research_job_id TEXT NOT NULL,
        origin TEXT NOT NULL CHECK (origin IN ('findings','topic')),
        lint_job_id TEXT, topic TEXT,
        topics_json TEXT NOT NULL DEFAULT '[]', queries_json TEXT NOT NULL DEFAULT '[]',
        candidate_set_hash TEXT NOT NULL,
        status TEXT NOT NULL
          CHECK (status IN ('awaiting-approval','importing','verifying','completed','partial','failed','dismissed','empty')),
        version INTEGER NOT NULL DEFAULT 1, verification_lint_job_id TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT, error_json TEXT
      );
      INSERT INTO research_runs (id, subject_id, research_job_id, origin, topic, candidate_set_hash, status, created_at, updated_at)
      VALUES ('run-old', 's1', 'job-old', 'topic', 'legacy', 'h', 'partial', '${NOW}', '${NOW}');
      CREATE TABLE research_approvals (
        id TEXT PRIMARY KEY NOT NULL,
        run_id TEXT NOT NULL REFERENCES research_runs(id) ON DELETE CASCADE,
        selected_candidate_ids_json TEXT NOT NULL, payload_hash TEXT NOT NULL,
        idempotency_key TEXT NOT NULL, coordinator_job_id TEXT NOT NULL, created_at TEXT NOT NULL
      );
      INSERT INTO research_approvals VALUES ('approval-old', 'run-old', '["c"]', 'p', 'k', 'coord', '${NOW}');
      CREATE UNIQUE INDEX research_approvals_id_run_unique ON research_approvals(id, run_id);
      CREATE TABLE research_candidates (
        id TEXT PRIMARY KEY NOT NULL,
        run_id TEXT NOT NULL REFERENCES research_runs(id) ON DELETE CASCADE,
        normalized_url TEXT NOT NULL, snapshot_json TEXT NOT NULL, rank INTEGER NOT NULL,
        decision TEXT NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending','approved','rejected')),
        approval_id TEXT, decided_at TEXT
      );
      INSERT INTO research_candidates VALUES ('c', 'run-old', 'https://example.com', '{}', 0, 'approved', 'approval-old', '${NOW}');
      CREATE UNIQUE INDEX research_candidates_id_run_unique ON research_candidates(id, run_id);
      CREATE TABLE research_candidate_ingests (
        approval_id TEXT NOT NULL, candidate_id TEXT NOT NULL, run_id TEXT NOT NULL,
        normalized_url TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending','fetching','queued','running','completed','failed')),
        source_id TEXT, ingest_job_id TEXT,
        operation_ids_json TEXT NOT NULL DEFAULT '[]', touched_pages_json TEXT NOT NULL DEFAULT '[]',
        commit_sha TEXT, claim_token TEXT, lease_expires_at TEXT,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT, error_json TEXT,
        PRIMARY KEY (approval_id, candidate_id),
        CONSTRAINT research_candidate_ingests_approval_run_fk
          FOREIGN KEY (approval_id, run_id) REFERENCES research_approvals(id, run_id) ON DELETE CASCADE,
        CONSTRAINT research_candidate_ingests_candidate_run_fk
          FOREIGN KEY (candidate_id, run_id) REFERENCES research_candidates(id, run_id) ON DELETE CASCADE
      );
      INSERT INTO research_candidate_ingests (approval_id, candidate_id, run_id, normalized_url, status, ingest_job_id, commit_sha, created_at, updated_at)
      VALUES ('approval-old', 'c', 'run-old', 'https://example.com', 'completed', 'ingest-old', 'sha', '${NOW}', '${NOW}');
      CREATE UNIQUE INDEX research_candidate_ingests_ingest_job_unique ON research_candidate_ingests(ingest_job_id);
    `);
    legacy.close();

    const db = await database();
    const run = db.prepare(`SELECT status, topic FROM research_runs WHERE id = 'run-old'`).get() as { status: string; topic: string };
    expect(run).toEqual({ status: 'partial', topic: 'legacy' });
    const delivery = db.prepare(
      `SELECT status, ingest_job_id, commit_sha FROM research_candidate_ingests WHERE candidate_id = 'c'`,
    ).get() as { status: string; ingest_job_id: string; commit_sha: string };
    expect(delivery).toEqual({ status: 'completed', ingest_job_id: 'ingest-old', commit_sha: 'sha' });

    expect(() => db.prepare(`UPDATE research_runs SET status = 'awaiting-ingest' WHERE id = 'run-old'`).run()).not.toThrow();
    expect(() => db.prepare(`UPDATE research_candidate_ingests SET status = 'fetched' WHERE candidate_id = 'c'`).run()).not.toThrow();
    const uniqueIndexes = db.prepare(`PRAGMA index_list(research_candidate_ingests)`).all() as Array<{ name: string; unique: number }>;
    expect(uniqueIndexes.find((i) => i.name === 'research_candidate_ingests_ingest_job_unique')).toBeUndefined();
    expect(uniqueIndexes.find((i) => i.name === 'research_candidate_ingests_ingest_job_idx')?.unique).toBe(0);
  });

  it('复合外键拒绝跨 run 的 candidate approval 与 delivery', async () => {
    const db = await database();
    insertSubject(db, 's1', 'subject-one');
    insertRun(db, 'run-1', 's1', 'job-1');
    insertRun(db, 'run-2', 's1', 'job-2');
    db.prepare(`
      INSERT INTO research_approvals (
        id, run_id, selected_candidate_ids_json, payload_hash,
        idempotency_key, coordinator_job_id, created_at
      ) VALUES ('approval-1', 'run-1', '[]', 'payload-1', 'key-1', 'coordinator-1', ?)
    `).run(NOW);

    expect(() => db.prepare(`
      INSERT INTO research_candidates (
        id, run_id, normalized_url, snapshot_json, rank, decision, approval_id, decided_at
      ) VALUES ('candidate-cross', 'run-2', 'https://example.com/cross', '{}', 0,
        'approved', 'approval-1', ?)
    `).run(NOW)).toThrow();

    db.prepare(`
      INSERT INTO research_candidates (
        id, run_id, normalized_url, snapshot_json, rank, decision
      ) VALUES ('candidate-2', 'run-2', 'https://example.com/two', '{}', 0, 'pending')
    `).run();
    expect(() => db.prepare(`
      INSERT INTO research_candidate_ingests (
        approval_id, candidate_id, run_id, normalized_url, status,
        operation_ids_json, touched_pages_json, attempt_count, created_at, updated_at
      ) VALUES ('approval-1', 'candidate-2', 'run-2', 'https://example.com/two',
        'pending', '[]', '[]', 0, ?, ?)
    `).run(NOW, NOW)).toThrow();
  });
});

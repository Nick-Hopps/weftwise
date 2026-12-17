import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockResolve = vi.fn();
const mockAgentic = vi.fn();
const mockAccessedToContext = vi.fn();
const mockExtractCitations = vi.fn();
const mockExtractWebCitations = vi.fn();
const mockAssessCoverage = vi.fn();
const mockClassifyQueryIntent = vi.fn();
const mockQueryModeForIntent = vi.fn();
const mockResolveDirectReenrichTarget = vi.fn();
const mockCreateWorkflowPreview = vi.fn();
const mockCreate = vi.fn();
const mockGet = vi.fn();
const mockListMsgs = vi.fn();
const mockAppend = vi.fn();
const mockTouch = vi.fn();
const mockEnqueue = vi.fn();
const mockRunQuery = vi.fn();
const mockGetPageBySlug = vi.fn();
const mockGetSource = vi.fn();
const readWikiBody = vi.fn();
vi.mock('@/server/wiki/wiki-store', () => ({
  readPageInSubject: (...args: unknown[]) => readWikiBody(...args),
}));
vi.mock('@/server/db/repos/sources-repo', () => ({
  getSource: (id: string) => mockGetSource(id),
}));
const mockAppendEvidence = vi.fn();

vi.mock('@/server/middleware/auth', () => ({ requireAuth: () => null, requireCsrf: () => null }));
vi.mock('@/server/middleware/subject', () => ({
  resolveSubjectFromRequest: (req: unknown, opts?: unknown) => mockResolve(req, opts),
}));
vi.mock('@/server/jobs/queue', () => ({ enqueue: (...a: unknown[]) => mockEnqueue(...a) }));
vi.mock('@/server/services/query-service', () => ({
  streamAgenticQuery: (...a: unknown[]) => mockAgentic(...a),
  accessedToContext: (...a: unknown[]) => mockAccessedToContext(...a),
  runQuery: (...a: unknown[]) => mockRunQuery(...a),
  assessCoverageInBackground: (...a: unknown[]) => mockAssessCoverage(...a),
  NO_QUERY_CONTEXT_ANSWER: 'NO_CONTEXT',
}));
vi.mock('@/server/services/citation-extract', () => ({
  extractCitationsFromAnswer: (...a: unknown[]) => mockExtractCitations(...a),
  extractWebCitationsFromAnswer: (...a: unknown[]) => mockExtractWebCitations(...a),
}));
vi.mock('@/server/services/query-intent', () => ({
  classifyQueryIntent: (...a: unknown[]) => mockClassifyQueryIntent(...a),
  queryModeForIntent: (...a: unknown[]) => mockQueryModeForIntent(...a),
  resolveDirectReenrichTarget: (...a: unknown[]) => mockResolveDirectReenrichTarget(...a),
}));
vi.mock('@/server/services/pending-action-service', () => ({
  createPendingWorkflowActionPreview: (...a: unknown[]) => mockCreateWorkflowPreview(...a),
}));
vi.mock('@/server/services/conversation-title', () => ({
  deriveConversationTitle: (q: string) => `T:${q.slice(0, 5)}`,
}));
vi.mock('@/server/db/repos/conversations-repo', () => ({
  createConversation: (s: unknown, t: unknown) => mockCreate(s, t),
  getConversation: (id: unknown) => mockGet(id),
  listMessages: (id: unknown) => mockListMsgs(id),
  appendMessage: (...a: unknown[]) => mockAppend(...a),
  touchConversation: (id: unknown) => mockTouch(id),
}));
vi.mock('@/server/db/repos/pages-repo', () => ({
  getPageBySlug: (...a: unknown[]) => mockGetPageBySlug(...a),
}));
vi.mock('@/server/middleware/user', () => ({ resolveUserId: () => 'local' }));
vi.mock('@/server/db/repos/evidence-repo', () => ({
  appendEvidence: (...a: unknown[]) => mockAppendEvidence(...a),
}));

import { POST } from '../route';

function call(body: unknown) {
  return POST(new NextRequest('http://localhost/api/query', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  }));
}

async function readSSE(res: Response): Promise<string> {
  return await new Response(res.body).text();
}

beforeEach(() => {
  mockResolve.mockReset();
  mockResolve.mockReturnValue({ subject: { id: 's1', slug: 'general' }, error: null });
  mockAgentic.mockReset();
  mockAgentic.mockReturnValue({
    stream: {
      fullStream: (async function* () {
        yield { type: 'text-delta', text: 'hello' } as const;
        yield { type: 'finish' } as const;
      })(),
    },
    accessed: { meta: new Map(), bodies: new Map() },
  });
  mockAccessedToContext.mockReset();
  mockAccessedToContext.mockReturnValue([]);
  mockExtractCitations.mockReset();
  mockExtractCitations.mockReturnValue([]);
  mockExtractWebCitations.mockReset();
  mockExtractWebCitations.mockReturnValue([]);
  mockAssessCoverage.mockReset();
  mockClassifyQueryIntent.mockReset().mockResolvedValue({
    intent: 'read',
    targetPage: { reference: 'none', slug: null },
  });
  mockQueryModeForIntent.mockReset().mockImplementation((result: { intent: string }) =>
    result.intent === 'image-insert'
      ? 'image-insert'
      : result.intent === 'propose' || result.intent === 'direct-reenrich'
        ? 'propose'
        : 'read',
  );
  mockResolveDirectReenrichTarget.mockReset().mockReturnValue(null);
  mockCreateWorkflowPreview.mockReset();
  mockCreate.mockReset();
  mockCreate.mockImplementation((s: string) => ({ id: 'new-conv', subjectId: s, title: 'T', createdAt: 't', updatedAt: 't' }));
  mockGet.mockReset();
  mockListMsgs.mockReset();
  mockListMsgs.mockReturnValue([]);
  mockAppend.mockReset();
  mockTouch.mockReset();
  mockEnqueue.mockReset().mockReturnValue({ id: 'job-x' });
  mockRunQuery.mockReset();
  mockGetPageBySlug.mockReset().mockReturnValue({ title: 'Page A' });
  mockAppendEvidence.mockReset();
});

describe('POST /api/query 保存到 Wiki', () => {
  it('已有回答 save-only → 仅入队 subject-scoped job，并返回 202/jobId', async () => {
    const citations = [{ pageSlug: 'page-a', excerpt: 'Excerpt A' }];

    const res = await call({
      saveAsPage: true,
      pageTitle: 'Saved Answer',
      answer: 'Answer body',
      citations,
      subjectId: 's1',
    });

    expect(res.status).toBe(202);
    await expect(res.json()).resolves.toMatchObject({
      jobId: 'job-x',
      answer: 'Answer body',
      citations,
      subjectId: 's1',
    });
    expect(mockEnqueue).toHaveBeenCalledWith(
      'save-to-wiki',
      {
        answer: 'Answer body',
        title: 'Saved Answer',
        citations,
        // 未携带 web 来源时显式落空数组，worker 侧无需区分「缺字段」与「无来源」
        webCitations: [],
        subjectId: 's1',
      },
      's1',
    );
    expect(mockRunQuery).not.toHaveBeenCalled();
    expect(mockAgentic).not.toHaveBeenCalled();
  });

  it('question + saveAsPage → 用生成的 answer/citations 入队并返回 saveJobId', async () => {
    const citations = [{ pageSlug: 'page-b', excerpt: 'Excerpt B' }];
    mockRunQuery.mockResolvedValue({
      answer: 'Generated answer',
      citations,
      savedAsPage: null,
    });

    const res = await call({
      question: 'Generate an answer',
      saveAsPage: true,
      pageTitle: 'Generated Page',
      subjectId: 's1',
    });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      answer: 'Generated answer',
      citations,
      saveJobId: 'job-x',
      subjectId: 's1',
    });
    expect(mockRunQuery).toHaveBeenCalledWith(
      'Generate an answer',
      { id: 's1', slug: 'general' },
      undefined,
    );
    expect(mockEnqueue).toHaveBeenCalledWith(
      'save-to-wiki',
      {
        answer: 'Generated answer',
        title: 'Generated Page',
        citations,
        subjectId: 's1',
      },
      's1',
    );
  });

  it('save-only 缺 answer 且缺 question → 400，不入队', async () => {
    const res = await call({ saveAsPage: true, pageTitle: 'Incomplete', subjectId: 's1' });

    expect(res.status).toBe(400);
    expect(mockEnqueue).not.toHaveBeenCalled();
  });
});

describe('POST /api/query 流式持久化', () => {
  it('无 conversationId → 创建会话，done 回传新 id，落库 user+assistant', async () => {
    const res = await call({ question: '你好世界', subjectId: 's1' });
    const sse = await readSSE(res);
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(sse).toContain('event: done');
    expect(sse).toContain('new-conv');
    expect(mockAppend).toHaveBeenCalledTimes(2);
    expect(mockTouch).toHaveBeenCalledWith('new-conv');
  });

  it('用户引用由服务端绑定当前 Subject/page 后随用户消息持久化', async () => {
    const res = await call({
      question: 'Use this excerpt as context:\n> 引用原文\n\nQuestion: 解释它',
      userQuestion: '解释它',
      pageSlug: 'page-a',
      subjectId: 's1',
      messageReferences: [{ section: '原理', excerpt: '引用原文' }],
    });
    await readSSE(res);

    expect(mockAppend).toHaveBeenNthCalledWith(
      1,
      'new-conv',
      'user',
      '解释它',
      JSON.stringify([{
        pageSlug: 'page-a',
        pageTitle: 'Page A',
        subjectSlug: 'general',
        section: '原理',
        excerpt: '引用原文',
      }]),
    );
  });

  it('用户引用缺少当前 pageSlug 时拒绝且不创建会话', async () => {
    const res = await call({
      question: '解释它',
      subjectId: 's1',
      messageReferences: [{ section: null, excerpt: '引用原文' }],
    });

    expect(res.status).toBe(400);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockAppend).not.toHaveBeenCalled();
  });

  it('传跨 subject 的 conversationId → 当作新会话（create 被调）', async () => {
    mockGet.mockReturnValue({ id: 'c-other', subjectId: 's2', title: 'X', createdAt: 't', updatedAt: 't' });
    const res = await call({ question: '问题', subjectId: 's1', conversationId: 'c-other' });
    await readSSE(res);
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockAppend).toHaveBeenCalled();
  });

  it('有效同 subject conversationId → 不创建，载历史，done 回传该 id', async () => {
    mockGet.mockReturnValue({ id: 'c1', subjectId: 's1', title: 'A', createdAt: 't', updatedAt: 't' });
    const res = await call({ question: '追问', subjectId: 's1', conversationId: 'c1' });
    const sse = await readSSE(res);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockListMsgs).toHaveBeenCalledWith('c1');
    expect(sse).toContain('c1');
    expect(mockTouch).toHaveBeenCalledWith('c1');
  });

  it('active Subject 为空仍进入工具循环，以允许跨主题检索', async () => {
    const res = await call({ question: '随便问问', subjectId: 's1' });
    const sse = await readSSE(res);
    expect(mockAgentic).toHaveBeenCalledTimes(1);
    expect(sse).toContain('hello');
    expect(sse).toContain('event: done');
    expect(mockAppend).toHaveBeenCalledTimes(2); // 仍落库一轮
    expect(mockAssessCoverage).toHaveBeenCalled();
    expect(mockExtractCitations).toHaveBeenCalled();
  });

  it.each(['abort', 'partial-abort', 'truncated'])('未成功结束的流 %s 不落库、不回落', async mode => {
    mockAgentic.mockReturnValue({
      stream: { fullStream: (async function* () {
        if (mode !== 'abort') yield { type: 'text-delta', text: 'half' };
        if (mode !== 'truncated') yield { type: 'abort' };
      })() },
      accessed: {},
    });
    const sse = await readSSE(await call({ question: 'test' }));
    expect(sse).toContain('event: error');
    expect(sse).not.toMatch(/event: done|NO_CONTEXT/);
    expect(mockAppend).not.toHaveBeenCalled();
    expect(mockAssessCoverage).not.toHaveBeenCalled();
  });

  it('正常空流 → 回落 NO_CONTEXT，并按成功终态持久化、发送 done、评估 coverage', async () => {
    mockAgentic.mockReturnValue({
      stream: {
        fullStream: (async function* () {
          yield { type: 'finish' };
        })(),
      },
      accessed: { meta: new Map(), bodies: new Map() },
    });

    const res = await call({ question: '没有命中', subjectId: 's1' });
    const sse = await readSSE(res);

    expect(sse).toContain('event: answer-delta');
    expect(sse).toContain('NO_CONTEXT');
    expect(sse).toContain('event: citations');
    expect(sse).toContain('event: done');
    expect(sse).not.toContain('event: error');
    expect(mockExtractCitations).toHaveBeenCalledWith('NO_CONTEXT', expect.anything(), 'general');
    expect(mockAppend).toHaveBeenCalledTimes(2);
    expect(mockTouch).toHaveBeenCalledWith('new-conv');
    expect(mockAssessCoverage).toHaveBeenCalledWith(
      { id: 's1', slug: 'general' },
      '没有命中',
      'NO_CONTEXT',
    );
  });

  it('error part 是裸对象（网关形态）→ SSE 给出真实错误文本而非 [object Object]', async () => {
    mockAgentic.mockReturnValue({
      stream: {
        fullStream: (async function* () {
          // @ai-sdk/openai 的 error part 载荷是裸对象，不是 Error
          yield {
            type: 'error',
            error: { message: 'upstream connection closed', type: 'server_error', code: 524 },
          } as const;
        })(),
      },
      accessed: { meta: new Map(), bodies: new Map() },
    });

    const res = await call({ question: '触发网关错误', subjectId: 's1' });
    const sse = await readSSE(res);

    expect(sse.match(/event: error/g)).toHaveLength(1);
    expect(sse).not.toContain('[object Object]');
    expect(sse).toContain('upstream connection closed');
    expect(sse).toContain('524');
  });

  it('error part 裸对象里内联的凭证不得经 SSE 送到浏览器', async () => {
    mockAgentic.mockReturnValue({
      stream: {
        fullStream: (async function* () {
          yield {
            type: 'error',
            error: { message: 'rejected: Bearer sk-live-abcdefgh', api_token: 'HHH-secret' },
          } as const;
        })(),
      },
      accessed: { meta: new Map(), bodies: new Map() },
    });

    const res = await call({ question: '触发凭证回显', subjectId: 's1' });
    const sse = await readSSE(res);

    expect(sse).not.toContain('sk-live-abcdefgh');
    expect(sse).not.toContain('HHH-secret');
  });

  it('fullStream error part → 只发一次错误终态，不回落、不持久化、不评估 coverage', async () => {
    mockAgentic.mockReturnValue({
      stream: {
        fullStream: (async function* () {
          yield { type: 'tool-call', toolName: 'wiki.search', input: { query: 'x' } } as const;
          yield { type: 'error', error: new Error('tool execution failed') } as const;
        })(),
      },
      accessed: { meta: new Map(), bodies: new Map() },
    });

    const res = await call({ question: '触发工具失败', subjectId: 's1' });
    const sse = await readSSE(res);

    expect(sse.match(/event: error/g)).toHaveLength(1);
    expect(sse).toContain('tool execution failed');
    expect(sse).not.toContain('NO_CONTEXT');
    expect(sse).not.toContain('event: citations');
    expect(sse).not.toContain('event: done');
    expect(mockExtractCitations).not.toHaveBeenCalled();
    expect(mockAppend).not.toHaveBeenCalled();
    expect(mockTouch).not.toHaveBeenCalled();
    expect(mockAssessCoverage).not.toHaveBeenCalled();
  });

  it('fullStream 在部分文本后抛错 → 保留已发送 delta，但不把部分回答按成功终态收口', async () => {
    mockAgentic.mockReturnValue({
      stream: {
        fullStream: (async function* () {
          yield { type: 'text-delta', text: '部分回答' } as const;
          throw new Error('stream interrupted');
        })(),
      },
      accessed: { meta: new Map(), bodies: new Map() },
    });

    const res = await call({ question: '触发流中断', subjectId: 's1' });
    const sse = await readSSE(res);

    expect(sse).toContain('部分回答');
    expect(sse.match(/event: error/g)).toHaveLength(1);
    expect(sse).toContain('stream interrupted');
    expect(sse).not.toContain('event: citations');
    expect(sse).not.toContain('event: done');
    expect(mockExtractCitations).not.toHaveBeenCalled();
    expect(mockAppend).not.toHaveBeenCalled();
    expect(mockAssessCoverage).not.toHaveBeenCalled();
  });

  it('streamAgenticQuery 初始化抛错 → 只发错误终态，不产生任何成功副作用', async () => {
    mockAgentic.mockImplementation(() => {
      throw new Error('stream setup failed');
    });

    const res = await call({ question: '触发初始化失败', subjectId: 's1' });
    const sse = await readSSE(res);

    expect(sse.match(/event: error/g)).toHaveLength(1);
    expect(sse).toContain('stream setup failed');
    expect(sse).not.toContain('event: answer-delta');
    expect(sse).not.toContain('event: citations');
    expect(sse).not.toContain('event: done');
    expect(mockExtractCitations).not.toHaveBeenCalled();
    expect(mockAppend).not.toHaveBeenCalled();
    expect(mockTouch).not.toHaveBeenCalled();
    expect(mockAssessCoverage).not.toHaveBeenCalled();
  });

  it('工具循环路径 → 透传 answer-delta，citations 来自确定性解析，done 不带 coverageSufficient', async () => {
    mockExtractCitations.mockReturnValue([{ pageSlug: 'foo', excerpt: 'bar' }]);
    const res = await call({ question: '你好', subjectId: 's1' });
    const sse = await readSSE(res);
    expect(mockAgentic).toHaveBeenCalledTimes(1);
    expect(sse).toContain('hello');
    expect(mockExtractCitations).toHaveBeenCalledWith('hello', expect.anything(), 'general');
    expect(sse).toContain('event: citations');
    expect(sse).toContain('"pageSlug":"foo"');

    const doneEventBlock = sse.slice(sse.indexOf('event: done'));
    expect(doneEventBlock).not.toContain('coverageSufficient');

    expect(mockAssessCoverage).toHaveBeenCalledTimes(1);
    expect(mockAssessCoverage).toHaveBeenCalledWith(
      { id: 's1', slug: 'general' },
      '你好',
      'hello',
    );
    expect(mockAgentic).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'read',
      conversationId: 'new-conv',
    }));
  });

  it('明确写入意图 → 传 propose 模式并推送 pending-action 事件', async () => {
    const action = {
      actionId: 'a1',
      conversationId: 'new-conv',
      operation: 'delete',
      status: 'pending',
    };
    mockAgentic.mockImplementation((opts: unknown) => {
      const onPendingAction = (opts as { onPendingAction?: (value: unknown) => void }).onPendingAction;
      onPendingAction?.(action);
      return {
        stream: {
          fullStream: (async function* () {
            yield { type: 'text-delta', text: '请审批' } as const;
            yield { type: 'finish' } as const;
          })(),
        },
        accessed: { meta: new Map(), bodies: new Map() },
      };
    });
    mockClassifyQueryIntent.mockResolvedValue({
      intent: 'propose',
      targetPage: { reference: 'none', slug: null },
    });

    const res = await call({ question: '删除旧页面', subjectId: 's1' });
    const sse = await readSSE(res);

    expect(mockAgentic).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'propose',
      conversationId: 'new-conv',
      onPendingAction: expect.any(Function),
    }));
    expect(sse).toContain('event: pending-action');
    expect(sse).toContain(`data: ${JSON.stringify(action)}`);
  });

  it('canonical 选区的 LLM 配图意图开启专用 propose 工具', async () => {
    const selection = {
      quote: '选中的概念',
      section: '原理',
      blockStart: 10,
      blockEnd: 40,
    };
    mockClassifyQueryIntent.mockResolvedValue({
      intent: 'image-insert',
      targetPage: { reference: 'none', slug: null },
    });

    const res = await call({
      question: 'Use these excerpts as context:\n> 坐标系说明\n\nQuestion: 在这下面生成一张图片说明',
      userQuestion: '在这下面生成一张图片说明',
      pageSlug: 'page-a',
      subjectId: 's1',
      selection,
    });
    await readSSE(res);

    expect(mockClassifyQueryIntent).toHaveBeenCalledWith(
      '在这下面生成一张图片说明',
      { phase: 'request', hasSelection: true, hasCurrentPage: true },
    );
    expect(mockAgentic).toHaveBeenCalledWith(expect.objectContaining({
      currentPageSlug: 'page-a',
      selection,
      mode: 'image-insert',
    }));
  });

  it('canonical 选区的普通问答保持 read 且不开放配图工具', async () => {
    const res = await call({
      question: 'Use this excerpt as context:\n> 坐标系说明\n\nQuestion: 解释一下这段内容',
      userQuestion: '解释一下这段内容',
      pageSlug: 'page-a',
      subjectId: 's1',
      selection: {
        quote: '坐标系说明',
        section: null,
        blockStart: 0,
        blockEnd: 20,
      },
    });
    await readSSE(res);

    expect(mockClassifyQueryIntent).toHaveBeenCalledWith(
      '解释一下这段内容',
      { phase: 'request', hasSelection: true, hasCurrentPage: true },
    );
    expect(mockQueryModeForIntent).toHaveBeenCalledWith(expect.objectContaining({ intent: 'read' }));
    expect(mockAgentic).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'read',
    }));
  });


  it('明确 re-enrich 命令直接生成审批预览，不等待 Query LLM', async () => {
    const action = {
      actionId: 'reenrich-a1',
      conversationId: 'new-conv',
      operation: 'workflow-reenrich-start',
      status: 'pending',
    };
    const directIntent = {
      intent: 'direct-reenrich',
      targetPage: { reference: 'current-page', slug: null },
    };
    mockClassifyQueryIntent.mockResolvedValue(directIntent);
    mockResolveDirectReenrichTarget.mockReturnValue('page-a');
    mockCreateWorkflowPreview.mockResolvedValue(action);

    const res = await call({
      question: '重新丰富当前页面',
      pageSlug: 'page-a',
      subjectId: 's1',
    });
    const sse = await readSSE(res);

    expect(mockResolveDirectReenrichTarget).toHaveBeenCalledWith(directIntent, 'page-a');

    expect(mockCreateWorkflowPreview).toHaveBeenCalledWith({
      conversationId: 'new-conv',
      subject: { id: 's1', slug: 'general' },
      input: {
        operation: 'workflow-reenrich-start',
        payload: { slug: 'page-a' },
      },
    });
    expect(mockAgentic).not.toHaveBeenCalled();
    expect(mockAssessCoverage).not.toHaveBeenCalled();
    expect(sse).toContain('event: pending-action');
    expect(sse).toContain('reenrich-a1');
    expect(sse).toContain('event: answer-delta');
    expect(sse).toContain('event: done');
    expect(mockAppend).toHaveBeenCalledTimes(2);
  });

  it('重置请求返回专用确认事件，不进入 Query 工具循环', async () => {
    mockClassifyQueryIntent.mockResolvedValue({
      intent: 'reset-request',
      targetPage: { reference: 'none', slug: null },
    });

    const res = await call({ question: '清空这个知识库', subjectId: 's1' });
    const sse = await readSSE(res);

    expect(sse).toContain('event: reset-confirmation');
    expect(sse).toContain('"decision":"requested"');
    expect(sse).toContain('event: done');
    expect(mockAgentic).not.toHaveBeenCalled();
    expect(mockAppend).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['reset-confirm', 'confirm'],
    ['reset-cancel', 'cancel'],
    ['reset-unclear', 'unclear'],
  ] as const)('重置确认上下文把 %s 映射为 SSE decision=%s', async (intent, decision) => {
    mockClassifyQueryIntent.mockResolvedValue({
      intent,
      targetPage: { reference: 'none', slug: null },
    });

    const res = await call({
      question: '继续',
      userQuestion: '继续',
      intentContext: 'reset-confirmation',
      subjectId: 's1',
    });
    const sse = await readSSE(res);

    expect(mockClassifyQueryIntent).toHaveBeenCalledWith(
      '继续',
      { phase: 'reset-confirmation', hasSelection: false, hasCurrentPage: false },
    );
    expect(sse).toContain('event: reset-confirmation');
    expect(sse).toContain(`"decision":"${decision}"`);
    expect(sse).toContain('event: done');
    expect(mockAgentic).not.toHaveBeenCalled();
  });
});

describe('POST /api/query —— D2 选区追问 / D3 引用命中证据', () => {
  const kindsOf = () =>
    mockAppendEvidence.mock.calls.map((c) => (c[0] as { kind: string }).kind);

  it('每条 messageReference 追加一条 selection-ask，anchor = section', async () => {
    await readSSE(await call({
      question: 'q',
      pageSlug: 'alpha',
      messageReferences: [{ section: 'Chain rule', excerpt: '这段没看懂' }],
    }));

    expect(mockAppendEvidence).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'local',
      subjectId: 's1',
      slug: 'alpha',
      kind: 'selection-ask',
      anchor: 'Chain rule',
    }));
  });

  it('无 section 的选区落 anchor: null，不落空串', async () => {
    await readSSE(await call({
      question: 'q',
      pageSlug: 'alpha',
      messageReferences: [{ section: null, excerpt: '这段没看懂' }],
    }));
    expect(mockAppendEvidence).toHaveBeenCalledWith(expect.objectContaining({ anchor: null }));
  });

  it('回答引用命中追加 citation-hit', async () => {
    mockExtractCitations.mockReturnValue([{ pageSlug: 'beta', excerpt: 'x' }]);
    await readSSE(await call({ question: 'q' }));

    expect(mockAppendEvidence).toHaveBeenCalledWith(expect.objectContaining({
      subjectId: 's1',
      slug: 'beta',
      kind: 'citation-hit',
    }));
  });

  it('跨 subject 引用不记 —— 否则等于凭空造一条指向不存在页面的证据', async () => {
    mockExtractCitations.mockReturnValue([
      { pageSlug: 'beta', excerpt: 'x', subjectSlug: 'general' },
      { pageSlug: 'foreign', excerpt: 'y', subjectSlug: 'other-subject' },
    ]);
    await readSSE(await call({ question: 'q' }));

    const slugs = mockAppendEvidence.mock.calls.map((c) => (c[0] as { slug: string }).slug);
    expect(slugs).toContain('beta');
    expect(slugs).not.toContain('foreign');
  });

  it('无选区无引用时不产生任何证据（零证据回归）', async () => {
    await readSSE(await call({ question: 'q' }));
    expect(kindsOf()).toEqual([]);
  });

  it('证据写入抛错时 SSE 主响应不变', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockExtractCitations.mockReturnValue([{ pageSlug: 'beta', excerpt: 'x' }]);
    mockAppendEvidence.mockImplementation(() => { throw new Error('db locked'); });

    const sse = await readSSE(await call({ question: 'q' }));
    expect(sse).toContain('event: citations');
    expect(sse).toContain('event: done');
    expect(sse).not.toContain('event: error');
  });
});

describe('POST /api/query — 网页来源', () => {
  const WEB = [{ url: 'https://sqlite.org/wal.html', title: 'WAL 官方文档' }];

  it('citations 事件同时携带 wiki 与 web 两个数组', async () => {
    mockExtractCitations.mockReturnValue([{ pageSlug: 'foo', excerpt: 'bar' }]);
    mockExtractWebCitations.mockReturnValue(WEB);

    const sse = await readSSE(await call({ question: '你好', subjectId: 's1' }));

    expect(mockExtractWebCitations).toHaveBeenCalledWith('hello', expect.anything());
    const citationsBlock = sse.slice(sse.indexOf('event: citations'));
    expect(citationsBlock).toContain('"pageSlug":"foo"');
    expect(citationsBlock).toContain('"url":"https://sqlite.org/wal.html"');
    expect(citationsBlock).toContain('"title":"WAL 官方文档"');
  });

  it('落库把 wiki 与 web 条目写进同一个 citations 数组（不加迁移）', async () => {
    mockExtractCitations.mockReturnValue([{ pageSlug: 'foo', excerpt: 'bar' }]);
    mockExtractWebCitations.mockReturnValue(WEB);

    await readSSE(await call({ question: '你好', subjectId: 's1' }));

    const assistantCall = mockAppend.mock.calls.find((args) => args[2] === 'hello');
    expect(assistantCall).toBeDefined();
    expect(JSON.parse(assistantCall![3] as string)).toEqual([
      { pageSlug: 'foo', excerpt: 'bar' },
      { url: 'https://sqlite.org/wal.html', title: 'WAL 官方文档' },
    ]);
  });

  it('web 条目不产生掌握度证据（没有 slug 可归属）', async () => {
    mockExtractCitations.mockReturnValue([]);
    mockExtractWebCitations.mockReturnValue(WEB);

    await readSSE(await call({ question: '你好', subjectId: 's1' }));

    expect(mockAppendEvidence).not.toHaveBeenCalled();
  });

  it('短路分支（reset 请求）的 citations 事件也带空 webCitations，事件形状恒定', async () => {
    mockClassifyQueryIntent.mockResolvedValue({
      intent: 'reset-request',
      targetPage: { reference: 'none', slug: null },
    });

    const sse = await readSSE(await call({ question: '重置 wiki', subjectId: 's1' }));

    const citationsBlock = sse.slice(sse.indexOf('event: citations'));
    expect(citationsBlock).toContain('"webCitations":[]');
  });

  it('save-only 模式把 webCitations 原样带进 job params', async () => {
    mockEnqueue.mockReturnValue({ id: 'job-1' });

    await call({
      saveAsPage: true,
      pageTitle: '标题',
      answer: 'A',
      citations: [{ pageSlug: 'p', excerpt: 'e' }],
      webCitations: WEB,
      subjectId: 's1',
    });

    expect(mockEnqueue).toHaveBeenCalledWith(
      'save-to-wiki',
      expect.objectContaining({ webCitations: WEB }),
      's1',
    );
  });
});

describe('显式引用不依附于当前文章', () => {
  it('切换文章或移除当前页后，保留选文出处。来源文件不生成页面掌握度证据', async () => {
    mockGetSource.mockReturnValue({ id: 'doc', subjectId: 's1', metadataJson: '{}', filename: 'Lecture.md' });
    const result = await call({
      question: 'Explain the excerpts',
      userQuestion: 'Explain',
      subjectId: 's1',
      messageReferences: [
        { pageSlug: 'page-a', section: 'Notes', excerpt: 'Original page' },
        { sourceId: 'doc', section: null, excerpt: 'Original file' },
      ],
    });
    expect(result.status).toBe(200);
    await readSSE(result);
    expect(mockGetPageBySlug).toHaveBeenCalledWith('s1', 'page-a');
    const stored = JSON.parse(mockAppend.mock.calls[0][3]);
    expect(stored).toEqual([
      {
        pageSlug: 'page-a',
        pageTitle: 'Page A',
        subjectSlug: 'general',
        section: 'Notes',
        excerpt: 'Original page',
      },
      {
        sourceId: 'doc',
        sourceTitle: 'Lecture.md',
        subjectSlug: 'general',
        section: null,
        excerpt: 'Original file',
      },
    ]);
    expect(
      mockAppendEvidence.mock.calls.filter(([e]) => e.kind === 'selection-ask').map(([e]) => e.slug),
    ).toEqual(['page-a']);
  });

  it('明确来源不错误归到一起发送的当前文章，标题以本主题文件为准', async () => {
    mockGetSource.mockReturnValue({ id: 'doc', subjectId: 's1', filename: 'Lecture.md', metadataJson: '{}' });
    const result = await call({
      question: 'Why?',
      subjectId: 's1',
      pageSlug: 'other',
      messageReferences: [{ sourceId: 'doc', section: null, excerpt: 'A passage' }],
    });
    expect(result.status).toBe(200);
    await readSSE(result);
    expect(JSON.parse(mockAppend.mock.calls[0][3])[0]).toMatchObject({ sourceTitle: 'Lecture.md' });
    expect(mockAppendEvidence.mock.calls.some(([e]) => e.kind === 'selection-ask')).toBe(false);
  });

  it.each([
    { sourceId: 'absent' },
    { sourceId: 'foreign' },
    { pageSlug: 'removed' },
    { pageSlug: 'bad', sourceId: 'ambiguous' },
  ])('拒绝缺失、跨主题或二义性引用 %o，不创建会话', async (identity) => {
    mockGetSource.mockReturnValue(
      identity.sourceId === 'foreign' ? { subjectId: 's2', filename: 'other.md' } : null,
    );
    mockGetPageBySlug.mockReturnValue(null);
    const result = await call({
      question: 'Why?',
      subjectId: 's1',
      pageSlug: 'current',
      messageReferences: [{ ...identity, section: null, excerpt: 'Maybe' }],
    });
    expect(result.status).toBe(400);
    if (identity.sourceId !== 'ambiguous')
      expect(await result.json()).toMatchObject({ code: 'REFERENCE_UNAVAILABLE' });
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockAgentic).not.toHaveBeenCalled();
  });
});

it('等长正文替换后拒绝旧坐标，未创建会话、调用模型或触发审批', async () => {
  const { createHash } = await import('node:crypto');
  const selection = { quote: 'AAAA', section: null, blockStart: 0, blockEnd: 4,
    sourceVersion: createHash('sha256').update('AAAA').digest('hex') };
  const query = { question: 'Draw', subjectId: 's1', pageSlug: 'page-a', selection };
  readWikiBody.mockReturnValue({ body: 'BBBB' });
  const res = await call(query);
  expect(res.status).toBe(409);
  expect((await res.json()).code).toBe('SELECTION_CHANGED');
  expect(mockAgentic).not.toHaveBeenCalled();
  expect(mockClassifyQueryIntent).not.toHaveBeenCalled();
  expect(mockCreate).not.toHaveBeenCalled();
  readWikiBody.mockReturnValue({ body: 'AAAA' });
  await readSSE(await call(query));
  expect(mockAgentic).toHaveBeenCalledWith(expect.objectContaining({ selection }));
});

it('一次性问答同时传入过期选文也先检查原文，没有调用模型或入队', async () => {
  readWikiBody.mockReturnValue({ body: 'BBBB' });
  mockRunQuery.mockResolvedValueOnce({ answer: 'unexpected', citations: [], webCitations: [] });
  const res = await call({ saveAsPage: true, question: 'Explain', pageTitle: 'New article', pageSlug: 'page-a',
    selection: { quote: 'AAAA', section: null, blockStart: 0, blockEnd: 4, sourceVersion: 'a'.repeat(64) },
  });
  expect(res.status).toBe(409);
  expect(mockRunQuery).not.toHaveBeenCalled();
  expect(mockEnqueue).not.toHaveBeenCalled();
});

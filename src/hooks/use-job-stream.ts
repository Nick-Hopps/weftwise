'use client';
import { useState, useEffect, useCallback, useRef } from 'react';
import {
  shouldResetRetryBudget,
  shouldReconnect,
  statusOnConnect,
  terminalStatusForEvent,
  isAuthoritativeTerminal,
  POSTCONDITION_JOB_EVENT_TYPES,
  type JobStreamStatus,
} from './job-stream-logic';

import type { JobStreamEvent } from '@/lib/contracts';
export type { JobStreamStatus, JobStreamEvent };

interface UseJobStreamResult {
  events: JobStreamEvent[];
  status: JobStreamStatus;
  latestMessage: string;
  /** 重连次数耗尽。历史 job:failed 不能代表连接中断。 */
  disconnected: boolean;
  reset: () => void;
}

const MAX_RECONNECT_ATTEMPTS = 5;
const RECONNECT_DELAY_MS = 2000;
// A full ingest emits ~800 events; retain enough that the live view's timeline
// keeps every phase from the start of a long run (not just the tail).
const MAX_EVENTS = 1200;

export function useJobStream(
  jobId: string | null,
  reconnectKey = 0,
  history: 'recent' | 'full' = 'recent',
): UseJobStreamResult {
  const [disconnected, setDisconnected] = useState(false);
  const [owner, setOwner] = useState(jobId);
  const [events, setEvents] = useState<JobStreamEvent[]>([]);
  const [status, setStatus] = useState<JobStreamStatus>('idle');
  const [latestMessage, setLatestMessage] = useState<string>('');
  const lastEventIdRef = useRef<string | undefined>(undefined);
  const reconnectAttemptsRef = useRef(0);
  const statusRef = useRef<JobStreamStatus>('idle');
  // Latches true once we observe the job reach a terminal state. It survives
  // auto-reconnects within a subscription (unlike statusRef, which connect()
  // resets) so a finished job is never re-subscribed — only an explicit
  // re-subscribe (jobId / reconnectKey change) clears it.
  const terminalRef = useRef(false);

  function updateStatus(next: JobStreamStatus) {
    statusRef.current = next;
    setStatus(next);
  }

  const reset = useCallback(() => {
    setDisconnected(false);
    setEvents([]);
    updateStatus('idle');
    setLatestMessage('');
    lastEventIdRef.current = undefined;
    reconnectAttemptsRef.current = 0;
    terminalRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // 同一任务重连保留断点。切换任务时，游标和显示数据都必须从空开始。
    if (owner !== jobId) {
      reset();
      setOwner(jobId);
    }
    if (!jobId) return;

    // A fresh (re)subscription: clear the terminal latch and retry budget so a
    // retried job can stream again, but keep lastEventIdRef so we resume from
    // the cursor (past the prior failure) rather than replaying stale history.
    terminalRef.current = false;
    reconnectAttemptsRef.current = 0;

    let disconnect: (() => void) | undefined;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;

    function connect(isReconnect = false) {
      if (closed) return;

      setDisconnected(false);
      updateStatus(statusOnConnect(statusRef.current, isReconnect));

      // EventSource uses Last-Event-ID header for resume on reconnect.
      // We also pass it as a query param for the initial connection with a known cursor.
      // Include apiKey for authentication (EventSource cannot send Authorization headers).
      const lastId = lastEventIdRef.current;
      const params = new URLSearchParams();
      if (history === 'full') params.set('format', 'history');
      if (lastId) params.set('lastEventId', lastId);
      const apiKey = typeof window !== 'undefined'
        ? (process.env.NEXT_PUBLIC_WIKI_API_KEY ?? '')
        : '';
      if (apiKey) params.set('apiKey', apiKey);
      const qs = params.toString();
      const url = `/api/jobs/${jobId}/events${qs ? `?${qs}` : ''}`;

      const source = new EventSource(url);

      const handleEvent = (event: MessageEvent, eventType: string) => {
        if (closed || disconnect !== release) return;
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          parsed = { message: event.data };
        }

        const batch: JobStreamEvent[] = eventType === 'job:history' && Array.isArray(parsed.events)
          ? parsed.events
          : [{ type: eventType, data: parsed, id: event.lastEventId || undefined }];
        if (!batch.length) return;
        // 一批一个断点，一次提交。final 不是真实记录，不前移游标或补充重试预算。
        if (shouldResetRetryBudget(event.lastEventId)) {
          lastEventIdRef.current = event.lastEventId;
          reconnectAttemptsRef.current = 0;
        }
        setEvents((prev) => {
          const next = prev.concat(batch);
          if (history !== 'recent' || next.length <= MAX_EVENTS) return next;
          // 长文首页仍需本轮增强配置。切换尝试后不携带旧规划，保留总条数上限。
          const tail = next.slice(-MAX_EVENTS);
          const first = next[0];
          if (first.type !== 'ingest:planning') return tail;
          const reset = tail.some(e => e.type === 'job:retrying' || e.type === 'ingest:start' || e.type === 'ingest:planning');
          if (!reset) tail[0] = first;
          return tail;
        });

        let latest = '';
        for (const { type, data } of batch) {
          latest = (data.message || data.step || data.description || latest) as string;
          const terminalStatus = terminalStatusForEvent(type);
          if (terminalStatus) {
            updateStatus(terminalStatus);
            if (type === 'job:failed') latest = (data.error as string) || 'Job failed';
            if (type === 'job:cancelled') latest = 'Job cancelled by user';
          } else if (type === 'job:retrying') {
            updateStatus('streaming');
          }
        }
        if (latest) setLatestMessage(latest);

        // 回放里的 job:failed 可能紧接一次重试。只有服务端独立发出的 final 能关闭。
        if (isAuthoritativeTerminal(eventType, event.lastEventId)) {
          terminalRef.current = true;
          release();
        }
      };

      source.onmessage = (event: MessageEvent) => {
        handleEvent(event, 'message');
      };

      const namedEventTypes = [
        ...(history === 'full' ? ['job:history'] : []),
        // Job lifecycle (emitted by worker)
        'job:completed',
        'job:failed',
        'job:cancelled',
        'job:retrying',
        // Ingest events
        'ingest:start',
        'ingest:resuming',
        'ingest:auth-required',
        'ingest:source-rolled-back',
        'ingest:parsing',
        'ingest:chunking',
        'ingest:reading-wiki',
        'ingest:llm',
        'ingest:planned',
        'ingest:waiting-page',
        'ingest:working',
        'ingest:saved',
        'ingest:reused',
        'ingest:summarized',
        'ingest:saving',
        'ingest:validating',
        'ingest:validation-failed',
        'ingest:applying',
        'ingest:complete',
        'ingest:warn',
        'ingest:planning',
        'ingest:outline',
        'ingest:section',
        'ingest:difficulties',
        'ingest:figure',
        'ingest:image',
        'ingest:image-check',
        'ingest:url-refreshed',
        'ingest:verify',
        'ingest:committing',
        // Agent runtime events (orchestrator)
        'agent:run-started',
        'agent:run-completed',
        'agent:step',
        'agent:error',
        // Lint events
        'lint:scope',
        'lint:deterministic:start',
        'lint:deterministic:done',
        'lint:semantic:start',
        'lint:semantic:done',
        'lint:semantic:error',
        'lint:complete',
        // Save-to-wiki events
        'save:start',
        'save:complete',
        // Curate events
        'curate:start',
        'curate:agent:start',
        'curate:tool',
        'curate:plan',
        'curate:merge',
        'curate:split',
        'curate:delete',
        'curate:create',
        'curate:skip',
        'curate:warn',
        'curate:complete',
        // Re-enrich events
        'reenrich:start',
        'reenrich:budget',
        'reenrich:supplement',
        'reenrich:supplement-fallback',
        'reenrich:warn',
        'image-insert:start',
        'image-insert:complete',
        'reading-path:start',
        'reading-path:warn',
        'reading-path:complete',
        // Fix events
        'fix:start',
        'fix:agent:start',
        'fix:tool',
        'fix:deterministic',
        'fix:page',
        'fix:create',
        'fix:skip',
        'fix:warn',
        'fix:complete',
        // Research events
        'research-import:start',
        'research-import:fetching',
        'research-import:claim-lost',
        'research-import:warn',
        'research-import:fetched',
        'research-import:auth-required',
        'research-import:candidate-failed',
        'research-import:awaiting-ingest',
        'research:queries',
        'research:search',
        'research:triage',
        'research:complete',
        ...POSTCONDITION_JOB_EVENT_TYPES,
      ];

      // 每次重连只管理自己的源。旧回调即使已排入事件队列也不能操作新连接。
      const onNamed = (event: Event) => handleEvent(event as MessageEvent, event.type);
      const release = () => {
        if (disconnect !== release) return;
        disconnect = undefined;
        for (const type of namedEventTypes) source.removeEventListener(type, onNamed);
        source.onmessage = null;
        source.onerror = null;
        source.close();
      };
      disconnect = release;
      for (const type of namedEventTypes) source.addEventListener(type, onNamed);

      source.onerror = () => {
        if (closed || disconnect !== release) return;
        release();

        // Auto-reconnect only for a transient drop of a live job — never once
        // we've latched terminal, and never past the cap (refs avoid stale
        // closures). The cap genuinely engages now that the retry budget only
        // resets on real forward progress, so a terminal job can't loop.
        if (
          shouldReconnect({
            closed,
            sawTerminal: terminalRef.current,
            attempts: reconnectAttemptsRef.current,
            maxAttempts: MAX_RECONNECT_ATTEMPTS,
          })
        ) {
          reconnectAttemptsRef.current++;
          reconnectTimer = setTimeout(() => connect(true), RECONNECT_DELAY_MS);
        } else {
          setDisconnected(true);
          updateStatus(statusRef.current === 'completed' ? 'completed' : 'failed');
        }
      };
    }

    connect();

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      disconnect?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId, reconnectKey, history]);

  if (owner !== jobId) return { events: [], status: 'idle', latestMessage: '', disconnected: false, reset };
  return { events, status, latestMessage, disconnected, reset };
}

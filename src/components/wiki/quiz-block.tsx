'use client';

import {
  Children,
  createContext,
  useContext,
  cloneElement,
  isValidElement,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Check, ChevronDown, RefreshCw, X } from 'lucide-react';
import { CalloutIcon } from './callout-icon';
import { useI18n } from '@/components/i18n-provider';
import { useAppendEvidence } from '@/hooks/use-evidence';
import { useApiFetch } from '@/lib/api-fetch';
import { fnv1a } from '@/lib/stable-hash';
import type { EvidenceKind, EvidenceStrength, QuizBlockLocation, QuizVariant } from '@/lib/contracts';

/** 只读回显的历史自评记录（由阅读页从 `/api/mastery?slug=` 映射而来）。 */
export interface QuizEvidenceRecord {
  anchor: string | null;
  questionFingerprint?: string;
  kind: 'quiz-correct' | 'quiz-wrong';
  createdAt: string;
}

/**
 * 阅读页独占的能力：发证据、富文本渲染与历史自评回显。由**最外层知道语境的调用方**显式授予，
 * 不能由中间层或展示层推断（决策 9）。`renderRichText` 由 markdown-client 注入，
 * 避免 quiz-block 反向静态 import markdown-client 形成循环依赖。
 */
export interface QuizInteractiveContext {
  pageSlug: string;
  subjectSlug: string;
  /** 只读富文本渲染（Markdown + KaTeX），不授予交互、选区或标题锚点能力。 */
  renderRichText?: (text: string) => ReactNode;
  /** 本页最近的自评证据，用于只读回显。 */
  previousGrades?: QuizEvidenceRecord[];
  /** 自评保存成功后通知上层刷新掌握度缓存。 */
  onRecorded?: () => void;
}

export const QuizMasteryContext = createContext<Pick<QuizInteractiveContext, 'previousGrades' | 'onRecorded'> | null>(null);

const isVariantAnchor = (anchor: string | null | undefined) =>
  typeof anchor === 'string' && anchor.startsWith('variant:');

/**
 * 按 anchor 或题干指纹匹配最近一次测验自评。
 *
 * 变体证据沿用父题的 `questionFingerprint`（练习报告据此配对隔日复习），因此指纹回退只用于原题：
 * 原题不取变体记录，变体也只按自己的精确锚点匹配，避免不同题目之间串显。
 */
export function latestQuizGrade(
  records: QuizEvidenceRecord[] | undefined,
  match: { anchor: string; questionFingerprint?: string },
): QuizEvidenceRecord | undefined {
  let latest: QuizEvidenceRecord | undefined;
  for (const record of records ?? []) {
    const matched =
      record.anchor === match.anchor ||
      (!isVariantAnchor(match.anchor) &&
        match.questionFingerprint !== undefined &&
        !isVariantAnchor(record.anchor) &&
        record.questionFingerprint === match.questionFingerprint);
    if (!matched) continue;
    if (!latest || record.createdAt > latest.createdAt) latest = record;
  }
  return latest;
}

export interface QuizBlockProps extends React.ComponentPropsWithoutRef<'div'> {
  /** 问题段内容 hash，quiz 的跨会话身份（决策 7）。 */
  quizId: string;
  questionFingerprint?: string;
  location?: QuizBlockLocation;
  /** 缺省即「没有发证据的能力」——不是运行时判空，是根本拿不到 pageSlug。 */
  interactive?: QuizInteractiveContext;
}

/**
 * 决策 5 的 strength 不对称——同一个交互，正向降权、负向不降权：
 *
 * | 场景 | kind | strength | 理由 |
 * |---|---|---|---|
 * | 揭晓答案后判对 | `quiz-correct` | strong | 有客观参照 |
 * | 无答案自评「我答对了」 | `quiz-correct` | **weak** | 自我拔高偏差；误判 mastered 代价最大 |
 * | 判错（两种形态同权） | `quiz-wrong` | strong | 主动承认答错，无拔高动机 |
 *
 * `strength` 返回 undefined 时由服务端按 kind 取缺省（quiz-correct → weak）。
 */
export function quizEvidenceFor(
  outcome: 'correct' | 'wrong',
  hasAnswer: boolean,
): { kind: EvidenceKind; strength?: EvidenceStrength } {
  if (outcome === 'wrong') return { kind: 'quiz-wrong' };
  return { kind: 'quiz-correct', strength: hasAnswer ? 'strong' : undefined };
}

function isAnswerElement(child: ReactNode): child is ReactElement<{ hidden?: boolean }> {
  return (
    isValidElement(child) &&
    (child.props as Record<string, unknown>)['data-quiz-answer'] !== undefined
  );
}

/**
 * `[!quiz]` callout 的渲染形态。
 *
 * - **答案折叠在六个消费方都生效**：「不剧透」是内容呈现决定，不是某个页面的 UI 状态。
 * - **判分按钮只有阅读页有**：只有它拿得到 `interactive`。
 * - 兼容有 / 无答案两种形态：存量页（v6 及以前的 enricher 产物）没有 `---`，
 *   退化为直接自评，不是没有交互。
 */
export function QuizBlock({ quizId, questionFingerprint, interactive: capability, location, children, ...rest }: QuizBlockProps) {
  const mastery = useContext(QuizMasteryContext);
  const interactive = capability && {
    ...capability,
    previousGrades: capability.previousGrades ?? mastery?.previousGrades,
    onRecorded: capability.onRecorded ?? mastery?.onRecorded,
  };
  const { t } = useI18n();
  const [revealed, setRevealed] = useState(false);

  // 折叠用 `hidden` 属性而非不渲染：展开无需二次解析，语义也由平台正确暴露给辅助技术。
  let hasAnswer = false;
  const body = Children.map(children, (child) => {
    if (!isAnswerElement(child)) return child;
    hasAnswer = true;
    return cloneElement(child, { hidden: !revealed });
  });

  // 有答案时，判分必须排在揭晓之后（决策 5：先答 → 揭晓 → 判分）。没看过标准答案
  // 就点「我答对了」，那条证据没有客观参照，却会被记成 strong。
  const canGrade = Boolean(interactive) && (!hasAnswer || revealed);
  // 带答案折叠的原题在揭晓前也能看到上次自评，不要求先展开答案。
  const previous = interactive
    ? latestQuizGrade(interactive.previousGrades, { anchor: quizId, questionFingerprint })
    : undefined;

  return (
    // `rest` 里带着 selectionBlocks 打的 data-md-block-*，吞掉它选区追问就锚不到这一块。
    <>
      <div {...rest} data-quiz-id={quizId}>
        <CalloutIcon type="quiz" />
        {body}

        {hasAnswer && !revealed && (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              data-quiz-reveal
              onClick={() => setRevealed(true)}
              className="inline-flex items-center gap-1 text-foreground-tertiary transition-colors duration-fast hover:text-foreground-secondary"
            >
              <ChevronDown className="h-3.5 w-3.5" />
              {t('wiki.quiz.reveal')}
            </button>
            {previous && <HistoryNote record={previous} />}
          </div>
        )}

        {canGrade && interactive && <Grade interactive={interactive} anchor={quizId} questionFingerprint={questionFingerprint} hasAnswer={hasAnswer} />}
      </div>
      {interactive && location && (
        <Practice interactive={interactive} location={location} parent={quizId} questionFingerprint={questionFingerprint} />
      )}
    </>
  );
}

function HistoryNote({ record }: { record: QuizEvidenceRecord }) {
  const { t, formatDate } = useI18n();
  const correct = record.kind === 'quiz-correct';
  return (
    <span data-quiz-history={correct ? 'correct' : 'wrong'} className="text-foreground-tertiary">
      {t(correct ? 'wiki.quiz.lastCorrect' : 'wiki.quiz.lastWrong')} ·{' '}
      {formatDate(record.createdAt, { dateStyle: 'medium' })}
    </span>
  );
}

function Grade({ interactive, anchor, hasAnswer, questionFingerprint, locked, onSaving }: {
  interactive: QuizInteractiveContext; anchor: string; hasAnswer: boolean;
  questionFingerprint?: string; locked?: boolean; onSaving?: (saving: boolean) => void;
}) {
  const { t } = useI18n();
  const appendEvidence = useAppendEvidence();
  const [graded, setGraded] = useState<'correct' | 'wrong' | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const previous = latestQuizGrade(interactive.previousGrades, { anchor, questionFingerprint });
  const grade = async (outcome: 'correct' | 'wrong') => {
    if (locked || saving || graded) return;
    onSaving?.(true);
    setSaving(true);
    setFailed(false);
    const saved = await appendEvidence({
      ...quizEvidenceFor(outcome, hasAnswer), slug: interactive.pageSlug,
      subjectSlug: interactive.subjectSlug, anchor, detail: { graded: hasAnswer, questionFingerprint },
    });
    setSaving(false);
    onSaving?.(false);
    if (saved) {
      setGraded(outcome);
      interactive.onRecorded?.();
    } else {
      setFailed(true);
    }
  };
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3 text-xs">
      {failed && <span role="alert" className="w-full text-danger">{t('wiki.quiz.saveError')}</span>}
      {!graded && previous && <HistoryNote record={previous} />}
      {graded ? (
        <span role="status" data-quiz-result={graded}>
          {graded === 'correct' ? <Check aria-hidden className="h-4 w-4" /> : <RefreshCw aria-hidden className="h-4 w-4" />}
          {t(graded === 'correct' ? 'wiki.quiz.loggedCorrect' : 'wiki.quiz.loggedWrong')}
        </span>
      ) : (
        <>
          <span className="text-foreground-tertiary">{t('wiki.quiz.question')}</span>
          <button
            type="button"
            disabled={saving || locked}
            data-quiz-grade="correct"
            onClick={() => grade('correct')}
            className="inline-flex items-center gap-1 rounded-sm px-2 py-1 text-foreground-secondary transition-colors duration-fast hover:bg-subtle"
          >
            <Check className="h-3.5 w-3.5" />
            {t('wiki.quiz.gotItRight')}
          </button>
          <button
            type="button"
            disabled={saving || locked}
            data-quiz-grade="wrong"
            onClick={() => grade('wrong')}
            className="inline-flex items-center gap-1 rounded-sm px-2 py-1 text-foreground-secondary transition-colors duration-fast hover:bg-subtle"
          >
            <X className="h-3.5 w-3.5" />
            {t('wiki.quiz.gotItWrong')}
          </button>
        </>
      )}
    </div>
  );
}

function Practice({ interactive, location, parent, questionFingerprint }: {
  interactive: QuizInteractiveContext; location: QuizBlockLocation; parent: string; questionFingerprint?: string;
}) {
  const { t } = useI18n();
  const api = useApiFetch();
  const active = useRef<AbortController | null>(null);
  const [saving, setSaving] = useState(false);
  const [question, setQuestion] = useState<QuizVariant>();
  const [revealed, setRevealed] = useState(false);
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  useEffect(() => () => active.current?.abort(), []);

  const generate = async () => {
    if (saving || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setStatus('loading');
    try {
      const res = await api('/api/quiz-variant', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...interactive, ...location }), signal: controller.signal,
      });
      if (!res.ok) throw new Error('Practice unavailable');
      const output = await res.json() as QuizVariant;
      if (controller.signal.aborted) return;
      setQuestion(output);
      setRevealed(false);
      setStatus('idle');
    } catch {
      if (!controller.signal.aborted) setStatus('error');
    } finally {
      active.current = null;
    }
  };
  return (
    <div data-practice className="-mt-2 mb-5 text-sm" aria-live="polite">
      {question && (
        <div className="mb-2 rounded-lg border border-border bg-subtle p-4">
          <div className="mb-1 text-xs font-medium text-foreground-secondary">{t('wiki.quiz.newQuestion')}</div>
          {interactive.renderRichText ? (
            <div className="min-w-0 [&_p]:my-0">{interactive.renderRichText(question.question)}</div>
          ) : (
            <div className="whitespace-pre-wrap">{question.question}</div>
          )}
          {!revealed ? (
            <button type="button" data-quiz-reveal onClick={() => setRevealed(true)} className="mt-2 text-xs font-medium text-link">
              {t('wiki.quiz.reveal')}
            </button>
          ) : (
            <>
              <div className="mt-3 text-xs font-medium text-foreground-secondary">{t('wiki.quiz.answer')}</div>
              {interactive.renderRichText ? (
                <div className="min-w-0 [&_p]:my-0">{interactive.renderRichText(question.answer)}</div>
              ) : (
                <div className="whitespace-pre-wrap">{question.answer}</div>
              )}
              <Grade interactive={interactive} locked={status === 'loading'} onSaving={setSaving}
                questionFingerprint={questionFingerprint} anchor={`variant:${parent}:${fnv1a(question.question)}`} hasAnswer />
            </>
          )}
        </div>
      )}
      {status === 'error' && <span role="alert" className="block text-xs text-danger">{t('wiki.quiz.generateError')}</span>}
      <button type="button" data-quiz-variant disabled={saving || status === 'loading'} onClick={generate}
        className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-link transition-colors hover:bg-subtle focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-70">
        <RefreshCw aria-hidden className={status === 'loading' ? 'h-3.5 w-3.5 motion-safe:animate-spin' : 'h-3.5 w-3.5'} />
        {t(status === 'loading' ? 'wiki.quiz.generating' : status === 'error' ? 'wiki.quiz.tryAgain' : 'wiki.quiz.variant')}
      </button>
    </div>
  );
}

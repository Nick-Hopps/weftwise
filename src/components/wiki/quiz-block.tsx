'use client';

import {
  Children,
  createContext,
  useContext,
  cloneElement,
  isValidElement,
  memo,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, RefreshCw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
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

// 内题可能位于题干、答案或其他 Markdown 容器内。外题切换时要保留内题的组件状态。
function containsQuiz(child: ReactNode): child is ReactElement<{ hidden?: boolean }> {
  if (!isValidElement<{ 'data-quiz-id'?: string; children?: ReactNode }>(child)) return false;
  return child.props['data-quiz-id'] !== undefined || Children.toArray(child.props.children).some(containsQuiz);
}

type GradeState = 'saving' | 'failed' | 'correct' | 'wrong';
type GenerationState = 'idle' | 'loading' | 'error';

interface QuestionState {
  variant?: QuizVariant;
  revealed?: boolean;
  grade?: GradeState;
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
  // 第 0 项始终对应原 Markdown。其余题只存在于当前 QuizBlock，翻题不重新提交证据。
  const [questions, setQuestions] = useState<QuestionState[]>([{}]);
  const [index, setIndex] = useState(0);
  const [generation, setGeneration] = useState<GenerationState>('idle');
  const { variant, revealed, grade } = questions[index];
  const busy = generation === 'loading' || grade === 'saving';
  const updateCurrent = (patch: Partial<QuestionState>) => {
    setQuestions(items => items.map((item, i) => i === index ? { ...item, ...patch } : item));
  };
  const appendQuestion = (next: QuizVariant) => {
    setQuestions(items => [...items, { variant: next }]);
    setIndex(questions.length);
  };

  // 原题保留折叠答案的 DOM 和正文坐标。临时题只在揭晓后才渲染答案。
  let hasAnswer = !!variant;
  const original = Children.map(children, child => {
    if (variant) return containsQuiz(child) ? cloneElement(child, { hidden: true }) : null;
    if (!isAnswerElement(child)) return child;
    hasAnswer = true;
    return cloneElement(child, { hidden: !revealed });
  });
  const anchor = variant ? `variant:${quizId}:${fnv1a(variant.question)}` : quizId;
  const previous = latestQuizGrade(interactive?.previousGrades, { anchor, questionFingerprint });
  const folded = hasAnswer && !revealed;
  const canGenerate = !!interactive && !!location;

  return (
    <div
      {...rest}
      data-quiz-id={quizId}
      data-practice={canGenerate ? '' : undefined}
      aria-live={canGenerate ? 'polite' : undefined}
      data-md-transient={variant ? '' : undefined}
    >
      {questions.length > 1 && (
        <div data-quiz-nav data-md-transient className="float-right -my-1.5 flex select-none items-center gap-1 text-xs text-foreground-secondary">
          <Button type="button" intent="ghost" size="sm" className="w-8 px-0 text-link"
            aria-label={t('wiki.quiz.previous')} disabled={busy || index === 0} onClick={() => setIndex(index - 1)}>
            <ChevronLeft aria-hidden className="h-4 w-4" />
          </Button>
          <span aria-atomic="true" className="tabular-nums">{index + 1} / {questions.length}</span>
          <Button type="button" intent="ghost" size="sm" className="w-8 px-0 text-link"
            aria-label={t('wiki.quiz.next')} disabled={busy || index === questions.length - 1} onClick={() => setIndex(index + 1)}>
            <ChevronRight aria-hidden className="h-4 w-4" />
          </Button>
        </div>
      )}
      <CalloutIcon type="quiz" />
      {original}
      {variant && (
        <VariantBody key={index} variant={variant} revealed={revealed} renderRichText={interactive?.renderRichText} />
      )}

      {(folded || interactive) && (
        <div data-md-transient className="mt-3 flex select-none flex-wrap items-center gap-2 border-t border-border-subtle pt-3 text-xs">
          {folded ? (
            <>
              <button
                type="button"
                data-quiz-reveal
                onClick={() => updateCurrent({ revealed: true })}
                className="inline-flex items-center gap-1 text-foreground-tertiary transition-colors duration-fast hover:text-foreground-secondary"
              >
                <ChevronDown aria-hidden className="h-3.5 w-3.5" />
                {t('wiki.quiz.reveal')}
              </button>
              {previous && <HistoryNote record={previous} />}
            </>
          ) : interactive && (
            <Grade interactive={interactive} anchor={anchor} questionFingerprint={questionFingerprint}
              hasAnswer={hasAnswer} previous={previous} state={grade} locked={busy}
              onChange={state => updateCurrent({ grade: state })} />
          )}
          {canGenerate && (
            <GenerateQuestion interactive={interactive} location={location} disabled={busy}
              status={generation} onStatus={setGeneration} onGenerated={appendQuestion} />
          )}
        </div>
      )}
    </div>
  );
}

// 自评保存与历史记录刷新不应重复解析生成题的 Markdown 和公式。
const VariantBody = memo(function VariantBody({ variant, revealed, renderRichText }: {
  variant: QuizVariant;
  revealed?: boolean;
  renderRichText?: QuizInteractiveContext['renderRichText'];
}) {
  const render = (text: string) => renderRichText ? renderRichText(text) : <p className="whitespace-pre-wrap">{text}</p>;
  return (
    <>
      {render(variant.question)}
      {revealed && <div data-quiz-answer>{render(variant.answer)}</div>}
    </>
  );
});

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

function Grade({ interactive, anchor, hasAnswer, questionFingerprint, previous, state, locked, onChange }: {
  interactive: QuizInteractiveContext; anchor: string; hasAnswer: boolean;
  questionFingerprint?: string; previous?: QuizEvidenceRecord; state?: GradeState;
  locked: boolean; onChange: (state: GradeState) => void;
}) {
  const { t } = useI18n();
  const appendEvidence = useAppendEvidence();
  const graded = state === 'correct' || state === 'wrong';
  const grade = async (outcome: 'correct' | 'wrong') => {
    if (locked || graded) return;
    onChange('saving');
    const saved = await appendEvidence({
      ...quizEvidenceFor(outcome, hasAnswer), slug: interactive.pageSlug,
      subjectSlug: interactive.subjectSlug, anchor, detail: { graded: hasAnswer, questionFingerprint },
    });
    onChange(saved ? outcome : 'failed');
    if (saved) interactive.onRecorded?.();
  };
  return (
    <>
      {state === 'failed' && <span role="alert" className="w-full text-danger">{t('wiki.quiz.saveError')}</span>}
      {!graded && previous && <HistoryNote record={previous} />}
      {graded ? (
        <span role="status" data-quiz-result={state}>
          {state === 'correct' ? <Check aria-hidden className="h-4 w-4" /> : <RefreshCw aria-hidden className="h-4 w-4" />}
          {t(state === 'correct' ? 'wiki.quiz.loggedCorrect' : 'wiki.quiz.loggedWrong')}
        </span>
      ) : (
        <>
          <span className="text-foreground-tertiary">{t('wiki.quiz.question')}</span>
          <span className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={locked}
              data-quiz-grade="correct"
              onClick={() => grade('correct')}
              className="inline-flex items-center gap-1 rounded-sm px-2 py-1 text-foreground-secondary transition-colors duration-fast hover:bg-subtle"
            >
              <Check className="h-3.5 w-3.5" />
              {t('wiki.quiz.gotItRight')}
            </button>
            <button
              type="button"
              disabled={locked}
              data-quiz-grade="wrong"
              onClick={() => grade('wrong')}
              className="inline-flex items-center gap-1 rounded-sm px-2 py-1 text-foreground-secondary transition-colors duration-fast hover:bg-subtle"
            >
              <X className="h-3.5 w-3.5" />
              {t('wiki.quiz.gotItWrong')}
            </button>
          </span>
        </>
      )}
    </>
  );
}

function GenerateQuestion({ interactive, location, disabled, status, onStatus, onGenerated }: {
  interactive: QuizInteractiveContext;
  location: QuizBlockLocation;
  disabled: boolean;
  status: GenerationState;
  onStatus: (status: GenerationState) => void;
  onGenerated: (variant: QuizVariant) => void;
}) {
  const { t } = useI18n();
  const api = useApiFetch();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const generate = async () => {
    if (disabled || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    onStatus('loading');
    try {
      const res = await api('/api/quiz-variant', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subjectSlug: interactive.subjectSlug, pageSlug: interactive.pageSlug, ...location }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error('Practice unavailable');
      const output = await res.json() as QuizVariant;
      if (controller.signal.aborted) return;
      onGenerated(output);
      onStatus('idle');
    } catch {
      if (!controller.signal.aborted) onStatus('error');
    } finally {
      active.current = null;
    }
  };
  return (
    <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
      {status === 'error' && <span role="alert" className="text-danger">{t('wiki.quiz.generateError')}</span>}
      <Button type="button" intent="ghost" size="sm" data-quiz-variant disabled={disabled} onClick={generate}
        className="gap-1.5 px-2 text-link">
        <RefreshCw aria-hidden className={status === 'loading' ? 'h-3.5 w-3.5 motion-safe:animate-spin' : 'h-3.5 w-3.5'} />
        {t(status === 'loading' ? 'wiki.quiz.generating' : status === 'error' ? 'wiki.quiz.tryAgain' : 'wiki.quiz.variant')}
      </Button>
    </div>
  );
}

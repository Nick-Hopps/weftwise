import { Check } from 'lucide-react';
import { cn } from '@/lib/cn';

/** 阅读进度环：侧栏与首页「最近更新」共用，100 显示已读圆点。 */
export function ReadingRing({ progress, className }: { progress: number; className?: string }) {
  if (progress === 100)
    return (
      <span
        className={cn('grid h-3.5 w-3.5 shrink-0 place-items-center rounded-full bg-success text-surface', className)}
        aria-hidden
      >
        <Check className="h-2.5 w-2.5" strokeWidth={3} />
      </span>
    );
  return (
    <svg
      className={cn('h-3.5 w-3.5 shrink-0 -rotate-90', className)}
      aria-hidden
      viewBox="0 0 16 16"
      fill="none"
    >
      <circle cx="8" cy="8" r="6" className="stroke-foreground-tertiary/85" strokeWidth="1.3" />
      {progress > 0 && (
        <circle
          cx="8"
          cy="8"
          r="6"
          className="stroke-accent"
          pathLength="100"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={progress + ' 100'}
        />
      )}
    </svg>
  );
}

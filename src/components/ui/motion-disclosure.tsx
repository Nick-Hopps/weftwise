'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useMotionPresence } from '@/hooks/use-motion-presence';

/** 折叠可变高度的内容。初始即展开的分组不从零开始撑开侧栏。 */
export function MotionDisclosure({ open, children }: { open: boolean; children: ReactNode }) {
  const { present, props } = useMotionPresence(open);
  const [initial, setInitial] = useState(open);
  useEffect(() => {
    if (!open) setInitial(false);
  }, [open]);

  if (!present) return null;
  return (
    <div {...props} data-motion="disclosure" data-initial={initial || undefined}>
      <div className="min-h-0 min-w-0 overflow-clip">{children}</div>
    </div>
  );
}

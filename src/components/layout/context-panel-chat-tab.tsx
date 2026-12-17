'use client';

import { memo } from 'react';
import { ChatInterface } from '@/components/chat/chat-interface';

/** 布局与入口变更仅切换外层呈现，同主题问答和 SSE 共用一个实例。 */
export const ContextPanelChatTab = memo(function ContextPanelChatTab({
  pageAvailable,
}: {
  pageAvailable: boolean;
}) {
  return <ChatInterface variant="embedded" hideHeader pageAvailable={pageAvailable} />;
});

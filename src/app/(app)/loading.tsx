import PageSkeleton from '@/components/wiki/page-skeleton';

/**
 * (app) 段的导航过渡态：切换 subject / 页面时，Server Component 正文要等 RSC 往返
 * 才替换，没有这层 Suspense 边界时 Next 会原地保留旧页，侧栏（客户端、跟 store 即时
 * 切换）与正文就会短暂各显示一个 subject。骨架屏把这段等待显性化。
 */
export default function AppLoading() {
  return <PageSkeleton />;
}

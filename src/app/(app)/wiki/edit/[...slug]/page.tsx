import '@uiw/react-md-editor/markdown-editor.css';
import '@uiw/react-markdown-preview/markdown.css';
import { PageEditor } from '@/components/wiki/page-editor';
import { decodeRouteSegments } from '@/lib/route-params';

export default async function EditPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string[] }>;
  searchParams?: Promise<{ s?: string | string[] }>;
}) {
  const { slug: slugParts } = await params;
  const slug = decodeRouteSegments(slugParts);
  const requested = (await searchParams)?.s;
  return <PageEditor slug={slug} expectedSubject={Array.isArray(requested) ? requested[0] : requested} />;
}

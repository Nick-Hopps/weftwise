import { SourceInputError } from '../source-input-error';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { ParsedSource } from '../parser-registry';
import { joinPdfPages, readPdfPage, type PdfTableContinuation } from './pdf-layout';
import { needsFractionBars } from './pdf-fractions';
import { readFractionGraphics } from './pdf-graphics';
import { needsTablePositions, readTablePositions } from './pdf-table-positions';

export interface PdfMetadata extends Record<string, unknown> {
  numPages: number;
  info: Record<string, unknown>;
}

export async function parsePdfBuffer(buffer: Buffer): Promise<ParsedSource> {
  // 在 Node Worker 中按需加载。只读取包内 CMap 和标准字体，避免依赖宿主机字库。
  const { getDocument, OPS, AnnotationMode, Util } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const assets = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  function openDocument(positionsOnly: boolean) {
    return getDocument({
      // PDF.js 可能接管传入的内存。按视图边界复制，保留原始 Buffer 及同池的其他文件。
      data: Uint8Array.from(buffer),
      // 一页取文失败不能只提交其他页的内容，合法的空页仍然保留。
      stopAtErrors: !positionsOnly,
      // PDF.js 检查的是末尾的正斜杠，Windows 的 path.sep 会被拒绝。
      cMapUrl: path.join(assets, 'cmaps') + '/',
      cMapPacked: true,
      standardFontDataUrl: path.join(assets, 'standard_fonts') + '/',
      useWorkerFetch: false,
      useSystemFonts: false,
      disableFontFace: true,
      maxImageSize: positionsOnly ? 0 : -1,
    });
  }
  const task = openDocument(false);
  let positioning: ReturnType<typeof getDocument> | undefined;
  async function positionsFor(pageNumber: number, tables: boolean, fractions: boolean) {
    // 严格取文和可选坐标分离。按需创建的副本可跳过位图和批注，不从中读取任何正文。
    positioning ??= openDocument(true);
    const page = await (await positioning.promise).getPage(pageNumber);
    try {
      const operators = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
      const graphics = fractions ? readFractionGraphics(operators, OPS, Util, page.view) : undefined;
      if (!tables && !graphics?.bars.length) return;
      const words = readTablePositions(operators, OPS, graphics?.bars.length
        ? { textMarks: graphics.textMarks, fonts: page.commonObjs, geometry: Util } : undefined);
      return {
        words: tables ? words : undefined,
        fractions: graphics?.bars.length ? { ...graphics, words } : undefined,
      };
    } finally {
      page.cleanup();
    }
  }
  try {
    const doc = await task.promise;
    const pages = [];
    const continuation: PdfTableContinuation = {};
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      try {
        const content = await page.getTextContent({ disableNormalization: true });
        const items = content.items.filter(item => 'str' in item);
        const tables = needsTablePositions(items);
        const fractions = !page.rotate && needsFractionBars(items);
        const positions = tables || fractions ? await positionsFor(i, tables, fractions) : undefined;
        const layout = positions?.fractions && { ...positions.fractions, styles: content.styles };
        pages.push(readPdfPage(page, items, positions?.words, continuation, layout));
      } catch (cause) {
        throw new SourceInputError('PDF 第 ' + i + ' 页文字解析失败，请检查原件后重新采集。', { cause });
      } finally {
        page.cleanup();
      }
    }
    const cleanText = joinPdfPages(pages);
    const info: Record<string, unknown> = { ...(await doc.getMetadata().catch(() => null))?.info };
    const metadata: PdfMetadata = { numPages: doc.numPages, info };
    const title = typeof info.Title === 'string' && info.Title.trim()
      ? info.Title.trim()
      : cleanText.trimStart().split('\n', 1)[0].trim() || 'Untitled';
    return { title, cleanText, metadata };
  } finally {
    await Promise.all([task.destroy(), positioning?.destroy()]);
  }
}

/**
 * Synchronous-compatible shim for the parser-registry interface.
 * PDFs require async processing — callers that need full results should
 * use `parsePdfBuffer` directly with the raw file Buffer.
 *
 * This function returns a placeholder so the registry can still register a
 * parser without breaking the synchronous interface contract.
 */
export function parsePdf(_filename: string, content: string): ParsedSource {
  // content here is assumed to be already-extracted text (fallback path)
  const lines = content.split('\n').map((l) => l.trim()).filter(Boolean);
  const title = lines[0] ?? 'Untitled PDF';
  return {
    title,
    cleanText: content,
    metadata: {},
  };
}

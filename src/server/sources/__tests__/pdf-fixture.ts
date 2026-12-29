/** 在内存中构造文字层，保留字号和坐标，不依赖外部论文、字体或网络。 */
type Run = [x: number, y: number, text: string, size?: number];
type SpaceMapping = 'letter' | 'symbol' | '1' | '2' | '='
  | { fallback: 'Tahoma' | 'Geneva'; character: '1' | '2' | '=' | 'I' };

/** 第二页包含更正，但缺少设置字体的操作符。保留长度和交叉引用，确保能正常打开。 */
export function makePartiallyBrokenPdf(): Buffer {
  const pdf = makePdf([[50, 710, 'Estimate: 100']], [[50, 710, 'Correction: 42']]);
  const command = '/F1 10 Tf';
  const offset = pdf.lastIndexOf(command);
  return pdf.fill(32, offset, offset + command.length);
}

export function makePdf(...pages: Run[][]): Buffer {
  return buildPdf(pages, '');
}

/** 每页重复同一组绘图指令，文字层分别定位。 */
export function makePdfWithRepeatedDrawing(drawing: string, ...pages: Run[][]): Buffer {
  return buildPdf(pages, drawing + '\n');
}

/** 同一个文字对象中的相对定位、换行与逐格绘制。 */
export function makePdfWithTextCommands(commands: string, transform = ''): Buffer {
  return buildPdf([[]], transform + '\nBT /F1 10 Tf ' + commands + ' ET\n');
}

/** 真实的描边、填充和局部坐标系。横线不在文字层里。 */
export function makePdfWithDrawing(
  drawing: string, page: Run[], resources = '', cropBox?: [number, number, number, number], missing?: number,
  type3?: 'absent' | 'empty' | 'mark' | 'overhang' | 'mirrored' | 'unknown',
  mappedSpace?: SpaceMapping,
): Buffer {
  return buildPdf([page], drawing + '\n', resources, cropBox, missing, type3, mappedSpace);
}

export function makePdfWithImage(page: Run[]): Buffer {
  // 正文前含一张 1 × 1 的灰度图，必须能跳过图像继续读取后面的文字位置。
  return buildPdf([page], 'q BI /W 1 /H 1 /CS /G /BPC 8 ID a EI Q\n');
}

function buildPdf(
  pages: Run[][], prefix: string, resources = '', cropBox?: number[], missing?: number,
  type3?: 'absent' | 'empty' | 'mark' | 'overhang' | 'mirrored' | 'unknown',
  mappedSpace?: SpaceMapping,
): Buffer {
  const extra = type3 ? ' /F4 ' + (6 + 2 * pages.length) + ' 0 R' : '';
  // PDF.js 可能保留 .notdef 的 Unicode，却不在画布上绘制该字形。
  const encoding = missing === undefined ? '' : ' /Encoding << /Type /Encoding /Differences [' + missing + ' /.notdef] >>';
  const crop = cropBox ? ' /CropBox [' + cropBox.join(' ') + ']' : '';
  const fallback = typeof mappedSpace === 'object' ? mappedSpace.fallback : 'Symbol';
  const mapping = ' /ToUnicode ' + (6 + 2 * pages.length + (type3 ? 2 : 0)) + ' 0 R';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${6 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica' + encoding + (mappedSpace === 'letter' ? mapping : '') + ' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /' + fallback
      + (mappedSpace && mappedSpace !== 'letter' ? mapping : '') + ' >>',
    // 不嵌入字体或 ToUnicode，中文解码必须用本地的 Adobe-GB1 映射。
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H '
      + '/DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light '
      + '/CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 0 >> /DW 1000 >>] >>',
  ];
  for (const page of pages) {
    const stream = prefix + page.map(([x, y, text, size = 10]) => {
      if (/\p{Script=Han}/u.test(text)) {
        const hex = Buffer.from(text, 'utf16le').swap16().toString('hex');
        return `BT /F3 ${size} Tf ${x} ${y} Td <${hex}> Tj ET\n`;
      }
      const font = text === '√' || text === '∑' || text === '∏' ? 'F2' : 'F1';
      const str = text === '√' ? '\\326' : text === '∑' ? '\\345' : text === '∏' ? '\\325'
        : text.replace(/[()\\]/g, '\\$&');
      return `BT /${font} ${size} Tf ${x} ${y} Td (${str}) Tj ET\n`;
    }).join('');
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800]${crop} /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R${extra} >>${resources ? ' ' + resources : ''} >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
    );
  }
  if (type3) {
    const ref = type3 === 'absent' ? '/.notdef' : '/one';
    const overhang = type3 === 'overhang' || type3 === 'mirrored' || type3 === 'unknown';
    const box = type3 === 'unknown' ? '0 0 0 0' : type3 === 'overhang' ? '-700 0 556 750' : type3 === 'mirrored' ? '0 0 700 750' : '0 0 556 750';
    const matrix = type3 === 'mirrored' ? '-0.001 0 0 0.001 0 0' : '0.001 0 0 0.001 0 0';
    const start = type3 === 'mirrored' ? 0 : -700;
    const cmd = '556 0 d0\n' + (type3 === 'mark' ? '200 0 120 700 re f\n'
      : overhang ? start + ' 200 700 100 re f\n' : '');
    objects.push(
      '<< /Type /Font /Subtype /Type3 /FontBBox [' + box + '] /FontMatrix [' + matrix + '] '
        + '/CharProcs << ' + ref + ' ' + (objects.length + 2) + ' 0 R >> /Encoding << /Type /Encoding /Differences [49 /one] >> '
        + '/FirstChar 49 /LastChar 49 /Widths [556] /Resources << >> >>',
      '<< /Length ' + cmd.length + ' >>\nstream\n' + cmd + 'endstream',
    );
  }
  if (mappedSpace) {
    // 映射改变取出的字符，但不会抹去画布实际绘制的字形。
    const ch = typeof mappedSpace === 'object' ? mappedSpace.character : mappedSpace;
    const pair = ch === 'symbol' ? '<A4> <0020>' : ch === 'letter' || ch === 'I' ? '<49> <0020>'
      : '<20> <00' + ch.charCodeAt(0).toString(16) + '>';
    const cmap = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n'
      + '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n'
      + '/CMapName /ToSpace def /CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n'
      + '1 beginbfchar\n' + pair + '\nendbfchar\nendcmap\n'
      + 'CMapName currentdict /CMap defineresource pop\nend\nend\n';
    objects.push('<< /Length ' + cmap.length + ' >>\nstream\n' + cmap + 'endstream');
  }
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = pdf.length.toString().padStart(10, '0');
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${offset} 00000 n \n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n`;
  return Buffer.from(`${pdf}<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'ascii');
}

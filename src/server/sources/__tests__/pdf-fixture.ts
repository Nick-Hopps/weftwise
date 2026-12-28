/** 在内存中构造文字层，保留字号和坐标，不依赖外部论文、字体或网络。 */
type Run = [x: number, y: number, text: string, size?: number];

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

/** 同一个文字对象中的相对定位、换行与逐格绘制。 */
export function makePdfWithTextCommands(commands: string, transform = ''): Buffer {
  return buildPdf([[]], transform + '\nBT /F1 10 Tf ' + commands + ' ET\n');
}

export function makePdfWithImage(page: Run[]): Buffer {
  // 正文前含一张 1 × 1 的灰度图，必须能跳过图像继续读取后面的文字位置。
  return buildPdf([page], 'q BI /W 1 /H 1 /CS /G /BPC 8 ID a EI Q\n');
}

function buildPdf(pages: Run[][], prefix: string): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${6 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Symbol >>',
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
      const font = text === '√' ? 'F2' : 'F1';
      const str = text === '√' ? '\\326' : text.replace(/[()\\]/g, '\\$&');
      return `BT /${font} ${size} Tf ${x} ${y} Td (${str}) Tj ET\n`;
    }).join('');
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
    );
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

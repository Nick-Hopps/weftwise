import { readFileSync, writeFileSync } from 'node:fs';
// 内嵌版按 1440 × 900 的桌面画布比例缩放，独立版跟随真实浏览器尺寸。
const [input, output] = process.argv.slice(2);
let html = readFileSync(input, 'utf8');
html = html
  .replaceAll('--accent', '--ww-accent')
  .replaceAll('--muted', '--ww-muted')
  .replace(/(?<![.\w])innerWidth\b/g, '1440')
  .replace(/(?<![.\w])innerHeight\b/g, '900')
  .replace(/@media\s*\((min|max)-([a-z]+):\s*(\d+)px\)/g, (_, test, dim, n) => {
    const actual = dim === 'width' ? 1440 : 900;
    return (test === 'max' ? actual <= Number(n) : actual >= Number(n)) ? '@media all' : '@media not all';
  })
  .replace(/([\d.]+)d?v(w|h)/g, (_, n, dir) => Number(n) * (dir === 'w' ? 14.4 : 9) + 'px')
  .replace(
    '</style>',
    `html,body{margin:0;padding:0;width:100%;background:transparent}#root{width:1440px;zoom:var(--scale);overflow:hidden}.app{height:900px}.toolbar{height:58px}.sidebar,.frame{min-height:0}dialog{margin:auto}.search-modal{margin-top:95px}.page{scrollbar-width:none}</style>`,
  )
  .replace(
    '<body>',
    `<body><script>function fit(){document.documentElement.style.setProperty('--scale',String(document.documentElement.clientWidth/1440))}fit();addEventListener('resize',fit);</script>`,
  );
writeFileSync(output, html);

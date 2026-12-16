import { build } from 'esbuild';
import { readFileSync as read, writeFileSync as write } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const out = resolve(process.argv[2] || 'Weftwise.html');
process.chdir(fileURLToPath(new URL('.', import.meta.url)));
await import('./build-icons.cjs');
const js = (
  await build({
    entryPoints: ['main.jsx'],
    write: false,
    bundle: true,
    format: 'iife',
    minify: true,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    legalComments: 'inline',
  })
).outputFiles[0].text;
const license = ['react', 'react-dom', 'scheduler', 'lucide-react']
  .map((x) => read('../../../node_modules/' + x + '/LICENSE', 'utf8'))
  .join('\n');
write(
  out,
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; form-action 'none'"><title>织识 · 桌面交互设计稿</title><style>${read('style.css', 'utf8')}</style></head><body><div id="root"></div><script>${js.replace(/<\/script/gi, '<\\/script')}</script><!--${license.replaceAll('--', '—')}--></body></html>`,
);
console.log(out);

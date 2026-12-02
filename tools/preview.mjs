import { build } from 'vite';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const stage = path.join(root, 'artifacts', 'preview-build');
const destination = path.join(root, 'artifacts', 'Toberune-preview.html');
process.env.VITE_TOBERUNE_MOCK = '1';

await build({
  root,
  base: './',
  build: {
    outDir: stage,
    emptyOutDir: true,
    modulePreload: false,
    cssCodeSplit: false,
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
let html = await readFile(path.join(stage, 'index.html'), 'utf8');
const script = html.match(/<script\b[^>]*\bsrc="([^"]+)"[^>]*><\/script>/);
const style = html.match(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/);
if (!script || !style) throw new Error('Cannot locate the preview bundle in index.html.');
const javascript = await readFile(path.join(stage, script[1]), 'utf8');
const css = await readFile(path.join(stage, style[1]), 'utf8');
html = html.replace(script[0], () => `<script type="module">${javascript.replace(/<\/script/gi, '<\\/script')}</script>`);
html = html.replace(style[0], () => `<style>${css}</style>`);
await mkdir(path.dirname(destination), { recursive: true });
await writeFile(destination, html);
console.log(destination);

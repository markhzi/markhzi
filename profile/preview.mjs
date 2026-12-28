// Local preview of README.md in light and dark at GitHub's README width: node profile/preview.mjs
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const port = Number(process.env.PORT) || 4321;
const root = new URL('../', import.meta.url);

async function page() {
  const readme = await readFile(new URL('README.md', root), 'utf8');
  const show = (theme) =>
    readme.replace(/<picture><source [^>]*srcset="([^"]+)"><img src="([^"]+)"/g, (_, dark, light) => `<picture><img src="/${theme === 'dark' ? dark : light}"`);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>README preview</title>
<style>
body{margin:0;display:flex;flex-wrap:wrap;font:16px/1.5 -apple-system,"Segoe UI",sans-serif}
section{flex:1 1 846px;box-sizing:border-box;padding:24px 16px}
article{max-width:846px;margin:auto}h1{max-width:846px;margin:0 auto 16px;font-size:16px}
p{margin:0 0 16px}img{max-width:100%;vertical-align:middle;box-sizing:content-box}
.light{background:#fff;color:#1f2328}.dark{background:#0d1117;color:#f0f6fc}
</style>
<section class="light"><h1>Light</h1><article>${show('light')}</article></section>
<section class="dark"><h1>Dark</h1><article>${show('dark')}</article></section></html>`;
}

createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    const card = /^\/profile\/cards\/([\w-]+\.svg)$/.exec(path);
    if (path === '/') res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(await page());
    else if (card) {
      const svg = await readFile(new URL(`profile/cards/${card[1]}`, root));
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' }).end(svg);
    } else res.writeHead(404).end('Not found');
  } catch (error) {
    res.writeHead(500).end(String(error.message));
  }
}).listen(port, '127.0.0.1', () => console.log(`Preview: http://localhost:${port}`));

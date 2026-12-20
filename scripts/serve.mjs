import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const types = new Map([
  ['index.html', 'text/html'], ['style.css', 'text/css'],
  ['app.js', 'text/javascript'], ['records.js', 'text/javascript'],
  ['workbook.js', 'text/javascript'],
  ['pin-lock.js', 'text/javascript'],
  ['import-layout.js', 'text/javascript'], ['xlsx.full.min.js', 'text/javascript'],
  ['SheetJS-LICENSE.txt', 'text/plain'],
]);
const port = Number(process.env.PORT || 4173);
createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  const file = path.endsWith('/') ? 'index.html' : path.split('/').at(-1);
  if (!types.has(file)) {
    response.writeHead(404).end();
    return;
  }
  try {
    const body = await readFile(new URL(`../site/${file}`, import.meta.url));
    response.writeHead(200, { 'Content-Type': `${types.get(file)}; charset=utf-8` }).end(body);
  } catch {
    response.writeHead(500).end();
  }
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/`));

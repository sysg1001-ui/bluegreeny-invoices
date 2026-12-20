import { copyFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const publicFiles = [
  'index.html',
  'style.css',
  'app.js',
  'pin-lock.js',
  'records.js',
  'import-layout.js',
  'workbook.js',
  'xlsx.full.min.js',
  'SheetJS-LICENSE.txt',
];

if (!process.argv[2]) throw new Error('Specify a new output directory.');
const destination = resolve(process.argv[2]);
await mkdir(destination);
await Promise.all(publicFiles.map((name) =>
  copyFile(new URL('../site/' + name, import.meta.url), join(destination, name))));

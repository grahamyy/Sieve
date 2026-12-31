// Files the server hands out.
import { readFileSync } from 'node:fs';
import { icon } from './icon.js';

const read = (name) => readFileSync(new URL(`../public/${name}`, import.meta.url));

export const ASSETS = {
  'index.html': read('index.html'),
  'manifest.webmanifest': read('manifest.webmanifest'),
  'icon-180.png': icon(180),
  'icon-512.png': icon(512),
};

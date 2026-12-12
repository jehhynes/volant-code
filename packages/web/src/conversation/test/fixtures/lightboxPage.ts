// The page for lightbox.int.test.ts, bundled for a real browser: a Markdown document's three pictures, made in the page, and the picture viewer
// over them. `openViewer()` opens it at the first; the html element's `phone` class gives the phone's layout, as the page sets it.
import { lightbox } from '../../lightbox.js';

const picture = (width: number, height: number, fill: string): string => {
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const draw = canvas.getContext('2d')!;

  draw.fillStyle = fill;
  draw.fillRect(0, 0, width, height);
  // A grid, so a screenshot shows where the picture is.
  draw.strokeStyle = '#ffffff';
  for (let x = 0; x < width; x += 100) draw.strokeRect(x, 0, 100, height);
  for (let y = 0; y < height; y += 100) draw.strokeRect(0, y, width, 100);
  return canvas.toDataURL();
};

const doc = document.createElement('div');

doc.className = 'md-doc body';
doc.innerHTML = [
  ['Wide chart', 2400, 1600, '#2f5eea'],
  ['Phone screen', 390, 844, '#1f7a3a'],
  ['Badge', 140, 56, '#b3261e'],
]
  .map(([alt, width, height, fill]) => `<span class="picture thumb"><img alt="${alt}" src="${picture(width as number, height as number, fill as string)}" data-action="picture" role="button" tabindex="0"></span>`)
  .join('');

const host = document.createElement('div');

document.getElementById('root')!.append(doc, host);

const viewer = lightbox({ host, layers: { sync: () => {} }, openFile: () => {}, phone: () => document.documentElement.classList.contains('phone'), signal: new AbortController().signal });

(window as unknown as { openViewer: () => void }).openViewer = () => viewer.open(doc.querySelector('img')!);

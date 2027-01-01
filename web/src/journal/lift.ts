// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Where this browser puts a figure in its line. Fonts differ (Consolas draws 8% of its size above the middle, an iPhone's in it) and so do browsers, which round to whole pixels; `text-box` puts it right everywhere but in a box one types in. */

/** Each size of letters typed in, and its line, in rem. */
const SIZES = [['--lift-s', 0.6875, 0.875], ['--lift-m', 0.75, 0.875], ['--lift-f', 0.8125, 1], ['--lift-l', 1, 1.25]] as const;

/** Sets each size's `--lift-…` on the page: how far above the middle of its line a figure is drawn, in pixels. Asked at each opening, the page's text size being a setting. */
export function measureLift(): void {
  const root = document.documentElement;
  const pen = document.createElement('canvas').getContext('2d');
  if (!pen) return;
  const line = document.createElement('div');
  // Nothing in it but a point on the line the letters stand on.
  const foot = document.createElement('i');
  foot.style.cssText = 'display: inline-block; width: 0; height: 0';
  line.append(foot);
  document.body.append(line);
  for (const [name, rem, high] of SIZES) {
    line.style.cssText = `position: fixed; top: 0; visibility: hidden; line-height: ${high}rem; font-size: ${rem}rem`;
    const { fontSize, fontFamily } = getComputedStyle(line);
    pen.font = `${fontSize} ${fontFamily}`;
    const box = line.getBoundingClientRect();
    const middle = foot.getBoundingClientRect().bottom - pen.measureText('0').actualBoundingBoxAscent / 2;
    root.style.setProperty(name, `${Math.round(box.top + box.height / 2 - middle - 0.01)}px`);
  }
  line.remove();
}

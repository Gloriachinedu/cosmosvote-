// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { preprocessCSS, resolveConfig } from 'vite';
import { describe, expect, it } from 'vitest';

const src = join(process.cwd(), 'src');
const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).map(f => join(src, f));
const cssFiles = files.filter(f => f.endsWith('.css'));
const componentFiles = files.filter(f => f.endsWith('.tsx') && !f.includes('test'));

const MOTION = /^(?:transition|animation)(?:-[\w-]+)?\s*:/;
const ALLOWED = /prefers-reduced-motion:\s*no-preference/;

/** Returns motion declarations that sit outside a no-preference media query. */
function unguardedMotion(css: string): string[] {
  const open: string[] = [];
  const found: string[] = [];
  for (const [, text, end] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]*)([{};])/g)) {
    const part = text.trim();
    if (end === '{') {
      open.push(part);
      continue;
    }
    if (MOTION.test(part) && !open.some(rule => ALLOWED.test(rule))) found.push(part);
    if (end === '}') open.pop();
  }
  return found;
}

describe('prefers-reduced-motion', () => {
  it('detects unguarded motion', () => {
    expect(unguardedMotion('.a { transition: color 1s }')).toHaveLength(1);
    expect(unguardedMotion('@media (prefers-reduced-motion: no-preference) { .a { animation: x 1s; } }')).toEqual([]);
  });

  it('guards every transition and animation in the generated CSS', async () => {
    const config = await resolveConfig({ configFile: false, root: process.cwd() }, 'build');
    let generated = '';
    for (const file of cssFiles) {
      const { code } = await preprocessCSS(readFileSync(file, 'utf8'), file, config);
      expect(unguardedMotion(code), file).toEqual([]);
      generated += code;
    }
    expect(generated).toMatch(ALLOWED);
  });

  it('keeps motion out of inline styles, which cannot use media queries', () => {
    for (const file of componentFiles) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/\b(?:transition|animation)\s*:\s*['"`]|@keyframes/);
    }
  });
});

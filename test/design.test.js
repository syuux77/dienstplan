// Wacht darüber, dass die App nur Werte aus css/tokens.css nutzt (Regeln: DESIGN.md)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CODE_COLORS, ABS_TYPES } from '../js/data.js';

const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const tokens = Object.fromEntries([...read('css/tokens.css').matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
const css = read('css/app.css');
const js = read('js/app.js');

test('app.css: keine festen Farben, Schriftgrößen, Rundungen oder Abstände', () => {
  assert.deepEqual(css.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi)?.filter((c) => c !== 'rgba(0,0,0,0)') ?? [], []);
  assert.deepEqual(css.match(/font-size:\s*\d[^;]*/g) ?? [], []);
  assert.deepEqual((css.match(/border-radius:\s*[^;]+/g) ?? []).filter((r) => /\dpx/.test(r)), []);
  assert.deepEqual((css.match(/(?<![\w-])(?:padding|margin|gap)(?:-\w+)?:\s*[^;]+/g) ?? []).filter((r) => /(?<![\d.])(?!1px)\d+px/.test(r)), []);
});

test('app.js: Farben kommen aus den Tokens', () => {
  assert.deepEqual(js.match(/(?:color|background)[^;"`]*#[0-9a-f]{3,6}\b/gi) ?? [], []);
});

test('jede benutzte Variable gibt es', () => {
  const used = new Set([...(css + js).matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]));
  assert.deepEqual([...used].filter((v) => !tokens[v]), []);
});

test('Excel-Farben entsprechen den Tokens', () => {
  Object.entries(CODE_COLORS).forEach(([c, [bg, ink]]) => {
    const t = (ABS_TYPES[c] ? '--abs-' : '--shift-') + c.toLowerCase();
    assert.equal(bg, tokens[t], c);
    assert.equal(ink, tokens[t + '-ink'], c);
  });
});

test('Kontraste: Text mindestens 4,5 zu 1, Zeichen und Ränder mindestens 3 zu 1', () => {
  const lum = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
  const ratio = (a, b) => { const [x, y] = [lum(tokens[a]), lum(tokens[b])].sort((p, q) => q - p); return (x + .05) / (y + .05); };
  const text = [['--ink', '--bg'], ['--ink-2', '--subtle'], ['--muted', '--surface'], ['--muted', '--bg'], ['--muted', '--subtle'], ['--muted', '--row-active'],
    ['--on-solid', '--primary'], ['--on-solid', '--error'], ['--primary', '--primary-soft'], ['--primary-strong', '--primary-soft'],
    ['--error-ink', '--error-soft'], ['--warn-ink', '--warn-soft'], ['--ok-ink', '--ok-soft'],
    ...Object.keys(CODE_COLORS).map((c) => { const t = (ABS_TYPES[c] ? '--abs-' : '--shift-') + c.toLowerCase(); return [t + '-ink', t]; })];
  text.forEach(([a, b]) => assert.ok(ratio(a, b) >= 4.5, `${a} auf ${b}: ${ratio(a, b).toFixed(2)}`));
  const shapes = [['--line-control', '--surface'], ['--line-control', '--bg'], ['--primary', '--surface'], ['--primary', '--bg'], ['--error', '--shift-f'], ['--error', '--shift-n'], ['--error', '--shift-s'], ['--warn-ink', '--shift-f'], ['--warn-ink', '--shift-s'], ['--warn-ink', '--shift-n']];
  shapes.forEach(([a, b]) => assert.ok(ratio(a, b) >= 3, `${a} auf ${b}: ${ratio(a, b).toFixed(2)}`));
});

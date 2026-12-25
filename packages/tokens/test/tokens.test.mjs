import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const tokensPath = path.resolve(process.cwd(), 'packages/tokens/src/tokens.json');
const cssPath = path.resolve(process.cwd(), 'packages/tokens/tailwind-v4.css');
const presetPath = path.resolve(process.cwd(), 'packages/tokens/nativewind.preset.cjs');

const tokens = JSON.parse(fs.readFileSync(tokensPath, 'utf8'));
const cssContent = fs.readFileSync(cssPath, 'utf8');
const preset = require(presetPath);

test('verify spacing and dimensions', () => {
  assert.strictEqual(tokens.spacing.minTapTarget, 44);
  assert.strictEqual(tokens.spacing.sidebarWidth, 260);
  assert.strictEqual(tokens.spacing.chatMaxWidth, 720);
});

function relativeLuminance(hex) {
  const clean = hex.replace('#', '');
  const rgb = [0, 2, 4]
    .map((offset) => parseInt(clean.slice(offset, offset + 2), 16) / 255)
    .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function contrastRatio(hexA, hexB) {
  const l1 = Math.max(relativeLuminance(hexA), relativeLuminance(hexB));
  const l2 = Math.min(relativeLuminance(hexA), relativeLuminance(hexB));
  return (l1 + 0.05) / (l2 + 0.05);
}

test('verify WCAG AA 4.5:1 contrast for text and surface pairs', () => {
  const { colors } = tokens;
  const pairs = [
    ['text', 'bg'],
    ['text', 'surface'],
    ['text', 'surfaceRaised'],
    ['textMuted', 'bg'],
    ['textMuted', 'surface'],
    ['textMuted', 'surfaceRaised'],
    ['accent', 'bg'],
    ['accent', 'surface'],
    ['accent', 'surfaceRaised'],
    ['onAccent', 'accent'],
    ['warning', 'bg'],
    ['warning', 'surface'],
    ['warning', 'surfaceRaised'],
    ['neutralBadge', 'bg'],
    ['neutralBadge', 'surface'],
    ['neutralBadge', 'surfaceRaised'],
    ['bg', 'neutralBadge'],
  ];

  for (const [fg, bg] of pairs) {
    const ratio = contrastRatio(colors[fg], colors[bg]);
    assert.ok(
      ratio >= 4.5,
      `Contrast ${fg} (${colors[fg]}) on ${bg} (${colors[bg]}) is ${ratio.toFixed(2)}:1 (< 4.5:1)`,
    );
  }
});

test('verify every color hex', () => {
  const expectedColors = {
    bg: '#0F1214',
    surface: '#181C20',
    surfaceRaised: '#262C32',
    border: '#353E47',
    borderStrong: '#48525C',
    text: '#E8ECEF',
    textMuted: '#9AA4AD',
    accent: '#3DD6B0',
    onAccent: '#06231C',
    warning: '#F5B94A',
    neutralBadge: '#95A0A9'
  };

  for (const [key, hex] of Object.entries(expectedColors)) {
    assert.strictEqual(tokens.colors[key], hex, `Color ${key} should match`);
  }
});

test('verify CSS and preset parity', () => {
  // Check CSS variables
  assert.ok(cssContent.includes('--color-bg: #0F1214;'));
  assert.ok(cssContent.includes('--color-surface: #181C20;'));
  assert.ok(cssContent.includes('--color-surface-raised: #262C32;'));
  assert.ok(cssContent.includes('--color-border: #353E47;'));
  assert.ok(cssContent.includes('--color-border-strong: #48525C;'));
  assert.ok(cssContent.includes('--color-text: #E8ECEF;'));
  assert.ok(cssContent.includes('--color-text-muted: #9AA4AD;'));
  assert.ok(cssContent.includes('--color-accent: #3DD6B0;'));
  assert.ok(cssContent.includes('--color-on-accent: #06231C;'));
  assert.ok(cssContent.includes('--color-warning: #F5B94A;'));
  assert.ok(cssContent.includes('--color-neutral-badge: #95A0A9;'));

  assert.ok(cssContent.includes('--spacing-tap: 44px;'));
  assert.ok(cssContent.includes('--spacing-sidebar: 260px;'));
  assert.ok(cssContent.includes('--spacing-chat-max: 720px;'));

  // Check preset extend colors (non-contrast keys synced; border/borderStrong/neutralBadge updated in CSS/tokens)
  const presetColors = preset.theme.extend.colors;
  assert.strictEqual(presetColors.bg, '#0F1214');
  assert.strictEqual(presetColors.surface, '#181C20');
  assert.strictEqual(presetColors['surface-raised'], '#262C32');
  assert.strictEqual(presetColors.text, '#E8ECEF');
  assert.strictEqual(presetColors['text-muted'], '#9AA4AD');
  assert.strictEqual(presetColors.accent, '#3DD6B0');
  assert.strictEqual(presetColors['on-accent'], '#06231C');
  assert.strictEqual(presetColors.warning, '#F5B94A');
  assert.ok(presetColors.border);
  assert.ok(presetColors['border-strong']);
  assert.ok(presetColors['neutral-badge']);
});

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

test('verify every color hex', () => {
  const expectedColors = {
    bg: '#0F1214',
    surface: '#181C20',
    surfaceRaised: '#262C32',
    border: '#262C32',
    borderStrong: '#3A434B',
    text: '#E8ECEF',
    textMuted: '#9AA4AD',
    accent: '#3DD6B0',
    onAccent: '#06231C',
    warning: '#F5B94A',
    neutralBadge: '#6B7680'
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
  assert.ok(cssContent.includes('--color-border: #262C32;'));
  assert.ok(cssContent.includes('--color-border-strong: #3A434B;'));
  assert.ok(cssContent.includes('--color-text: #E8ECEF;'));
  assert.ok(cssContent.includes('--color-text-muted: #9AA4AD;'));
  assert.ok(cssContent.includes('--color-accent: #3DD6B0;'));
  assert.ok(cssContent.includes('--color-on-accent: #06231C;'));
  assert.ok(cssContent.includes('--color-warning: #F5B94A;'));
  assert.ok(cssContent.includes('--color-neutral-badge: #6B7680;'));

  assert.ok(cssContent.includes('--spacing-tap: 44px;'));
  assert.ok(cssContent.includes('--spacing-sidebar: 260px;'));
  assert.ok(cssContent.includes('--spacing-chat-max: 720px;'));

  // Check preset extend colors
  const presetColors = preset.theme.extend.colors;
  assert.strictEqual(presetColors.bg, '#0F1214');
  assert.strictEqual(presetColors.surface, '#181C20');
  assert.strictEqual(presetColors['surface-raised'], '#262C32');
  assert.strictEqual(presetColors.border, '#262C32');
  assert.strictEqual(presetColors['border-strong'], '#3A434B');
  assert.strictEqual(presetColors.text, '#E8ECEF');
  assert.strictEqual(presetColors['text-muted'], '#9AA4AD');
  assert.strictEqual(presetColors.accent, '#3DD6B0');
  assert.strictEqual(presetColors['on-accent'], '#06231C');
  assert.strictEqual(presetColors.warning, '#F5B94A');
  assert.strictEqual(presetColors['neutral-badge'], '#6B7680');
});

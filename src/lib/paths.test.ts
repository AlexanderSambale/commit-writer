// Package asset resolution: assets must resolve from the package root, not
// from cwd, for source and build layouts alike.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { assetPath, assetText, packageRoot } from './paths.ts';

test('packageRoot is the directory holding package.json', () => {
  assert.ok(existsSync(join(packageRoot(), 'package.json')));
});

test('assetPath resolves a shipped system prompt', () => {
  assert.ok(existsSync(assetPath('system-prompts/commit-split.md')));
});

test('assetPath resolves the commitlint config', () => {
  assert.ok(existsSync(assetPath('scripts/commitlint.config.ts')));
});

test('assetText reads an asset as utf8', () => {
  assert.match(assetText('system-prompts/commit-rewrite.md'), /commit/i);
});

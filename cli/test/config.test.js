import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { findProjectRoot, createConfig, TEMPLATE_CONFIG, RULESYNC_BIN, PKG_ROOT, readPackageVersion, readDependencyPackage } from '../lib/config.js';
import { parseJsonc } from '../lib/jsonc.js';

test('createConfig：用範本建立 rulesync.jsonc 與 .rulesync/，已存在就不覆蓋', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-init-'));
  const first = createConfig({ root });
  assert.equal(first.created, true);
  assert.ok(fs.existsSync(path.join(root, '.rulesync')));
  const cfg = parseJsonc(fs.readFileSync(first.file, 'utf8'));
  assert.deepEqual(cfg.targets, ['claudecode', 'codexcli']);
  assert.ok(cfg.features.includes('skills'));
  assert.equal(fs.readFileSync(first.file, 'utf8'), fs.readFileSync(TEMPLATE_CONFIG, 'utf8'));
  fs.writeFileSync(first.file, '{"targets":["claudecode"]}');
  assert.equal(createConfig({ root }).created, false);
  assert.equal(fs.readFileSync(first.file, 'utf8'), '{"targets":["claudecode"]}');
});

test('findProjectRoot：往上找 rulesync.jsonc，找不到就用起點，環境變數可覆蓋', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-root-'));
  const project = path.join(base, 'project');
  const deep = path.join(project, 'a', 'b');
  fs.mkdirSync(deep, { recursive: true });
  fs.writeFileSync(path.join(project, 'rulesync.jsonc'), '{}');
  assert.equal(findProjectRoot(deep, {}), project);
  assert.equal(findProjectRoot(project, {}), project);
  const nowhere = path.join(base, 'nowhere');
  fs.mkdirSync(nowhere);
  assert.equal(findProjectRoot(nowhere, {}), nowhere);
  assert.equal(findProjectRoot(deep, { AI_TOOLKIT_ROOT: nowhere }), nowhere);
});

test('RULESYNC_BIN 用模組解析找到 rulesync 的入口檔，不綁死在專案的 node_modules', () => {
  assert.ok(fs.existsSync(RULESYNC_BIN), RULESYNC_BIN);
  assert.ok(fs.existsSync(path.join(PKG_ROOT, 'package.json')));
});

test('readPackageVersion 讀得到 rulesync 的版本（exports 沒開放 ./package.json 也行）', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(readPackageVersion('rulesync'), lock.packages['node_modules/rulesync'].version);
  assert.match(readPackageVersion(), /^\d+\.\d+\.\d+/);
  assert.equal(readPackageVersion('no-such-package-xyz'), '未安裝');
});

test('readDependencyPackage：exports 擋住 ./package.json、子目錄另有 package.json 時，仍找到套件本身的', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-dep-'));
  const dir = path.join(root, 'node_modules', 'fake-dep');
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fake-dep', version: '9.8.7', exports: { '.': { require: './dist/index.cjs' } } }));
  fs.writeFileSync(path.join(dir, 'dist', 'package.json'), JSON.stringify({ type: 'commonjs' }));
  fs.writeFileSync(path.join(dir, 'dist', 'index.cjs'), 'module.exports = {};');
  const req = createRequire(path.join(root, 'index.js'));
  assert.throws(() => req.resolve('fake-dep/package.json'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
  const { dir: found, pkg } = readDependencyPackage('fake-dep', req);
  assert.equal(found, fs.realpathSync(dir));
  assert.equal(pkg.version, '9.8.7');
});

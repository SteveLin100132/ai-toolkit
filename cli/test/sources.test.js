import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildSourceEntry, sourceKey, mergeEntry, upsertSourceText, upsertSource, readSources, shadowedByLocal, listCurated, parseOutdatedLine, describeSource,
} from '../lib/sources.js';
import { parseJsonc } from '../lib/jsonc.js';
import { parseArgs, inferFeatures } from '../headless.js';
import { TEMPLATE_CONFIG } from '../lib/config.js';

test('buildSourceEntry：手動輸入的照 rulesync 原生路徑，預設路徑不寫', () => {
  assert.deepEqual(
    buildSourceEntry({ source: 'anthropics/skills', features: ['skills'], selections: { skills: ['pdf', 'docx', 'pdf'] } }),
    { source: 'anthropics/skills', skills: ['docx', 'pdf'] },
  );
  // 沒選項目＝全部（*）；ref 寫成欄位
  assert.deepEqual(
    buildSourceEntry({ source: 'acme/x', ref: ' v1.0.0 ', features: ['subagents', 'commands'] }),
    { source: 'acme/x', ref: 'v1.0.0', subagents: ['*'], commands: ['*'] },
  );
  // 子目錄：path 是 skills 目錄本身，commandsPath／subagentsPath 各自獨立
  assert.deepEqual(
    buildSourceEntry({ source: 'acme/x', subPath: 'packages/ai', features: ['skills', 'commands'], selections: { commands: ['review'] } }),
    { source: 'acme/x', skills: ['*'], path: 'packages/ai/skills', commands: ['review'], commandsPath: 'packages/ai/commands' },
  );
});

test('buildSourceEntry：從清單選的 rulesync 專案，路徑補上 .rulesync/', () => {
  assert.deepEqual(
    buildSourceEntry({ source: 'acme/team-ai', fromList: true, features: ['skills', 'subagents', 'commands'], selections: { skills: ['a'] } }),
    {
      source: 'acme/team-ai',
      skills: ['a'], path: '.rulesync/skills',
      subagents: ['*'], subagentsPath: '.rulesync/subagents',
      commands: ['*'], commandsPath: '.rulesync/commands',
    },
  );
  assert.equal(buildSourceEntry({ source: 'acme/m', fromList: true, subPath: 'apps/web', features: ['skills'] }).path, 'apps/web/.rulesync/skills');
  // 沒勾的功能不寫：rulesync 只要看到任一選擇欄位，就不會預設裝全部 skill
  assert.equal(buildSourceEntry({ source: 'acme/m', fromList: true, features: ['commands'] }).skills, undefined);
});

test('sourceKey：倉庫寫法不同但相同就是同一筆；ref 或路徑不同就是不同筆', () => {
  const a = { source: 'acme/x', skills: ['a'] };
  assert.equal(sourceKey(a), sourceKey({ source: 'https://github.com/Acme/x.git', skills: ['b'] }));
  assert.equal(sourceKey(a), sourceKey({ source: 'acme/x', path: 'skills' }));
  assert.notEqual(sourceKey(a), sourceKey({ source: 'acme/x', ref: 'v1' }));
  assert.notEqual(sourceKey(a), sourceKey({ source: 'acme/x', path: '.rulesync/skills' }));
  assert.notEqual(sourceKey(a), sourceKey({ source: 'acme/x', commandsPath: '.rulesync/commands' }));
});

test('mergeEntry：聯集、* 優先、保留舊筆「沒寫選擇＝全部 skill」的意思', () => {
  assert.deepEqual(mergeEntry({ source: 's', skills: ['b'] }, { source: 's', skills: ['a'], commands: ['c'] }), { source: 's', skills: ['a', 'b'], commands: ['c'] });
  assert.deepEqual(mergeEntry({ source: 's', skills: ['a'] }, { source: 's', skills: ['*'] }).skills, ['*']);
  assert.deepEqual(mergeEntry({ source: 's' }, { source: 's', subagents: ['x'] }), { source: 's', skills: ['*'], subagents: ['x'] });
  // 只有 rules 的舊筆：不能自動補上 skills
  assert.equal(mergeEntry({ source: 's', rules: ['r'] }, { source: 's', commands: ['c'] }).skills, undefined);
});

const BASE = `{
  // 頂端註解
  "targets": ["claudecode"], // 行尾註解
  /* 區塊註解 */
  "global": false
}
`;

test('upsertSourceText：沒有 sources 時新增，註解都保留', () => {
  const r = upsertSourceText(BASE, { source: 'acme/x', skills: ['a'] });
  assert.equal(r.action, 'added');
  for (const c of ['// 頂端註解', '// 行尾註解', '/* 區塊註解 */']) assert.ok(r.text.includes(c), c);
  assert.deepEqual(parseJsonc(r.text).sources, [{ source: 'acme/x', skills: ['a'] }]);
  assert.deepEqual(parseJsonc(r.text).targets, ['claudecode']);
});

test('upsertSourceText：同來源合併、不同來源附加、內容相同不改檔', () => {
  let { text } = upsertSourceText(BASE, { source: 'acme/x', skills: ['a'] });
  text = text.replace('"source": "acme/x",', '"source": "acme/x", // 團隊共用');
  const merged = upsertSourceText(text, { source: 'acme/x', skills: ['b'] });
  assert.equal(merged.action, 'merged');
  assert.deepEqual(parseJsonc(merged.text).sources, [{ source: 'acme/x', skills: ['a', 'b'] }]);
  assert.ok(merged.text.includes('// 頂端註解'));
  assert.ok(merged.text.includes('// 團隊共用'), '這筆裡面的註解也要保留');

  const added = upsertSourceText(merged.text, { source: 'acme/x', ref: 'v2', skills: ['a'] });
  assert.equal(added.action, 'added');
  assert.equal(parseJsonc(added.text).sources.length, 2);
  assert.equal(parseJsonc(added.text).sources[1].ref, 'v2');

  const same = upsertSourceText(added.text, { source: 'acme/x', ref: 'v2', skills: ['a'] });
  assert.equal(same.action, 'unchanged');
  assert.equal(same.text, added.text);
});

test('upsertSourceText：sources 是空陣列、或有結尾逗號的 JSONC 也能寫', () => {
  const empty = upsertSourceText('{\n  "sources": [],\n}\n', { source: 'a/b' });
  assert.deepEqual(parseJsonc(empty.text).sources, [{ source: 'a/b' }]);
  const tmpl = fs.readFileSync(TEMPLATE_CONFIG, 'utf8');
  const r = upsertSourceText(tmpl, { source: 'a/b', commands: ['*'] });
  assert.deepEqual(parseJsonc(r.text).sources, [{ source: 'a/b', commands: ['*'] }]);
  // 範本原有的註解都還在
  for (const line of tmpl.split('\n').filter((l) => l.trim().startsWith('//'))) assert.ok(r.text.includes(line), line);
});

test('upsertSource／readSources：寫檔並回傳原內容（失敗時用來還原）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-src-'));
  const file = path.join(dir, 'rulesync.jsonc');
  fs.writeFileSync(file, BASE);
  const r = upsertSource({ source: 'acme/x', skills: ['a'] }, { file });
  assert.equal(r.before, BASE);
  assert.deepEqual(readSources({ file }), [{ source: 'acme/x', skills: ['a'] }]);
  assert.deepEqual(readSources({ file: path.join(dir, 'none.jsonc') }), []);
});

test('shadowedByLocal：本機已有同名的項目會被列出', () => {
  assert.deepEqual(
    shadowedByLocal({ skills: ['a', 'b'], commands: ['c'] }, { skills: ['b'], commands: ['c', 'd'], subagents: ['a'] }),
    [{ feature: 'skills', name: 'b' }, { feature: 'commands', name: 'c' }],
  );
});

test('listCurated：只列 .curated/ 底下的項目', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-cur-'));
  fs.mkdirSync(path.join(root, 'skills', '.curated', 'pdf'), { recursive: true });
  fs.mkdirSync(path.join(root, 'skills', 'local-skill'), { recursive: true });
  fs.mkdirSync(path.join(root, 'commands', '.curated'), { recursive: true });
  fs.writeFileSync(path.join(root, 'commands', '.curated', 'review.md'), '');
  fs.writeFileSync(path.join(root, 'commands', '.curated', 'notes.txt'), '');
  assert.deepEqual(listCurated(root), { skills: ['pdf'], subagents: [], commands: ['review'] });
});

test('parseOutdatedLine：解析 rulesync install --outdated 的輸出', () => {
  assert.deepEqual(parseOutdatedLine('up to date  acme/x (main): abc123'), { status: 'up-to-date', source: 'acme/x', ref: 'main', from: 'abc123', to: 'abc123' });
  assert.deepEqual(parseOutdatedLine('outdated    acme/x (v1): abc -> def'), { status: 'outdated', source: 'acme/x', ref: 'v1', from: 'abc', to: 'def' });
  assert.deepEqual(parseOutdatedLine('not locked  acme/x (main): -> def'), { status: 'not-locked', source: 'acme/x', ref: 'main', from: null, to: 'def' });
  assert.deepEqual(parseOutdatedLine('failed      acme/x: GitHubClientError: rate limit'), { status: 'failed', source: 'acme/x', error: 'GitHubClientError: rate limit' });
  assert.equal(parseOutdatedLine('Could not resolve 1 of 1 source(s)'), null);
});

test('describeSource：簡短描述', () => {
  assert.equal(describeSource({ source: 'a/b', ref: 'v1', skills: ['x'], commands: ['*'] }), 'a/b@v1（Skills x；Commands *）');
  assert.equal(describeSource({ source: 'a/b' }), 'a/b（Skills *）');
});

test('headless：fetch --mode install 的參數與功能推斷', () => {
  const a = parseArgs(['fetch', 'acme/x', '--mode', 'install', '--subagents', 'r1,r2', '--commands', 'c']);
  assert.equal(a.mode, 'install');
  assert.deepEqual(a.subagents, ['r1', 'r2']);
  assert.deepEqual(inferFeatures(a), ['subagents', 'commands']);
  assert.deepEqual(inferFeatures(parseArgs(['fetch', 'acme/x', '--mode', 'install'])), ['skills']);
  // fetch 模式維持原本預設
  assert.deepEqual(inferFeatures(parseArgs(['fetch', 'acme/x', '--commands', 'c'])), ['skills']);
  assert.equal(parseArgs(['update', '--check']).check, true);
});

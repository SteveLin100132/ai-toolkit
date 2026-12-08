import fs from 'node:fs';
import path from 'node:path';
import { modify, applyEdits } from 'jsonc-parser';
import { parseJsonc } from './jsonc.js';
import { CONFIG_FILE, ROOT, SOURCE_ROOT, FEATURES } from './config.js';
import { featureRoot } from './remote.js';

// rulesync install 的宣告式來源（rulesync.jsonc 的 sources）。欄位與預設值以 rulesync 43.20.1 的
// SourceEntrySchema 與 getSourceFilters 為準：
// - path 是「skills 目錄」本身（預設 skills），不是倉庫子目錄；commandsPath／subagentsPath 各自獨立（預設 commands／subagents）
// - skills、rules、commands、subagents 都沒寫時預設裝全部 skill；只要寫了其中一個，沒寫的功能就不裝
// - 空陣列是錯誤；* 表示全部
// - 本機 .rulesync/ 有同名項目時以本機為準，遠端的不會取回

export const LOCK_FILE = path.join(ROOT, 'rulesync.lock');
export const CURATED_DIR = '.curated';
export const INSTALLABLE_FEATURES = ['skills', 'subagents', 'commands'];
const PATH_FIELDS = { skills: 'path', subagents: 'subagentsPath', commands: 'commandsPath' };

const joinPath = (...parts) => parts.filter(Boolean).join('/').replace(/\/+/g, '/').replace(/^\.\//, '');

// 產生一筆 source。fromList：從清單選的 rulesync 專案，內容在 <subPath>/.rulesync/ 底下；
// 否則照 rulesync fetch 的語意，<subPath>/ 底下直接有 skills/、subagents/、commands/。
// selections：{ skills, subagents, commands }，值是名稱陣列；空陣列或 undefined 表示「全部」，
// 不在 features 裡的功能不寫（rulesync 就不會裝）
export function buildSourceEntry({ source, ref = '', subPath = '', fromList = false, features, selections = {} }) {
  const root = featureRoot(subPath.trim(), { bare: !fromList });
  const entry = { source };
  if (ref.trim()) entry.ref = ref.trim();
  for (const f of INSTALLABLE_FEATURES) {
    if (!features.includes(f)) continue;
    const names = selections[f];
    entry[f] = names?.length ? [...new Set(names)].sort() : ['*'];
    // 預設路徑（skills、subagents、commands）就不寫，rulesync.jsonc 比較乾淨
    const p = joinPath(root, FEATURES[f].sourceDir);
    if (p !== FEATURES[f].sourceDir) entry[PATH_FIELDS[f]] = p;
  }
  return entry;
}

// 同一個倉庫、ref、各功能路徑視為同一筆，合併項目而不是重複新增。
// 路徑沒寫時用 rulesync 的預設值比對
const normSource = (s) => s.replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/^github:/, '').replace(/\.git$/, '').replace(/\/+$/, '').toLowerCase();
export function sourceKey(entry) {
  const paths = INSTALLABLE_FEATURES.map((f) => entry[PATH_FIELDS[f]] ?? FEATURES[f].sourceDir);
  return [entry.transport ?? 'github', normSource(entry.source), entry.ref ?? '', ...paths].join('\u0000');
}

// 合併選擇：任一邊是 * 就是 *；否則取聯集
function mergeNames(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a.includes('*') || b.includes('*')) return ['*'];
  return [...new Set([...a, ...b])].sort();
}

export function mergeEntry(existing, incoming) {
  const out = { ...existing };
  // 舊的那筆沒有寫任何選擇時，rulesync 會裝全部 skill：合併時要保留這個意思
  const implicitSkills = INSTALLABLE_FEATURES.every((f) => existing[f] === undefined) && existing.rules === undefined;
  if (implicitSkills) out.skills = ['*'];
  for (const f of INSTALLABLE_FEATURES) {
    if (incoming[f] === undefined) continue;
    out[f] = mergeNames(out[f], incoming[f]);
    if (incoming[PATH_FIELDS[f]] !== undefined) out[PATH_FIELDS[f]] = incoming[PATH_FIELDS[f]];
  }
  return out;
}

const FORMAT = { tabSize: 2, insertSpaces: true, eol: '\n' };
function detectFormat(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const indent = text.match(/^([ \t]+)["}]/m)?.[1] ?? '  ';
  const insertSpaces = !indent.includes('\t');
  return { ...FORMAT, eol, insertSpaces, tabSize: insertSpaces ? indent.length : 1 };
}

// 把一筆 source 寫進 rulesync.jsonc 的文字，保留註解與既有格式。
// 回傳 { text, action: 'added'|'merged'|'unchanged', index, entry }
export function upsertSourceText(text, entry) {
  const config = parseJsonc(text);
  const sources = Array.isArray(config.sources) ? config.sources : null;
  const formattingOptions = detectFormat(text);
  if (!sources) {
    const edits = modify(text, ['sources'], [entry], { formattingOptions });
    return { text: applyEdits(text, edits), action: 'added', index: 0, entry };
  }
  const key = sourceKey(entry);
  const index = sources.findIndex((s) => s && typeof s.source === 'string' && sourceKey(s) === key);
  if (index < 0) {
    const edits = modify(text, ['sources', sources.length], entry, { formattingOptions, isArrayInsertion: true });
    return { text: applyEdits(text, edits), action: 'added', index: sources.length, entry };
  }
  const merged = mergeEntry(sources[index], entry);
  if (JSON.stringify(merged) === JSON.stringify(sources[index])) return { text, action: 'unchanged', index, entry: merged };
  // 逐欄位改，不整筆覆寫：這筆裡面的註解也能留下來
  let out = text;
  for (const [k, v] of Object.entries(merged)) {
    if (JSON.stringify(v) === JSON.stringify(sources[index][k])) continue;
    out = applyEdits(out, modify(out, ['sources', index, k], v, { formattingOptions }));
  }
  return { text: out, action: 'merged', index, entry: merged };
}

export function upsertSource(entry, { file = CONFIG_FILE } = {}) {
  const before = fs.readFileSync(file, 'utf8');
  const result = upsertSourceText(before, entry);
  if (result.action !== 'unchanged') fs.writeFileSync(file, result.text);
  return { ...result, before };
}

// 讀 rulesync.jsonc 的 sources（沒有就回空陣列）
export function readSources({ file = CONFIG_FILE } = {}) {
  if (!fs.existsSync(file)) return [];
  const raw = parseJsonc(fs.readFileSync(file, 'utf8'));
  return Array.isArray(raw.sources) ? raw.sources : [];
}

// 一筆 source 的簡短描述：owner/repo@ref（功能：項目）
export function describeSource(entry) {
  const parts = INSTALLABLE_FEATURES.filter((f) => entry[f]).map((f) => `${FEATURES[f].label} ${entry[f].join(',')}`);
  if (!parts.length && !entry.rules) parts.push(`${FEATURES.skills.label} *`);
  if (entry.rules) parts.push(`${FEATURES.rules.label} ${entry.rules.join(',')}`);
  return `${entry.source}${entry.ref ? `@${entry.ref}` : ''}（${parts.join('；')}）`;
}

// 要安裝的名稱裡，本機 .rulesync/（.curated/ 以外）已有同名、所以 rulesync 會略過遠端的那些。
// wanted、local：{ skills: [...], subagents: [...], commands: [...] }
export function shadowedByLocal(wanted, local) {
  const out = [];
  for (const f of INSTALLABLE_FEATURES) {
    const have = new Set(local[f] ?? []);
    for (const n of wanted[f] ?? []) if (have.has(n)) out.push({ feature: f, name: n });
  }
  return out;
}

// .rulesync/<feature>/.curated/ 底下目前有的項目（install 的結果）
export function listCurated(root = SOURCE_ROOT) {
  const out = {};
  for (const f of INSTALLABLE_FEATURES) {
    const dir = path.join(root, FEATURES[f].sourceDir, CURATED_DIR);
    if (!fs.existsSync(dir)) {
      out[f] = [];
      continue;
    }
    const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.'));
    out[f] = f === 'skills'
      ? entries.filter((e) => e.isDirectory()).map((e) => e.name).sort()
      : entries.filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => e.name.replace(/\.md$/, '')).sort();
  }
  return out;
}

// install --outdated 的輸出行（rulesync 43.20.1 的格式）解析成 { status, source, ref, from, to }
export function parseOutdatedLine(line) {
  const m = /^(?:\S+\s+)?(up to date|outdated|not locked|failed)\s+(.+)$/.exec(line.trim());
  if (!m) return null;
  const status = m[1].replace(/ /g, '-');
  const rest = m[2];
  if (status === 'failed') {
    const i = rest.indexOf(': ');
    return { status, source: i < 0 ? rest : rest.slice(0, i), error: i < 0 ? '' : rest.slice(i + 2) };
  }
  const mm = /^(.+?) \((.*?)\): (?:(?!->)(\S+) )?(?:-> )?(\S+)$/.exec(rest);
  if (!mm) return { status, source: rest };
  if (status === 'up-to-date') return { status, source: mm[1], ref: mm[2], from: mm[4], to: mm[4] };
  return { status, source: mm[1], ref: mm[2], from: mm[3] ?? null, to: mm[4] };
}

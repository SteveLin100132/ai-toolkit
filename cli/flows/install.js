import fs from 'node:fs';
import { FEATURES, SOURCE_ROOT, CONFIG_FILE, displayPath } from '../lib/config.js';
import { rulesync } from '../lib/run.js';
import { listSkills, listSubagents, listCommands } from '../lib/inventory.js';
import { resolveTokens, METHOD_LABELS } from '../lib/github-auth.js';
import { markReview, REVIEW_FEATURES } from '../lib/review.js';
import {
  buildSourceEntry, upsertSource, readSources, describeSource, shadowedByLocal, listCurated, parseOutdatedLine,
  LOCK_FILE, INSTALLABLE_FEATURES,
} from '../lib/sources.js';
import { log, title, blank, confirm, run, call } from './steps.js';
import { ensureConfig } from './shared.js';
import { flow as generateFlow } from './generate.js';

// 「更新已安裝項目」：install --outdated 列出落後的來源，確認後 install --update
export const updateMeta = { id: 'install:update', label: '更新已安裝項目', hint: '檢查 rulesync.jsonc 的 sources 是否落後遠端，確認後重新安裝並更新 rulesync.lock（rulesync install --update）' };

// commit SHA 顯示前 7 碼；npm 版本號原樣
const short = (ref) => (/^[0-9a-f]{40}$/.test(ref ?? '') ? ref.slice(0, 7) : ref);
const curatedPath = (f) => `${displayPath(SOURCE_ROOT)}/${FEATURES[f].sourceDir}/.curated/`;

function localNames() {
  return {
    skills: listSkills().map((i) => i.name),
    subagents: listSubagents().map((i) => i.name),
    commands: listCommands().map((i) => i.name),
  };
}

function diffCurated(before, after) {
  const added = [];
  const kept = [];
  const removed = [];
  for (const f of INSTALLABLE_FEATURES) {
    const b = new Set(before[f]);
    const a = new Set(after[f]);
    for (const n of after[f]) (b.has(n) ? kept : added).push({ feature: f, name: n });
    for (const n of before[f]) if (!a.has(n)) removed.push({ feature: f, name: n });
  }
  return { added, kept, removed };
}

// 安裝完的共同收尾：列出 .curated/ 的變化、標記 subagent／command 需要檢視、問要不要產生
function* afterInstall({ before, source, features, preset, yes }) {
  const after = listCurated();
  const { added, kept, removed } = diffCurated(before, after);
  yield blank();
  yield title('安裝結果');
  for (const i of added) yield log(`新增 ${FEATURES[i.feature].label} ${i.name}（${curatedPath(i.feature)}）`, 'success');
  for (const i of removed) yield log(`移除 ${FEATURES[i.feature].label} ${i.name}（來源已不再提供或不再選取）`, 'muted');
  if (added.length + removed.length === 0) yield log(`.curated/ 沒有新增或移除的項目（已安裝 ${kept.length} 個，內容可能已更新）`, 'muted');
  yield log(`版本鎖定在 ${displayPath(LOCK_FILE)}，請連同 ${displayPath(CONFIG_FILE)} 一起提交；.curated/ 不進版控，其他人 clone 後執行 rulesync install 即可`, 'muted');

  // subagent／command 一產生就會生效：跟 fetch 一樣先標記需要檢視
  const review = markReview({
    source,
    items: [...added, ...kept].filter((i) => REVIEW_FEATURES.includes(i.feature) && (!features || features.includes(i.feature))),
  });
  if (review) {
    yield log(`已標記 ${review.items.length} 個項目需要檢視（${displayPath(SOURCE_ROOT)}/.needs-review.json）。下次「產生」會先 dry run 並要求確認`, 'warning');
  }
  yield blank();

  const wantGenerate = preset.generate ?? (yes ? false : yield confirm('要現在產生嗎？（會問要轉成哪些工具）'));
  if (!wantGenerate) {
    yield log('接下來：檢視 .curated/ 的內容，然後執行「預覽產生」或「產生」', 'muted');
    return true;
  }
  yield title('產生');
  return yield* generateFlow({ preset: { features: features ?? preset.features, targets: preset.targets }, yes, reviewYes: yes });
}

// 從 fetch 流程進來：來源與項目都已選好，寫進 rulesync.jsonc 的 sources 再 rulesync install。
// selections：{ skills, subagents, commands }，空陣列＝全部。remoteList：遠端清單（有的話用來算本機同名）
export function* installStep({ parsed, ref, subPath, fromList, features, selections, remoteList, auth, preset = {}, yes = false }) {
  const config = yield* ensureConfig({ yes });
  if (!config) return false;
  const entry = buildSourceEntry({ source: parsed.fullName, ref, subPath, fromList, features, selections });

  // 本機 .rulesync/ 已有同名項目時，rulesync install 以本機為準，遠端的不會取回
  const wanted = {};
  for (const f of features) wanted[f] = entry[f].includes('*') ? remoteList?.[f] ?? [] : entry[f];
  const shadowed = shadowedByLocal(wanted, localNames());

  yield blank();
  yield title('摘要');
  yield log(`來源：${describeSource(entry)}`, 'info');
  for (const f of features) {
    const p = entry[{ skills: 'path', subagents: 'subagentsPath', commands: 'commandsPath' }[f]] ?? FEATURES[f].sourceDir;
    yield log(`  ${FEATURES[f].label}：讀遠端 ${p}/，裝到 ${curatedPath(f)}`, 'muted');
  }
  yield log(`寫入：${displayPath(CONFIG_FILE)} 的 sources（同一個倉庫、版本、路徑已存在就合併項目），版本記在 ${displayPath(LOCK_FILE)}`, 'info');
  if (shadowed.length) {
    yield log(`本機 ${displayPath(SOURCE_ROOT)}/ 已有同名項目，rulesync 會以本機為準、不安裝遠端的：${shadowed.map((s) => `${FEATURES[s.feature].label} ${s.name}`).join('、')}`, 'warning');
    yield log('要改用遠端版本，先把本機那份移走或改名', 'muted');
  }
  yield log(auth ? `驗證：${METHOD_LABELS[auth.method]}（用環境變數 GITHUB_TOKEN 交給 rulesync，不會出現在指令裡，也不會寫進設定檔）` : '驗證：無（僅限公開倉庫）', 'muted');
  if (features.some((f) => REVIEW_FEATURES.includes(f))) {
    yield log('Subagent 與 command 一產生就會在您的機器上生效，安裝後會要求先檢視再「產生」', 'warning');
  }
  if (readSources().length) yield log('rulesync install 會一併檢查 rulesync.jsonc 裡其他已宣告的來源（已鎖定的照 lock 安裝）', 'muted');
  yield blank();

  if (!yes) {
    const ok = yield confirm('確定要寫入 rulesync.jsonc 並安裝嗎？');
    if (!ok) return false;
  }

  let written;
  try {
    written = upsertSource(entry);
  } catch (e) {
    yield log(`無法更新 ${displayPath(CONFIG_FILE)}：${e.message}`, 'error');
    return false;
  }
  const verb = { added: '已新增', merged: '已合併進既有的', unchanged: '已存在相同的' }[written.action];
  yield log(`${verb} source：${describeSource(written.entry)}`, written.action === 'unchanged' ? 'muted' : 'success');

  const before = listCurated();
  const { code } = yield run(rulesync(['install'], { env: auth ? { GITHUB_TOKEN: auth.token } : {} }));
  if (code !== 0) {
    yield log(`rulesync install 結束代碼 ${code}`, 'error');
    if (written.action !== 'unchanged') {
      fs.writeFileSync(CONFIG_FILE, written.before);
      yield log(`已把 ${displayPath(CONFIG_FILE)} 還原成安裝前的內容`, 'muted');
    }
    if (!auth) yield log('若這是私有倉庫，請先「登入遠端」', 'muted');
    return false;
  }
  return yield* afterInstall({ before, source: `${parsed.fullName}${ref ? `@${ref}` : ''}`, features, preset, yes });
}

// 更新已安裝項目。preset：{ token, generate, targets }；check：只檢查不更新（headless 的 --outdated）
export function* updateFlow({ preset = {}, yes = false, check = false } = {}) {
  const config = yield* ensureConfig({ yes });
  if (!config) return false;
  const sources = readSources();
  if (!sources.length) {
    yield log(`${displayPath(CONFIG_FILE)} 沒有 sources，還沒有用「安裝到 .curated」裝過任何項目`, 'warning');
    yield log('請先用「從遠端取得」或「從 Git 取得」，最後選「安裝到 .curated（鎖定版本）」', 'muted');
    return false;
  }
  yield title('已宣告的來源');
  for (const s of sources) yield log(describeSource(s), 'info');
  yield blank();

  // token：私有倉庫要用。只取第一個候選，用環境變數交給 rulesync
  const tokens = yield call(() => resolveTokens({ explicit: preset.token ?? null }), '尋找 GitHub token');
  const auth = tokens.ok ? tokens.value[0] ?? null : null;
  const env = auth ? { GITHUB_TOKEN: auth.token } : {};
  if (!auth) yield log('沒有找到 GitHub token；公開倉庫可以繼續，但容易被 GitHub API 限流，私有倉庫請先「登入遠端」', 'warning');

  yield title('檢查是否落後（rulesync install --outdated，不會寫入）');
  const outdated = yield run(rulesync(['install', '--outdated'], { env }));
  const reports = outdated.lines.map(parseOutdatedLine).filter(Boolean);
  const behind = reports.filter((r) => r.status === 'outdated' || r.status === 'not-locked');
  const failed = reports.filter((r) => r.status === 'failed');
  // 0：都是最新；1：有落後或未鎖定；2：有來源讀不到
  if (outdated.code === 0) {
    yield log('所有來源都和 rulesync.lock 一致，不需要更新', 'success');
    const curated = listCurated();
    if (INSTALLABLE_FEATURES.every((f) => curated[f].length === 0)) {
      yield log('但 .curated/ 是空的（可能是剛 clone）。執行 rulesync install 就會照 lock 裝回來', 'muted');
    }
    return true;
  }
  if (outdated.code === 2 || failed.length) {
    yield log(`有 ${failed.length || '部分'} 個來源讀不到，無法判斷是否落後`, 'error');
    if (!auth) yield log('私有倉庫請先「登入遠端」；公開倉庫可能是 GitHub API 限流，稍後再試', 'muted');
    if (!behind.length) return false;
  }
  if (outdated.code !== 1 && !behind.length) {
    yield log(`rulesync install --outdated 結束代碼 ${outdated.code}`, 'error');
    return false;
  }
  yield blank();
  for (const r of behind) {
    yield log(r.status === 'not-locked' ? `${r.source}：尚未鎖定 → ${short(r.to)}` : `${r.source}：${short(r.from)} → ${short(r.to)}`, 'warning');
  }
  // 只檢查：有落後就回 false（純文字模式結束代碼 1），方便 CI 判斷
  if (check) return false;

  if (!yes) {
    const ok = yield confirm('要重新解析所有來源並更新 rulesync.lock 嗎？（rulesync install --update）');
    if (!ok) return false;
  }
  const before = listCurated();
  const { code } = yield run(rulesync(['install', '--update'], { env }));
  if (code !== 0) {
    yield log(`rulesync install --update 結束代碼 ${code}`, 'error');
    return false;
  }
  return yield* afterInstall({ before, source: behind.map((r) => r.source).join(', ') || 'rulesync.jsonc sources', features: null, preset, yes });
}

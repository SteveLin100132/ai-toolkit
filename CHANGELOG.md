# 更新紀錄

本檔記錄 ai-toolkit-cli 每個版本的變更，格式參考 [Keep a Changelog](https://keepachangelog.com/zh-TW/1.1.0/)，版本號遵循 [語意化版本](https://semver.org/lang/zh-TW/)。

## [0.5.0] - 2026-12-08

### 新增

- 「從遠端取得」與「從 Git 取得」最後可以選「安裝到 .curated（鎖定版本）」（`rulesync install`）：來源寫進 `rulesync.jsonc` 的 `sources`（保留既有註解，同一個倉庫＋ref＋路徑會合併項目），解析到的 commit 記在 `rulesync.lock`，內容放在 `.rulesync/<feature>/.curated/`。原本的「複製到 .rulesync（自己維護）」（`rulesync fetch`）照舊保留。
- 安裝時若本機 `.rulesync/` 已有同名項目，會提醒 rulesync 以本機為準；安裝失敗會還原 `rulesync.jsonc`。
- 新增「更新已安裝項目」：先用 `rulesync install --outdated` 列出落後的來源，確認後執行 `rulesync install --update`。
- 純文字模式新增 `fetch --mode install`（可搭配 `--subagents`、`--commands`）與 `update [--check]`。
- README 說明「複製」與「安裝」的差別與適用時機。

### 變更

- rulesync 從 17.0.0 升級到 43.20.1。新版 `install` 支援 skill、rule、command、subagent 四種內容。
- Node 版本需求從 `>=22` 提高到 `>=22.22.0`（rulesync 43.20.1 的要求，加上 `engine-strict`，較舊的 Node 22 會無法安裝）。
- `.gitignore` 重新產生：補上 commands、subagents 的 `.curated/`、`.claude/agent-memory-local/`，以及 CLAUDE.md／AGENTS.md、`.claude/rules/`、`.claude/commands/`、`.mcp.json`、`.codex/hooks.json`、CLAUDE.local.md 等目前 features 對應的規則。
- 新增依賴 `jsonc-parser` 3.3.1，用來改寫 `rulesync.jsonc` 時保留註解。

### 修正

- 升級 rulesync 後 banner 誤顯示「rulesync 未安裝」（rulesync 43 的 `exports` 沒有開放 `./package.json`）。

## [0.4.6] - 2026-11-26

### 新增

- 匯入：skill、subagent、command 可以逐項挑選，沒勾的不放進暫存區。

## [0.4.5] - 2026-11-25

### 新增

- 產生：skill、subagent 可以逐項挑選，沒勾的輸出不動。

## [0.4.4] - 2026-09-24

### 新增

- 「移除輸出」（反安裝，不重新產生）。

### 變更

- 「清理輸出」的說明改為會重新產生。

## [0.4.3] - 2026-09-24

### 新增

- 從遠端取得、登入：GitHub App 沒安裝或沒勾倉庫時，開瀏覽器到 GitHub，完成後重新讀取清單。

## [0.4.2] - 2026-09-24

### 變更

- 從遠端取得：從清單選的倉庫自動帶 `--path .rulesync`，手動輸入的照 rulesync 原生語意。

## [0.4.1] - 2026-09-24

### 變更

- 改用 GitHub App 的 client_id，並填入 APP_SLUG。

## [0.4.0] - 2026-09-24

### 新增

- 從遠端取得：subagent、command 可以逐項挑選，取得後可以直接產生。

## [0.3.1] - 2026-09-24

### 變更

- token 優先用瀏覽器登入（GitHub App），環境變數與 gh 作為備援。

## [0.3.0] - 2026-09-24

### 變更

- 主選單依類型分群：原始檔、產生輸出、遠端倉庫、其他。

## [0.2.0] - 2026-09-24

### 新增

- 沒有 `rulesync.jsonc` 時自動用範本建立。

## [0.1.0] - 2026-09-24

### 新增

- 初始版本。

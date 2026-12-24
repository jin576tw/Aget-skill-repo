# usage-dashboard

Claude Code Mod：在提示框上方顯示用量。需 Claude Code 2.1.287 以上（CLI 與 Desktop Code 分頁）。

## 載入

- Aget setup：`setup-work.mjs --scope user ... --mods`（寫入 `CLAUDE_CODE_PLUGIN_DIRS`）
- Aget marketplace：`/plugin install usage-dashboard@aget`
- 單次 CLI：`claude --plugin-dir <本資料夾>`
- Desktop／SDK 常駐：在 `~/.claude/settings.json` 的 `env` 設 `CLAUDE_CODE_PLUGIN_DIRS=<本資料夾>`
- 確認已啟用：提示框上方出現 `Context` 列；`/usage-dashboard` 會切換顯示或隱藏。載入錯誤會出現在 transcript 的灰字或 `claude --debug` 的紀錄。

## 欄位與限制

| 欄位 | 來源 | 限制 |
| --- | --- | --- |
| Context | 宿主的 context 讀數 | 首筆回應前顯示等待用量 |
| 5 小時／7 天額度及其他原生額度 | 宿主提供的百分比與重置時間 | 顯示原生讀數，無法取得則標未知 |
| 本月預算／本月步調 | 共用帳本的帳號設定及 API 等值 | 明確設定才啟用；金額以「約」標示本機估算，官方扣款以 `/usage` 的 Usage credits 為準（mod API 讀不到）；日均與每日可用額依台北時間月份計算 |
| 本機本月／其他帳號 | Claude 本機帳本彙總 | 無預算時顯示本機金額；有預算時只列不屬於目前帳號的差額 |
| 資料範圍 | 帳本覆蓋狀態 | 只含本機紀錄；僅列出實際發生的未計價、歸屬缺口與同步延遲 |
| 實際月費用 | 共用帳本的實際帳單欄位 | 沒有可信帳單資料時不顯示 |

用量計費或 Enterprise 帳號在宿主未提供原生額度時，不顯示方案額度列。帳本另計 advisor 呼叫（紀錄在 `usage.iterations`）；自動模式分類器、網頁版與其他裝置的用量不在本機紀錄內。
| Session 費用 | 宿主的 `cost.usd` | API 牌價估算 |

使用共用帳本需安裝 Aget user scope，並具備 Node.js 22.13 以上的 SQLite runtime。Aget CLI 使用者可在首次 `sync` 後，於 `set-budget` 為明確帳號別名設定每月預算。操作詳見 [Runtime](../../docs/runtime.md#usage-collection-and-display)。Mod 選用 `accountId` 設定可選定已確認的本機中性帳號別名；與已登記的工作階段帳號衝突時標未知。未設定時，以目前工作階段的歸屬證據選定帳號。

更新時機為 `session.start`、`session.measure`、主對話的 `turn.complete` 及每 60 秒一次的計時器。只在啟動、主對話結束及計時器更新帳本彙總；實際同步由 Aget 共用 hook 或手動 CLI 執行。沒有帳本安裝、同步延遲或來源不可用會在月度欄位提示。原生額度的重置時鐘採宿主時區。帳號類別只讀取宿主提供的白名單資訊，不讀本機登入設定，也不呼叫網路或模型。

## 開發

```sh
claude plugin validate .
claude plugin test .
```

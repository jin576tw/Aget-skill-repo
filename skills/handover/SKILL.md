---
name: handover
description: 保存或讀取跨 Agent 的任務接續，處理明確暫停、里程碑及完成後的知識蒸餾與結案；一般問答不建立 handover。
---

# handover

## 完成目標

讓另一個 Codex 或 Claude Code 從 Markdown 得知目標、已驗證成果、限制與下一步。這不是 /compact 的宿主內部摘要；compact 不保證提供跨工具接續檔。

## checkpoint

依目前 workspace prefix 找出匹配的 handover，目標一致才接續；多份可能匹配時釐清 task，不改配其他工作。保存所有目標與 state、每項已完成的 evidence、inflight（未知用 null）、簡潔 summary（決策、改動、未完成／阻塞、恢復條件）。明確暫停用 paused；全部通過且在途為空才用 completed。呼叫 `node scripts/memory.mjs checkpoint`，只寫選定交接；expectedHash 為最新檔案 SHA256，新檔用 MISSING。

舊格式可讀。轉入 Aget 格式時先對照所有目標、決策及證據，使用 `node scripts/migrate-handover.mjs` 明確列出預期 hash 與完整 checkpoint，不自動掃描或刪除其他交接。

接續進行中的 board 任務時，checkpoint 引用 board 路徑及 `{PLAN-ID}:{TASK}`，記下尚未回寫的發現與下一步。進度、claim 和預算以 board 為準；接手先讀回 board 狀態並核對任務及 claim。

已有帳本證據時，checkpoint 依 [usage attribution](../../docs/runtime.md#usage-attribution) 保存 `usageSummary` 月份及帳號彙總快照。暫停或交回時結束自己的已登記區間（board 依 COORD 協調），接續時新開區間並保留摘要。finalize 讀回寫入 project status 後才移除交接；保留 board 區間及帳本供後續補匯。

## finalize

完成 checkpoint 後由正常工作執行 `node scripts/memory.mjs finalize`。判斷新知識／既有知識／沒有新增價值，準備適當 knowledge、來源與 project status；三種結果都留可核對紀錄。來源不可只指向即將刪除的交接。vault 需明確採用 [結案契約](../../rules/memory-contract.md)。

只有所有目標已驗收、相關在途工作確定為空、蒸餾與 status 已寫入並讀回成功，才刪除該交接。無新知識寫明理由，不虛構知識。不能因檔案過舊、session 結束或測試 exit 0 就結案。錯誤保留 handover；已保存的相同內容可重試，不重複蒸餾。

## hooks

里程碑立即 checkpoint 最可靠。需要退出備援時使用 `node scripts/stage-checkpoint.mjs` 保存已整理的 request，宿主的暫停、等待、compact、Stop／SessionEnd 只 flush 它。沒有 pending request 就不寫 handover；主輪 Stop 另在 `journal/log.md` 追加一行帶 `<!-- aget-hook -->` 的機械紀錄並顯示結果，這不是交接或結案。hook 不掃 transcript、不產生語意摘要、不 finalize。clear 無法保證有足夠時間產生新摘要，所以不要只靠退出事件。

精確 JSON 欄位、鎖恢復與重試見 [runtime](../../docs/runtime.md)。不自動 commit／push，也不記錄完整 transcript、機密或業務內容到個人 vault。

Plan-board 保存共享計畫契約、派工與驗收歷程。結案時保留 board，季度維護依 start-plan。finalize 的刪除只適用已核對的交接檔。

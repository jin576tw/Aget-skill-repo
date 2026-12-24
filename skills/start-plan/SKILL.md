---
name: start-plan
description: 為跨 session、共享依賴或多項交付建立可接續計畫，或接續已有 plan-board；集中的小任務不需建立。
---

# start-plan

將需求形成可執行的目標、範圍、依賴與驗收契約，保存目前證據及未完成工作；詳細度以協調需求為準。簡單計畫直接回覆，持久共享的計畫才建 board。

目前 Claude session id：`${CLAUDE_SESSION_ID}`（未展開或在其他宿主時不可登記此字串，取得方式見 [session 登記](references/session-registration.md)）。

## 角色

- 主會話建立或接手整張 board：依 [plan-coord](../plan-coord/SKILL.md) 擔任 COORD。接手時先讀最新 board，核對目標、任務狀態、claim 與依賴。
- 只被指派 `PLAN-ID:TASK`：先讀該任務契約與認領／放行紀錄，依契約執行並回報證據。

## 計畫內容

- 每項目標有交付與驗收依據；保留已確認約束。計畫方向已獲授權時不增加例行確認。
- 交給執行者時按 [Execution Brief](../start-work/references/execution-brief.md) 提供資訊，可引用既有 spec。依賴指向既有任務且無循環。
- 共享 board 使用 [Markdown 範本](references/plan-board-template.md)，每個任務的 contract 填 `Model`（模型或 tier 加一句理由）與 `Effort`；選法見 [模型派工](../start-work/references/model-dispatch.md)。
- 單項驗收無法產生跨任務整合證據時，才增加整合目標。
- 帳號已設月預算時，為每個任務估算成本，合計不超過剩餘金額；放不下的項目在計畫確認前列出選項：縮小範圍、延到下月、改用其他帳號或授權超額。無法估算標未知，不當成零。

## 認領

- task-id 穩定，每次認領有唯一 claim-id。session 顯示名稱會變，不能用來判定 owner、claim 或是否為同一 session。
- 起手指令與另一個 active session 相同時，暫停共享寫入，交由 COORD 去重。
- locked contract 與別人的 claim 不可靜默變更。出現跨任務衝突、契約與現況不符或多個合理方案時，依 [衝突裁定](../plan-coord/references/conflict-resolution.md)。

## 工具

以 JSON stdin 呼叫 `node skills/start-plan/scripts/plan-board.mjs`，欄位與範例見 [runtime](../../docs/runtime.md#plan-board)：

| action | 用途 |
|---|---|
| `status`／`validate`／`resolve` | 讀取任務、sessions、hash 及分波候選 `wave_candidates` |
| `claim` | 一次完成認領、保存預算及選用的 session 登記；不需先取 hash，缺少欄位時一次列出 |
| `update`／`complete` | 更新任務狀態與證據；驗收後完成計畫 |
| `register-session` | 登記待命或派工中的 session |
| `hash` | 計算單一任務契約的 hash |

- 以目標專案為工作目錄，讓 `workspace` 由工具取得；`root` 傳 `<vault>/plan-boards`，`file` 須為完整路徑。
- `summary` 與 `budgetReason` 只寫可分享的內容。宿主的資料防護拒絕呼叫時，記錄時間、工具與目的，核對欄位後再決定是否重送。
- completed 不可重新開工；blocked 的 claim 仍保留所有權。寫入後以 `validate` 讀回；`claim` 已自動讀回。

## 驗收與保存

- 任務放行與驗收依 [測試預算與驗收](../verify/references/test-budget.md)，不因執行形式改變。全部任務 completed 後計畫仍為 active，驗收者依 [Plan acceptance](../../docs/runtime.md#plan-acceptance) 明確完成。superseded 不算已驗收，不藉終態略過未交付目標。
- 一般 handover 不可覆寫 board。全部完成後，把目標及證據遷入 handover 的完成 checkpoint，再依 finalize 保存。
- board 保留為計畫來源，每三個月檢視一次；整板完成滿 90 天才列入封存候選，有在途依賴或日期無法核對時繼續保留。永久刪除另行確認。

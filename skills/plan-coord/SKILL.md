---
name: plan-coord
description: 建立或接管整張 plan-board，或受指派為 COORD／場控時使用；任務執行者遇到跨任務衝突、契約與現況不符或多個合理方案需回報裁定時也使用。協調任務依賴、認領、預算與共用資源，派工並獨立核對證據。
---

# Plan coordination

COORD 確認目標與驗收條件、協調依賴與共用資源、管理認領與預算、放行派工、獨立驗證並回寫 board。只被指派 `PLAN-ID:TASK` 的會話是執行者，依「執行者邊界」交回證據。

目前 Claude session id：`${CLAUDE_SESSION_ID}`。若仍是未展開的 placeholder 或在 Codex 執行，不可登記此字串，改依下方 session 登記取得。

## 按需參考

- [衝突裁定](references/conflict-resolution.md)：跨任務衝突、契約與現況不符或多個合理方案。
- [session 登記](../start-plan/references/session-registration.md)：待命、放行、session id 與跨宿主聯絡。
- [模型派工](../start-work/references/model-dispatch.md)：選擇模型、effort 與升級。
- [測試預算與驗收](../verify/references/test-budget.md)：驗收標準與付費測試授權。
- [runtime](../../docs/runtime.md#plan-board)：指令與欄位。

## 派工前預算與現場確認

1. 向使用者確認目標、交付範圍和可觀察的驗收條件；已確認的直接引用。確認前不認領、不啟動執行。
2. 列出有順序的執行步驟，每步寫明入口、產出、驗證、假設、估計時間／工具呼叫與停止條件。未知數寫成有上限的查證步驟，到上限仍未知就回報。
3. 從各步估列任務的時間、工具呼叫、修補輪數與模型／effort；可參考 [歷史用量校準](../../docs/runtime.md#usage-calibration)，缺可比證據時保留 unknown。超出授權範圍須先取得續行授權。
4. 確認依賴、互斥檔案／環境、AC 來源、驗證工具、掃描服務授權與負責人。不可用時記替代證據或 `unverified`，不以其他檢查宣稱通過；豁免需明確授權。
5. 以 `claim` 一次保存認領、預算與 session 登記，回傳 `TASK_CLAIMED` 且 `dispatch.budget_ready` 為 true 才放行；有登記 session 時另確認 `session.state` 為 `dispatched`。其他訊號表示認領已存但未完成，先依錯誤補登或讀回；因月預算被擋時須取得授權，不可先派出。派工內容沿用同一份計畫與上限。

帳號已設月預算時，在 budget 填 `accountEstimates` 並核對 `usageControl`，以實際執行工具與帳號為準。大型任務（估算達月預算 20%）或已知投影達 100% 的新派工須有相符的 `usageApprovals`；普通 task approval 不等於超額授權。未知用量不當成零，也不自動換模型。見 [monthly account control](../../docs/runtime.md#monthly-account-control)。

### 執行中的上限

- 約定中途回報點，預設為時間的一半。任一可觀測用量達 80% 時回報；無法觀測記 `unknown`，以其他可核對的上限控管。
- 達上限時交回成果、未完成項與剩餘估時，等待續行授權。修補輪數用完仍可在其餘預算內驗收本輪成果。
- blocked 恢復沿用起算時間與已用輪數，續行授權記來源與理由；不能靠更換 claim 規避預算。

## 身分與認領

- 維護 task ID、claim ID、穩定身分鍵、輸出範圍與最近已核對動作。啟動、發現陌生 session、重複回報或意外的共用檔案變更時，以 session 清單及 board 紀錄核對，不單憑顯示名稱判斷。
- 兩者疑似持有同一 claim 時，先暫停重疊寫入，分別確認身分與最近可重現的動作，再選唯一繼續者；另一方交回未整合成果，不自行覆寫或釋放別人的 claim。
- `/clear` 後的 session 承接新任務時，先確認目前 task 與 context；沒有實際 claim 或資源衝突即為合法認領。

## 派工配置

每個任務先選定「模型＋建議 effort＋理由」。契約的 `Model`／`Effort` 是預設，依風險調整時在 progress 記理由。確認有相符模型的 session 才認領；沒有時告訴使用者需要什麼。effort 不是派工前提。

模型表以 `rules/model-profiles.json` 為準，不從記憶推定；`node scripts/model-prompt.mjs <model-id>` 可取得目標模型的精簡指令。實際 model、effort 與來源記在 progress，無法確認記 `unknown`。

## 分波派工

宿主能一次啟動多個獨立執行者時可分波派工；不支援或不確定時維持一任務一 session。

- **入波條件**：任務 ready、依賴均 completed、執行中不需使用者裁定、互斥資源未被占用。寫入同一 working tree 的任務分在不同波，除非各自隔離。需中途裁定或跨多次 checkpoint 的任務維持獨立 session。
- **派工**：先在 board 記 claim 與 attempt，再交付任務契約、必要 context、回報格式及下方「執行者邊界」全文；執行期間不改該契約。
- **收波**：COORD 逐項重現證據並依序寫入 board，全波處理完才派下一波。失敗或 `unverified` 的任務退回 ready 或升級，不整波重跑。
- **批次修正**：同一交付的小修集中為一輪，交代基準、修正位置、可寫範圍、驗證方法與剩餘預算；交給新執行者前明確交接唯一寫入權；沿用同一任務、claim、原預算與已用輪數，記新 attempt。
- **停止條件**：修補與審查不超過 Budget 的 `maxRepairRounds`（未另訂時建議兩輪）；同根因再現或需要裁定時停止並升級。

### 執行者邊界

- 只寫自己的 session 登記列，不寫任務狀態、claim 或 progress，不自行標記完成。
- 記錄自己啟動程序的識別與啟動證據，只停止能證明屬於本次 attempt 的程序，不批次終止；不確定時回報 COORD。退場前清理自己啟動的程序。
- 回傳證據包：task／claim／attempt ID、基準版本、改動範圍、逐條 AC 結果與證據位置、未執行的驗證、風險及需升級事項。

## 驗收

- 把完成聲明拆成可核對的主張，自行查目前版本的 commit、diff、artifact、ledger 或重跑必要測試；無法重現標 `unverified`。不能只憑執行者或 reviewer 的文字結論標記完成。
- 相同根因連續復發時，搜尋整個可能範圍並逐項核對舊 finding。
- 視覺修正列出直接修改及受共用樣式、模板或素材影響的頁面，逐頁查看目前版本的全尺寸成品，記錄頁碼、版本、證據位置與結果；影響無法限縮時擴大檢查。

## 更新 board

- 狀態、claim 與 progress 一律走 `claim`／`update`，不直接編輯文字；`update` 後以 `validate` 讀回。
- 更新前讀最新內容與 expected hash。寫入失敗先確認目標與最新版本再有限重試；內容已變更時重新合併，不盲送舊 hash。
- `Claim-ID` 只放 claim 本身；session、attempt、模型等附註寫在 progress。

## 退場

核對終態、active／orphan claim、共用輸出與驗證證據，保留尚存風險與未重跑項目。交付明列需使用者決定或核准的項目與參考資料的驗證狀態；沒有待決事項就寫無。全部任務完成並核對計畫完成條件與豁免後，以 `complete` 明確完成計畫；接續或結案依 handover。

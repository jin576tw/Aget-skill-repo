---
name: start-work
description: 凡是要改動專案檔案的開發需求（新增或修改功能、修 bug／issue、調整介面文案或設定、接續既有實作），都在搜尋或編輯檔案前先載入，連單行修改也一樣，以判斷規劃、技術能力及驗收；不用於純問答、純文件研究或只查根因不修改。
---

# start-work

交付使用者要求的行為與可核對驗證，保留既有變更及已接受的決策。

## 開始

- 清楚集中的需求直接處理；跨 session、共享依賴或多項交付需要協調時用 start-plan。已有計畫則接續，不重做已完成的目標。
- 只補足會改變交付的資訊。需求未定義的規則（如比對方式、欄位、錯誤格式）不自行擴充，採不增加行為的解讀並回報待確認。沿用已有授權；不可逆操作或外部發布依適用授權處理。
- 適用已核准 SA 時，核對順序、欄位、訊息與驗收條件，避免照錯誤 spec 做也判通過。

## 派工

- 小型集中工作由主會話直接完成。需要委派時依 [模型派工](references/model-dispatch.md) 選擇 Agent 與模型，以 [Execution Brief](references/execution-brief.md) 交代目標、範圍、驗收與 Done；可引用既有 spec／board。
- 探索回報入口、呼叫鏈、可定位證據與未知，並標示未執行的檢查。
- 執行者完成實作、適用驗證及本次變更造成的失敗修復；主會話核對結果、整合與必要 review。子任務完成不代表全案完成，自審不冒充獨立審查。
- 帳號已設月預算時，任何新派工或額外模型呼叫前先核對剩餘預算（`dispatch-check` 或 board `usageControl`）；大型任務或已知投影達 100% 需使用者授權，見 [monthly account control](../../docs/runtime.md#monthly-account-control)。
- 使用共用帳本時，board 任務依 start-plan 登記；一般工作以 `start-unplanned`／`end-unplanned` 登記（Claude 帳號已 `bind-account` 者自動歸帳），帳號或 session 切換時先結束舊區間，見 [usage attribution](../../docs/runtime.md#usage-attribution)。

## 驗證

- 依變更風險驗證實際行為與相關回歸；固定的檢查命令用 verify 的腳本一次跑完。要求 test-first 時用 tdd；不為純文件或低風險可逆調整製造無意義測試。
- 測試依技術棧使用 unit-testing 或 playwright-patterns，沿用專案的 runner。斷言須能辨識實際行為失敗。需超出範圍修改產品碼時，回報影響與所需決策。
- GUI／CSS 的可見行為須在實際頁面觀察；mock 不能冒充真實後端整合。無法驗證時記錄具體缺口，仍完成不受影響的工作。

里程碑、暫停及接續用 handover；全案完成後依其 finalize 結案。

## 按需參考

- [任務判斷](references/task-routing.md)、[交付與票務](references/delivery.md)。
- [測試預算與驗收](../verify/references/test-budget.md)：付費測試、plan-board 任務或需要正式驗收時。

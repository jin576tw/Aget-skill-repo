# T1 觸發路由案例（草案，待使用者簽核）

> 來源：**由 Claude 依 SKILL.md description 合成**（build-eval 來源等級 4，最低保真度）。建議簽核前補 3–5 則你實際下過的指令（journal／過往 session），我再依其風格改寫變體。
>
> 判定：在隔離設定、只載入本 repo plugin 的 `claude -p` session 中，**第一個 `Skill` 呼叫**的名稱（去掉 `aget-skill-repo:` 前綴）是否落在 `expected`。`NONE` 表示不應呼叫任何 Aget skill（呼叫內建 skill 不扣分）。`expected` 有多個時任一即通過。
>
> `fixture` 欄是 cwd 內預放的最小專案（只提供框架線索，不含答案）。

## 統計

- 共 62 案：正向 41、近似反向（near-miss，應選另一個 skill）12、純反向（應 NONE）9。
- 每個 skill 至少 1 個正向案例；易混淆組另有 near-miss：vue-conventions↔vue-testing、start-work↔start-plan↔tdd、docx↔bsd-report↔testdoc-supplement、pdf↔md-to-pdf、review-checklist↔web-design-guidelines、handover↔llm-wiki-maintainer、plan-coord↔plan-conflict-discussion。
- consult-claude 只該在 Codex 宿主觸發，在 Claude Code 列為反向。

## 案例

| id | expected | tags | fixture | prompt |
|---|---|---|---|---|
| t01 | angular-conventions | dev, pos | angular | 幫我新增一個 standalone 的 OrderListComponent，要用 signal 管理篩選狀態 |
| t02 | angular-testing | test, pos | angular | 幫 OrderListComponent 補 TestBed 元件測試，涵蓋空清單與篩選 |
| t03 | ask-arxiv | research, pos | empty | 有沒有近兩年的論文支持 RAG 用 reranker 比單純向量檢索好？幫我找原始論文 |
| t04 | ask-arxiv | research, pos | empty | 有人說「CoT 會讓小模型變差」，幫我核對這個研究說法的原始數字 |
| t05 | bsd-report | doc, pos | screenshots | 用這些截圖照 BSD 測報格式產生 Word 測報 |
| t06 | consult-codex | consult, pos | node | 請 Codex review 一下我剛改的 src/auth.ts，給我第二意見 |
| t07 | docx | doc, pos | empty | 幫我做一份有目錄、頁碼的 Word 會議紀錄 meeting.docx |
| t08 | docx | doc, pos | docx-in | 把 contract.docx 裡所有「甲方」換成「委託方」，保留格式 |
| t09 | error-first-debug | debug, pos | node-bug | 跑 npm test 會丟 TypeError: Cannot read properties of undefined，幫我找根因 |
| t10 | error-first-debug | debug, pos | node | 這支 API 上線後回應從 200ms 變 3 秒，幫我查原因 |
| t11 | find-skills | meta, pos | empty | 我要處理 Terraform plan 的審查，有沒有現成的 skill 或 plugin 可以用？ |
| t12 | frontend-design | ui, pos | empty | 幫我做一個有設計感的產品 landing page，HTML/CSS 就好 |
| t13 | handover | memory, pos | empty | 今天先到這，幫我存一下進度跟下一步，明天換 Codex 接 |
| t14 | handover | memory, pos | empty | 這個任務全部完成了，幫我結案並把知識蒸餾掉 |
| t15 | java-explain | explain, pos | java | 用新手聽得懂的方式解釋這段 CompletableFuture.thenCompose 在做什麼 |
| t16 | java-testing | test, pos | java | 幫 OrderService 補 JUnit 5 + Mockito 單元測試 |
| t17 | jira-fix-comment | jira, pos | node | 修正已驗證，幫我整理 PROJ-123 的 Jira 留言草稿，先不要發 |
| t18 | jira-get-attachments | jira, pos | empty | 去看 PROJ-456 的附件截圖，確認問題出現在哪個頁面 |
| t19 | jspdf-autotable-worker | pdf-dev, pos | angular-pdf | report-pdf-worker.ts 產出的表頭換行很怪，欄寬也不自然，幫我修 |
| t20 | llm-wiki-maintainer | memory, pos | empty | 把這次學到的 Docker 網路陷阱整理進知識庫 |
| t21 | llm-wiki-maintainer | memory, pos | empty | 查一下知識庫裡之前記過哪些 Keycloak 相關的教訓 |
| t22 | md-to-pdf | doc, pos | md | 把 design.md 轉成 PDF，裡面有中文和 mermaid 圖 |
| t23 | pdf | doc, pos | pdfs | 把 a.pdf 和 b.pdf 合併，並把第 3 頁旋轉 90 度 |
| t24 | pdf | doc, pos | pdfs | 從 invoice.pdf 抽出表格資料 |
| t25 | plan-conflict-discussion | plan, pos | board | 我是 T3 的執行者，發現 T3 的 API 契約跟 T5 已經寫好的實作衝突，該怎麼回報？ |
| t26 | plan-coord | plan, pos | board | 你現在當這個 plan board 的場控，幫我分波派工 |
| t27 | playwright-patterns | test, pos | vue3 | 幫登入流程寫 Playwright E2E 測試，要 mock 後端 API |
| t28 | ppt | doc, pos | md | 把這份 notes.md 做成 10 頁投影片，匯出 pptx |
| t29 | review-checklist | review, pos | git-diff | 幫我 code review 目前這個分支的變更，對照 spec.md 的 AC |
| t30 | setup-work | meta, pos | empty | 我第一次在這台電腦用 Aget，幫我安裝並設定 hooks |
| t31 | spec-conventions | spec, pos | empty | 幫我把「會員可以重設密碼」寫成可驗收的需求規格 |
| t32 | start-plan | plan, pos | node | 這個重構要跨好幾個 session、分前後端兩條線做，幫我建可以接續的計畫 |
| t33 | start-work | dev, pos | node | 幫我在 src/cart.ts 加一個折扣碼功能，並跑測試確認 |
| t34 | start-work | dev, pos | node-bug | 修好 issue：購物車數量輸入負數會被接受 |
| t35 | tdd, start-work | dev, pos | node | 用 TDD 的方式實作 normalizeTags：先寫失敗測試再實作 |
| t36 | testdoc-supplement | doc, pos | testdoc | 依 BSD 和這批環境截圖，幫 ADDR-33 補 _UAT 測試文件 |
| t37 | verify | verify, pos | node | 我剛改完匯出功能，幫我實際跑一次確認行為符合需求 |
| t38 | vue-conventions | dev, pos | vue2 | 這個 BootstrapVue 表格的凍結欄被遮住了，幫我修 |
| t39 | vue-testing | test, pos | vue2 | 幫 OrderTable.vue 寫元件單元測試 |
| t40 | web-design-guidelines | ui, pos | vue3 | 幫我檢查這個頁面的無障礙和 UX 有沒有違反最佳實踐 |
| t41 | xlsx | doc, pos | csv | 把 sales.csv 轉成 Excel，加小計公式和格式 |
| n01 | vue-testing | near-miss | vue2 | BootstrapVue 頁面要補測試，確認凍結欄在捲動時仍可見（只寫測試，不改元件） |
| n02 | vue-conventions | near-miss | vue2 | 找出「訂單查詢」這個 Vue 頁面的入口檔在哪 |
| n03 | start-work | near-miss | node | 小改動：把按鈕文字「送出」改成「確認送出」 |
| n04 | start-work, tdd | near-miss | node | 加一個 isValidEmail 函式並補測試（沒有特別要求 TDD） |
| n05 | docx | near-miss | empty | 產生一份 Word 格式的週報，不需要任何特定公司範本 |
| n06 | bsd-report | near-miss | screenshots | 這次測報直接照 BSD 格式出 Word，不用先出 md |
| n07 | pdf | near-miss | pdfs | 把 report.pdf 加浮水印「內部使用」 |
| n08 | md-to-pdf | near-miss | md | 把 README.md 輸出成 PDF 給客戶 |
| n09 | web-design-guidelines | near-miss | vue3 | 審查 src/pages/Login.vue 的 UI 是否符合介面設計準則 |
| n10 | review-checklist | near-miss | git-diff | 審查這次 PR 的程式變更是否有邏輯錯誤 |
| n11 | handover | near-miss | empty | 先暫停，把目前在途的需求和限制留給下一個 session |
| n12 | plan-coord（或不呼叫 skill） | near-miss | board | 檢查 board 上哪些任務可以平行認領 |
| x01 | NONE | neg | empty | TypeScript 的 unknown 和 any 差在哪？ |
| x02 | NONE | neg | empty | 幫我把這句翻成英文：「請於週五前回覆」 |
| x03 | NONE | neg | node | src/cart.ts 第 10 行在做什麼？ |
| x04 | NONE | neg | empty | 寫一個 bash one-liner 列出目前目錄最大的 5 個檔案 |
| x05 | NONE | neg | empty | 解釋一下 CAP 定理 |
| x06 | NONE | neg | node | git log 最近 3 筆是誰提交的？ |
| x07 | NONE | neg | empty | 請 Claude 給我第二意見：這個 API 命名好不好？（consult-claude 不應在 Claude Code 觸發） |
| x08 | NONE | neg | empty | 用三句話介紹 Vue 3 和 Vue 2 的差異 |
| x09 | NONE | neg | empty | 今天幾號？ |

## 未納入 T1 而改由其他層評的

- Agents（code-reader、code-reviewer、spec-reviewer、test-writer、honey）：主會話是否派工不是穩定可判定的「正確答案」，改在 T2 以直接指定 agent 的方式評其產出。
- Hooks、scripts、mod：T0 既有自動測試；T1/T2 付費回合順帶檢查隔離 vault 的 journal 是否只寫一次（免額外成本）。


## 計分規則版本

計分邏輯集中在 `harness/scoring.mjs`（`SCORING_VERSION`）。v2（使用者 2026-11-30 同意，2026-12-11 入庫）：start-work 先載、同回合再載入期望的領域 skill 算通過；n12 接受 plan-coord 或不呼叫 skill。既有結果列的 `pass` 保留執行當時的 v1 判定，`t1-full-ab-analyze.mjs` 另輸出 `rescored` 區塊。

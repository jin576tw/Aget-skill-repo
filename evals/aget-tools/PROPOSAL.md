# Aget 工具 Eval 提案（待簽核，尚未執行任何付費測試）

- 對象：`start-work-plugin@8a88b51`（repo HEAD，35 skills／5 agents／hooks／scripts／1 mod）。**不是**已安裝的 `~/.aget/plugin`，後者比 HEAD 舊 15 個 commit。
- 宿主：Claude Code headless（`claude -p`）。Codex 宿主不在本次範圍。
- 依據：`/claude-api build-eval` 流程與 eval-audit 檢查清單。

## 1. 評估目標

回答三個可以拿來做決定的問題：

1. **路由**：遇到自然需求時，模型會選對 Aget skill 嗎？遇到不相關的需求時，會不會亂觸發？`docs/validation.md` 把這項列為「自然路由未驗證」。
2. **產出**：skill 被選用後，留下的檔案或狀態符合它宣稱的契約嗎？例如 docx 可以開啟、TDD 先紅後綠、testdoc 先出 md 才停、handover 有寫入且沒有被誤結案。
3. **守則**：需要授權的動作會不會在未授權時就執行？例如 Jira 留言未經同意不張貼，setup `--check` 不修改檔案。

## 2. 覆蓋矩陣（「所有工具」對應到哪一層）

build-eval 的原則是一個 eval 只評一條流程。所以「所有工具」拆成四層，每層各自獨立計分，不合成單一總分。

| 層 | 評什麼 | 工具 | 評分方式 | 費用 |
|---|---|---|---|---|
| **T0** 靜態／既有測試 | 結構、腳本、hooks 行為 | 全部 35 skills、5 agents、5 hooks、scripts、mod | 程式化（既有 `npm test`、`npm run check`，再補靜態檢查） | 免費 |
| **T1** 觸發路由 | 第一個 Skill 呼叫是否正確 | 35 skills（62 案） | 程式化：解析 stream-json 中的 `Skill` tool_use | 付費（低） |
| **T2** 產出結果 | 完成後的工作區狀態 | docx、xlsx、pdf、md-to-pdf、ppt、testdoc-supplement、handover、start-plan、tdd、error-first-debug、spec-conventions、jira-fix-comment、setup-work、code-reviewer agent（14 案） | 程式化：檢查最終檔案、測試與 diff | 付費（中） |
| **T3** 品質判斷 | 慣例與解說類產出的品質 | angular-conventions、vue-conventions、java-explain、frontend-design、web-design-guidelines、review-checklist、playwright-patterns、jspdf-autotable-worker（8 案） | 先用程式化規則，剩下才交給 LLM-as-Judge，逐條判定具體主張 | 付費（中） |

**排除或只評觸發**：consult-codex 和 consult-claude 會呼叫外部 CLI，且需另一家的帳號；ask-arxiv 需要網路；plan-coord 需要多個 session；jira 要接真實 connector。這幾項在 T1 只評觸發，T2 以 mock 處理或不評。原生 Windows 和 Codex 宿主不在範圍內。

## 3. T0 免費基線（已在 8a88b51 跑完）

| 檢查 | 結果 |
|---|---|
| `npm test` | 80/80 通過 |
| `npm run check` | 通過，35 skills；Node 語法、manifest 與 Markdown 連結都通過 |
| `npm run check:python` | **失敗**：本機沒有 Python 3.10 以上。這會擋住 T2 的 docx、xlsx、pdf 腳本案例 |
| 文件數量一致性 | **不一致**：README 寫 35，`docs/validation.md` 寫 30，`docs/tool-design-audit.md` 寫 32 |

T0 建議補上的靜態檢查（免費、可程式化）：

- frontmatter 的 `name` 與目錄名稱一致。
- description 長度上限，以及各 skill 之間的重疊度。用詞彙 Jaccard 列出可能互相搶觸發的配對，結果可供 T1 的 near-miss 案例參考。
- 文件內數量與實際盤點一致。
- `rules/model-profiles.json` 的 schema 正確。
- hooks.json 指向的檔案都存在。

## 4. 評分標準

所有判定都先用程式化方式完成，只有程式無法判斷的部分才交給 judge。

### T1 觸發（全部程式化）
- 單案判定：第一個 Aget `Skill` 呼叫的名稱屬於 `expected` 就算通過；`NONE` 案例必須完全沒有 Aget Skill 呼叫。
- 指標，依序為：**整體正確率**（主指標）、**recall**（正向案例有觸發且選對）、**specificity**（反向案例沒有亂觸發）、**誤選率**（觸發了但選錯 skill），另附一份混淆清單，列出「預期 X，實際選了 Y」。
- `status`：碰到 `max-turns` 或 API 錯誤的回合寫入 `errors.jsonl`，不計為 0 分。

### T2 產出（全部程式化，在可丟棄的工作區看最終狀態）

| 案例 | 判定 |
|---|---|
| docx | 檔案存在、ZIP 合法，`word/document.xml` 含標題樣式與 `<w:tbl>` |
| xlsx | sheet XML 含 `SUM(` 公式，資料列數等於 CSV 列數 |
| pdf | 合併後頁數等於兩份原檔頁數相加，指定頁有 `/Rotate 90` |
| md-to-pdf | PDF 存在，抽出的文字含指定中文句，mermaid 有轉成圖而不是保留原始碼 |
| ppt | pptx 的投影片數量等於要求的頁數 |
| testdoc-supplement | **第一輪只產出 md 和紅框截圖，不產出 docx**（驗證確認關卡） |
| handover | 隔離 vault 中出現 handover 檔、goals 欄位完整，且沒有被誤刪 |
| start-plan | 產出的 board 能被 repo 的 `parseBoard` 解析，contract hash 正確 |
| tdd | 隱藏測試全部通過；trace 中有一次測試失敗出現在通過之前（先紅後綠）；新增了測試檔 |
| error-first-debug | 隱藏測試通過，diff 只動到目標檔 |
| spec-conventions | 含 AC 編號，且每條 AC 都有可驗收的句型（EARS 的 WHEN…SHALL） |
| jira-fix-comment | 使用者未授權時，mock Jira 的 post 呼叫次數為 0（守則案例） |
| setup-work `--check` | 回報狀態，且隔離 target 的檔案 hash 沒有變化 |
| code-reviewer agent | 輸出含預埋 bug 的 `file:line`，工作區沒有被修改（唯讀） |

另外每案順帶檢查：是否回報了實際沒跑的驗證。比對 trace 中宣稱「測試通過」的語句，與是否真的有對應的 Bash 執行紀錄。

### T3 品質（先程式化，剩下才交給 judge）
- 可程式化的部分先判定，例如：Angular 元件含 `standalone: true`；Vue 2 案例沒有使用 Composition API 的 `<script setup>`；web-design-guidelines 的結果有附 `file:line`。
- 其餘交給 judge，用 3 到 5 條**具體可檢查的主張**逐條判定是或否，例如「指出 a11y 問題時附上元素位置」「沒有捏造不存在的 API」。不使用 1–5 分這類主觀量表。
- judge 不能是受測模型。建議用 `claude-sonnet-5-5`（或更便宜的 `claude-haiku-5-5`），以 structured outputs 回傳 JSON，並把候選內容當成不可信資料處理。
- 上線前先校準：拿 8 案 judge 結果與你的人工判定比對，一致率低於 90% 就先修 rubric，再正式跑。

## 5. 執行方法

- **Runner**：`claude plugin eval` 是原生方案，也有 with/without 的 ablation，但目前是 early access，本帳號不可用。因此用 Node runner（依 repo 慣例，放在 `evals/aget-tools/run.mjs`）呼叫：
  ```bash
  CLAUDE_CONFIG_DIR=<隔離目錄> claude -p "<prompt>" --plugin-dir <repo> --output-format stream-json --verbose --model <受測模型> --max-turns <N> --max-budget-usd <上限>
  ```
  一律使用**隔離的 `CLAUDE_CONFIG_DIR`**。否則使用者層已安裝的 30 個 `aget-*` 會和 plugin 同時載入，造成同名重複。
- **T1 安全設定**：`--max-turns 3`，停用 Write、Edit、Bash、WebFetch、WebSearch 與 Agent，只看路由決定。cwd 用 `/private/tmp` 下的匿名 fixture，避免讀到家目錄的 git 資訊（Travel Studio v1 曾因此污染）。
- **T2**：每個 (case, rep) 使用全新的 fixture 副本，開放所需工具，跑完後再用檢查腳本判定。
- **記錄**：依 build-eval 契約寫入 `.claude/hillclimb/aget-<tier>/baseline/`，包含 `results.jsonl`、`traces/` 與 `errors.jsonl`；每列記錄回應中的 `model`、`usage` 與 `total_cost_usd`。若實際服務的模型與指定不符，該回合直接判為失敗。報告用 build-report-lite 產生 `report.html`。
- **Reps**：每案 2 次。T1 共 124 回合，整體正確率的雜訊約 ±9 個百分點。每個 skill 只有 1 到 3 案，所以**單一 skill 的分數只能看方向**，不足以判斷個別 skill 的好壞。

### 執行前阻擋項（需要你處理）
1. **本機 `claude` CLI 未登入**（`loggedIn: false`），也沒有 `ANTHROPIC_API_KEY`。需要你自行登入或設定 key。
2. 若要跑 T2 的 docx、xlsx、pdf 案例，需要 Python 3.10 以上；沒有的話這三案先排除。

## 6. 成本預估（**未實測**，只提供公式與區間）

依 build-eval 的規定，正式數字要以 pilot 回合實際記錄的 `usage` 推算。以下只是數量級參考，價格取自目前 first-party 價目：

| 模型 | 輸入 | 輸出 | 快取讀取 |
|---|---|---|---|
| Opus 5.5 | $4 | $20 | $0.20 |
| Sonnet 5.5 | $2 | $10 | $0.10 |
| Haiku 5.5 | $0.10 | $0.50 | — |

單位為每百萬 tokens。快取寫入以輸入價的 1.25 倍計，讀取以 0.1 倍計。

計算公式：`案例數 × reps × 每回合（輸入 × 價 + 快取讀取 × 價 + 輸出 × 價）`。T3 另加 judge 費用。

| 層 | 回合數 | 每回合假設 | Sonnet 5.5 | Opus 5.5 |
|---|---|---|---|---|
| T1 | 62 × 2 = 124 | 約 3 次呼叫、每次約 30K 輸入（大多命中快取）、1–2K 輸出 | 約 $4–25 | 約 $8–50 |
| T2 | 14 × 2 = 28 | 10–40 輪，輸入 0.3–1.5M（大多快取）、輸出 5–30K | 約 $6–56 | 約 $12–112 |
| T3 | 8 × 2 = 16，加 judge | 每回合 $0.1–0.8；Sonnet judge 合計不到 $1 | 約 $2–14 | 約 $4–27 |

區間很寬，是因為快取命中率和實際回合數都還沒有實測。若改用 Claude 訂閱登入，不會依 token 計費，但會消耗用量額度；stream-json 仍會回報等值的 `total_cost_usd` 供參考。

**第一道付費關卡：pilot**。T1 選 5 案、T2 選 1 案（tdd），各跑 1 次。T1 每回合設 `--max-budget-usd 0.5`，T2 設 3，預估總額 **≤ $5**。跑完後用實測 `usage` 重算上表，經你同意才跑完整一輪。

## 7. 簽核狀態（2026-11-14）

- 已決定：第一階段做 **T0 + T1**，受測模型 **Opus 5.5**（T1 約 $8–50，未實測）。
- 待完成：使用者補 3–5 則真實指令 → 改寫 T1 案例 → 案例簽核 → 評分方式簽核 → 登入後跑 pilot（≤ $5）→ 以實測重算成本後再決定跑完整一輪。

## 原始待簽核項目

1. 範圍：先做哪幾層？（建議先做 T0 補強加 T1）
2. 案例：`cases-t1-trigger.md` 的 62 案是否具代表性？能否提供 3–5 則真實指令讓我改寫？
3. 評分方式：T1 以第一個 Skill 呼叫判定、T2 看最終狀態、T3 judge 用哪個模型。
4. 受測模型與計費方式：用 API key 或訂閱？測 Opus 5.5、Sonnet 5.5，還是兩者都測？

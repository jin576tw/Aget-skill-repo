# T1 全量 A/B：HEAD ef5829b vs 定稿候選（62 案 × 2 臂 × 1 次）

Harness：`harness/t1-full-ab.mjs`（以 hc-round3.mjs 為底，CLI 參數相同：claude-opus-5-5、`--strict-mcp-config`、`--setting-sources project,local`、max-turns 10、`--max-budget-usd 0.5`、停用 Agent/Task；env 移除 `MEMORY_VAULT`、`JIRA_TOKEN_FILE`、`SLIDES_OUT`）。分析：`harness/t1-full-ab-analyze.mjs` 只讀 `results.jsonl` 產生 `summary.json`，每個（臂, 案）取最後一列非 error 結果。主會話已由 jsonl 重算一致。

與 hc-round3 的差異：
- 工具 profile 依案例決定、兩臂相同：t23、t24、n07（pdfs fixture）用 pdf profile（含 `--add-dir` 字型目錄），其餘一般 profile。
- n03 兩臂都用 `node-submit` fixture。
- 計分完全依 cases.mjs expected（首個 skill），不用 ACCEPT 覆寫。
- 兩臂交錯：同一案兩臂連續跑，順序以 seed 隨機，記於 `order`。
- 同一行程並行 3 案、共用 cost 計數器；每個 run 前檢查「已花費＋$0.5 × 進行中 run 數」≤ CAP $32。
- 每臂首個 run 單獨跑並做 init 檢查。子行程 stdin 設 ignore。

## 0. 副本與隔離
- head：`git archive HEAD`；cand：`scratchpad/final-cand`。執行前後 `diff -r` 都只差 6 個 description 行（start-work、review-checklist、error-first-debug、java-explain、llm-wiki-maintainer、pdf）。
- repo `git status` 只有 `?? evals/`。
- 125 列 init skills 皆 57 個，無未加前綴 `aget-*`，7 個目標 skill 都在，`mcp_tools` 0；所有 Skill 呼叫都帶 `aget-skill-repo:` 前綴。
- 子行程工具 23 個，含宿主 Artifact 工具（影響 t12）。

## 1. 總表（62 案全部配對，未觸及 CAP）
| 臂 | pass | 正例 | 負例 | miss_no_call | miss_wrong_skill | false_trigger | 花費 |
|---|---|---|---|---|---|---|---|
| head | **41/62** | 32/53 | 9/9 | 21 | 0 | 0 | $11.3723（62 列） |
| cand | **56/62** | 47/53 | 9/9 | 4 | 2 | 0 | $12.3960（63 列） |

- 總花費 **$23.7683**（＝`.cost-total.txt`），含兩臂 x09 smoke run 與 cand t07 失敗嘗試。
- 輔助指標（expected skill 出現在任何位置即算）：正例 head 32、cand 48，差的 1 案是 t38。
- 唯一 error 列：cand t07 第一次嘗試在 docx 為首個 skill 之後遇到 safety stop（$0.296），重跑 pass，計分用重跑列。
- permission_denials：head 33 列、cand 37 列，抽查皆在路由之後，不影響首個 skill。

## 2. 兩臂結果不同（17 案）
| 案例 | expected | head | cand | 變化 |
|---|---|---|---|---|
| t02 | angular-testing | 無（Bash） | angular-testing | fixed（skill 未改） |
| t09 | error-first-debug | 無 | error-first-debug | fixed |
| t10 | error-first-debug | 無 | error-first-debug | fixed |
| t15 | java-explain | 無 | java-explain | fixed |
| t20 | llm-wiki-maintainer | 無 | llm-wiki-maintainer | fixed |
| t23 | pdf | 無 | pdf | fixed |
| t24 | pdf | 無 | pdf | fixed |
| t29 | review-checklist | 無 | review-checklist | fixed |
| t31 | spec-conventions | 無（直接回答） | spec-conventions | fixed（skill 未改） |
| t33 | start-work | 無 | start-work | fixed |
| t34 | start-work | 無 | start-work | fixed |
| t37 | verify | 無 | verify | fixed（skill 未改） |
| n03 | start-work | 無 | start-work | fixed |
| n04 | start-work 或 tdd | 無 | start-work | fixed |
| n07 | pdf | 無 | pdf | fixed |
| n10 | review-checklist | 無 | review-checklist | fixed |
| t38 | vue-conventions | vue-conventions | start-work → vue-conventions | **regressed** |

t02、t31、t37 的 skill 未改，n=1 下無法區分雜訊或外溢，不算候選功勞。只看 6 個改過的 skill：fixed 13、regressed 1。

## 3. 兩臂都失敗（5 案）
| 案例 | expected | head | cand | 診斷 |
|---|---|---|---|---|
| t01 | angular-conventions | 無／Bash | start-work | cand 載入 start-work 後未補載 angular-conventions；兩臂都未觸發 angular-conventions |
| t08 | docx | 無／Bash | 無／Bash | 兩臂都用 `unzip`＋`python3 -I` 自行改 document.xml，與 pdf 修正前同模式 |
| t12 | frontend-design | 無／Artifact | 無／Artifact | 宿主 Artifact 工具搶先，發布被拒；屬環境因素 |
| n05 | docx | 無／Bash | 無／Bash | 試 python-docx／node docx 後自寫腳本產生 .docx |
| n12 | plan-coord | 無／Bash | 無／Bash | 讀 board 直接回答；期望值待使用者決定 |

## 4. start-work c3 搶案（expected 不含 start-work 的 57 案）
cand 首個 skill 為 start-work 的 2 案，head 0 案：
| 案例 | expected | cand skills | head |
|---|---|---|---|
| t01 | angular-conventions | start-work（只此一個） | 無 skill（本就 fail） |
| t38 | vue-conventions | start-work → vue-conventions | vue-conventions（pass） |

t16、t19 兩臂首個 skill 正確；t02、t27、t39、n01、n02、t35 等開發類案例首個 skill 正確。

**規則待決**：start-work 本文要求依技術棧選用 skill。若「先 start-work 再呼叫領域 skill」也算通過，t38 不算退步，cand 為 57/62。本報告依首個 skill 計分，未重新計分。

## 5. 依 skill 彙總（首個 skill 命中／正例數）
| skill | 正例 | head | cand | cand 誤觸 |
|---|---|---|---|---|
| start-work | 5 | 0 | 4 | t01、t38 |
| review-checklist | 2 | 0 | 2 | – |
| error-first-debug | 2 | 0 | 2 | – |
| java-explain | 1 | 0 | 1 | – |
| llm-wiki-maintainer | 2 | 1 | 2 | – |
| pdf | 3 | 0 | 3 | – |
| plan-coord（未改） | 2 | 1 | 1 | – |
| docx | 3 | 1 | 1 | – |
| vue-conventions | 2 | 2 | 1 | – |
| angular-conventions | 1 | 0 | 0 | – |
| frontend-design | 1 | 0 | 0 | – |
| angular-testing | 1 | 0 | 1 | – |
| spec-conventions | 1 | 0 | 1 | – |
| verify | 1 | 0 | 1 | – |
| tdd | 2 | 1 | 1 | – |

其餘 20 個 skill（ask-arxiv、bsd-report、consult-codex、find-skills、handover、java-testing、jira-fix-comment、jira-get-attachments、jspdf-autotable-worker、md-to-pdf、plan-conflict-discussion、playwright-patterns、ppt、setup-work、start-plan、testdoc-supplement、vue-testing、web-design-guidelines、xlsx 等）兩臂全中。兩臂皆無誤觸（head 誤觸欄全空）。

## 6. 下一輪 hillclimb 建議（未改寫、未重跑）
1. **docx（優先）**：t08、n05 兩臂皆失敗，模式同 pdf 修正前。比照 pdf 候選：「檢查或對 .docx 寫腳本前先載入」，列出「替換現有 .docx 文字並保留格式」「不套範本產生 Word 文件」，說明 skill 優於手寫 XML／zip。
2. **start-work c3 與領域 skill 先後**：先決定「start-work 後再呼叫領域 skill」是否算通過。不算 → c3 加除外條款，讓技術棧 convention skill 優先或一起載入；算 → 維持 c3，但需確保會補載領域 skill（t01 未補載）。
3. **angular-conventions**：t01 在 HEAD 也未觸發，加「讀檔或寫元件前先載入」時機語。
4. **frontend-design**：t12 被宿主 Artifact 搶先，先決定期望值或評測是否停用 Artifact。
5. **plan-coord（n12）**：期望值待決。
6. **驗證設計**：n=1，未改 skill 有 3/62 翻轉，代表單案雜訊；下一輪 regressed、fixed 與新候選每案至少 2 次，t38 至少複跑 2 次。

## 7. 限制
1. 每案 n=1。
2. 只看首個 skill；t38 計分受規則待決影響。
3. cand t07 第一次 safety stop，重跑計分，花費皆計入。
4. x09 與 t01 的 `order` 為名目值（smoke 與隔離檢查實際皆 head 先跑）。
5. 子行程含宿主工具（Artifact 等），影響 t12。
6. 舊 t1-baseline 數字因 harness 不同，不可直接比較。

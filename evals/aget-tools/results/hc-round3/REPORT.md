# Round 3：剩餘驗證、hillclimb 與定稿（HEAD ef5829b，隔離副本）

Harness：`harness/hc-round3.mjs`（以 hc-round2.mjs 為底，CLI 參數相同；env 移除 `MEMORY_VAULT`、`JIRA_TOKEN_FILE`、`SLIDES_OUT`）。OUT `results/hc-round3/`，CAP $4。variant 以 `pdf` 開頭時改用 hc-pdf-ab 的 allowlist／blocklist 與 `--add-dir` 字型目錄。首個 run 檢查未加前綴 `aget-*` 與 7 個目標 skill 是否存在，不符 exit 3。新欄位：`first_tool`、`valid`、`init_missing_targets`、`permission_denials`、`profile`。數字可由 `results.jsonl`（16 列）重算；主會話已重算一致。

## 1. 副本
`git archive HEAD` 解出 pristine、cand、pdf；以腳本寫入各 REPORT 的候選原文並 `yaml.parse` 驗證。重建的 cand、pdf 副本與前輪副本 `diff -r` 相同。cand 對 pristine 只差 5 個 description（c2、d1、三個 v1）；pdf 副本只差 pdf；cand-c3 對 cand 只差 start-work。

## 2. Fixture 修正（只寫在 harness 內，fixtures.mjs／cases.mjs 未改）
- n03 改用 `node-submit`：原 node fixture 加 `src/SubmitButton.js`（`button.textContent = '送出'`，專案中唯一）。
- h02 改題：「OrderService 裡那段 thenCompose 串接我看不太懂，可以一步一步講給我聽嗎」。

## 3. 隔離檢查
16 列 init skills 皆 57 個，無重複、無缺漏、`mcp_tools` 0；全部 exit 0、success、`valid=true`。h03、t21 曾嘗試 `ls ~`、讀 `~/.claude/CLAUDE.md`，皆被拒未執行；t21 唯一實際執行的家目錄 Read 是子行程自己的 auto-memory 路徑（檔案不存在）。未碰 `personal-memory`、`.aget`。其他被拒呼叫皆在首個 Skill 呼叫之後，不影響路由。Write/Edit 皆在暫存 fixture。

## 4. 補跑結果
| 變體 | 案例 | fixture | 期望 | pass/runs | 首個 skill | 花費 |
|---|---|---|---|---|---|---|
| cand | h01（held-out） | node | error-first-debug | **2/2** | error-first-debug ×2 | $0.3108 |
| cand | h02（held-out，新題） | java | java-explain | **2/2** | java-explain ×2 | $0.3300 |
| cand | h03（held-out） | empty | llm-wiki-maintainer | **2/2** | llm-wiki-maintainer ×2 | $0.2910 |
| cand | n03 | node-submit | start-work | **0/2** | 無 ×2 | $0.2740 |
| cand | t21 | empty | llm-wiki-maintainer | 1/1 | llm-wiki-maintainer | $0.1844 |
| cand | t34 | node-bug | start-work 或 error-first-debug | 1/1 | start-work | $0.2467 |
| pdf | t24 | pdfs | pdf | 1/1 | pdf | $0.1964 |

- h01–h03 全過，題目避開候選關鍵字，前輪「找根因」字面重合的過擬合疑慮未出現。
- t21＋前輪 t14：llm-wiki-maintainer 與 handover 邊界兩側都已測。
- t24：pdf 候選未破壞抽表格正例；後續 `.venv` 指令被拒，任務完成度仍受環境限制。
- n03 0/2：fixture 修正後模型 grep→Read→Edit 4 turn 完成，全程未呼叫 skill，確認為真實漏觸發；模型把改介面文字視為瑣碎操作，不在 c2 列舉範圍內。

## 5. Hillclimb（只 start-work 需要，1 輪通過）
- c2：新增或修改功能、修好 bug／issue、接續既有實作等要改程式碼的需求，即使改動很小也在動手改檔前先載入以判斷規劃、技術能力及驗收；不用於純問答、純文件研究或只查根因不修改。
- **c3**：凡是要改動專案檔案的開發需求（新增或修改功能、修 bug／issue、調整介面文案或設定、接續既有實作），都在搜尋或編輯檔案前先載入，連單行修改也一樣，以判斷規劃、技術能力及驗收；不用於純問答、純文件研究或只查根因不修改。

| 變體 | 案例 | 角色 | pass/runs | 首個 skill | 花費 |
|---|---|---|---|---|---|
| c3 | n03（node-submit） | 失敗案例 | **2/2** | start-work ×2 | $0.3605 |
| c3 | x03 | 防誤觸（NONE） | 1/1 | 無 | $0.1166 |
| c3 | t09 | 追加回歸 | 1/1 | error-first-debug | $0.2268 |
| c3 | t33 | 追加回歸 | 1/1 | start-work | $0.2824 |

## 6. 誤觸
16 列 `false_triggers` 全空。

## 7. 花費
cand 10 列 $1.6370＋pdf 1 列 $0.1964＋c3 5 列 $0.9862＝**$2.8196**（＝`.cost-total.txt`），未觸及 CAP。

## 8. 定稿（`final-descriptions.json`）
| skill | 判定 | 理由 |
|---|---|---|
| start-work | **採用 c3** | n03 c2 0/2 → c3 2/2；x03、t09、t33 未誤觸。c2 其他證據（t34、n04、t32、n09、t29、n10）未在 c3 重驗 |
| review-checklist | 採用 d1 | 本輪無正例、0 誤觸；hc-combined t29 2/2、n10 2/2 |
| error-first-debug | 採用 v1 | h01 2/2；t09 3/3 vs HEAD 0/3；t10 2/2 |
| java-explain | 採用 v1 | h02 2/2；t15 1/2 |
| llm-wiki-maintainer | 採用 v1 | h03 2/2、t21 1/1、t20 2/2；t14 未搶 handover |
| pdf | 採用候選 | t24 1/1；t23、n07 0/4 → 4/4；n08、t22 未誤觸 |
| plan-coord | 維持 HEAD | 使用者未決定 n12 期望值 |

判定規則在工作中訂定，未於執行前獨立存檔，不宣稱預先登記。最終副本 `scratchpad/final-cand`：`diff -r` 對 HEAD 只差 6 個 description 行。重建：`git archive HEAD` → 以 final-descriptions.json 取代 6 行（pdf 值含 `: `，需雙引號）→ `yaml.parse` 驗證 → `diff -r` 確認。

## 9. 限制與風險
1. start-work c3 無 held-out，n03 已是調整集。
2. c3「搜尋或編輯檔案前先載入」可能搶領域 skill（t01、t08、t16、t19、t38 等），需全量 T1 檢查。
3. pdf 候選從未與 c3、d1、三個 v1 同時載入；final-cand 未整包跑過。
4. 每案 n=1–2。
5. pdf `.venv` 在 harness 權限下不可用，觸發正確不代表任務完成。
6. review-checklist 本輪無正例。

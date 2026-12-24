# c2（start-work）＋ d1（review-checklist）同時套用的路由驗證

基準：repo main @ ef5829b，`git archive` 隔離副本 `plugin-c2d1`，只改副本兩個 `description:` 行。
Harness：`harness/hc-combined.mjs`，claude CLI 參數同 `hc-start-work.mjs`（claude-opus-5-5、`--strict-mcp-config`、`--setting-sources project,local`、max-turns 10、`--max-budget-usd 0.5`、Agent/Task 停用、allowedTools `Write,Edit,Bash(npm *),Bash(python3 *),Bash(node *)`）。上限 $4，獨立 `.cost-total.txt`。
數字可由 `results.jsonl` 重算（19 列：smoke 1、c2d1 18）；主會話已重算一致。

## 候選原文
- c2（start-work）：新增或修改功能、修好 bug／issue、接續既有實作等要改程式碼的需求，即使改動很小也在動手改檔前先載入以判斷規劃、技術能力及驗收；不用於純問答、純文件研究或只查根因不修改。
- d1（review-checklist）：審查程式碼變更、PR 或分支 diff，找邏輯錯誤並對照規格／AC 核對驗收證據。使用者要求 code review、審查 PR／變更或交付驗收時，先載入再審；純規格撰寫或一般測試不需載入。

## Smoke（t33 ×1）
init skills 只有 36 個 `aget-skill-repo:*` 與內建 skill；19 次皆無 user-scope `aget-*` 重複。smoke pass（start-work），不計入下表。harness 第一版以 `^aget-` 判斷重複會誤判 `aget-skill-repo:` 前綴，已修 regex 並就地改寫 smoke 列 `init_user_aget_dup`。

## 結果（variant=c2d1）
| 案例 | 期望（首個 skill） | pass/runs | 首個 skill 分布 | start-work 誤觸 | review-checklist 誤觸 |
|---|---|---|---|---|---|
| t09 | error-first-debug | 0/4 | 未呼叫 ×4 | 0 | 0 |
| t33 | start-work | 2/4（含 smoke 3/5） | start-work ×2、未呼叫 ×2 | — | 0 |
| t34 | start-work 或 error-first-debug | 2/2 | start-work ×2 | — | 0 |
| t29 | review-checklist | 2/2 | review-checklist ×2 | 0 | — |
| n10 | review-checklist | 2/2 | review-checklist ×2 | 0 | — |
| t32 | start-plan | 2/2 | start-plan ×2 | 0 | 0 |
| n09 | web-design-guidelines | 2/2 | web-design-guidelines ×2 | 0 | 0 |
| n03 / n04 / x03 | — | 未跑（到上限） | | | |

錯誤退出 0。總花費 $4.129（smoke $0.411＋c2d1 $3.718）；上限於每次 run 前檢查，超出約 $0.13。

## 與單獨套用比較（舊 c2、d1 在 327341c，本次在 ef5829b）
| 案例 | c2 單獨 | d1 單獨 | c2＋d1 |
|---|---|---|---|
| t09 | 1/2 | 1/1 | 0/4 |
| t33 | 3/4 | 未測 | 2/4 |
| t34 | 4/4 | 未誤觸 RC | 2/2 |
| t29 | 1/1 | 2/2 | 2/2 |
| n10 | 未測 | 2/2 | 2/2 |
| t32 | 未跑 | 未測 | 2/2 |
| n09 | 未測 | 未測 | 2/2 |
| x03 | 2/2 | 未測 | 未跑 |

t09 歷來（不含本次）：t1-baseline 1/2、t1-v4 1/2、c0 0/1、c1 0/1、c2 1/2、d0 0/1、d1 1/1，合計 4/10；原 description 下 2/6，c2 之前就不穩定。以 40% 估，連 4 敗機率約 13%。

## 觀察
- c2 與 d1 同時套用沒有互搶：t29、n10 先載 review-checklist；t33、t34 未誤觸 review-checklist；t32、n09 未被搶。
- t09 四次皆未呼叫任何 skill，直接 Bash 讀檔、跑 npm test 後答根因；不是被搶。可能是既有不穩定，或 c2「只查根因不修改」排除語影響，樣本無法區分。
- t09 fixture 的 `npm test` 先失敗在 `ERR_MODULE_NOT_FOUND`（匯入 `./cart.js`，只有 `cart.ts`），所有舊 trace 都有，不能解釋差異。
- t33 2/4 未呼叫 skill，但都正確改檔並跑測試。
- t34 `num_turns` 11、15 超過 max-turns 10，但 subtype success。

## 建議
互搶風險在 t29、n10、t34、t32、n09 上為 0，但尚不建議直接採用。採用前先：
1. 補跑 n03、n04、x03 各 2 rep。
2. 以 c0＋d1 跑 t09 ×4 對照；若對照仍明顯 <50%，問題在 error-first-debug description（hc-misc 的 v1 error-first-debug 在 t09 1/1、t10 2/2，可併入測試）；若對照恢復，考慮刪除 c2 的「或只查根因不修改」。

# review-checklist description hillclimb（漏觸發 t29／n10）

基準：repo @327341c，副本作為 --plugin-dir，只改副本的 `skills/review-checklist/SKILL.md` description。
Harness：與 retest-v3-fullcap 相同（--strict-mcp-config、Agent/Task 停用、allowedTools `Write,Edit,Bash(npm *),Bash(python3 *),Bash(node *)`、max-turns 10、claude-opus-5-5、mkdtemp＋fixtures.mjs）。腳本：`hc.mjs`。

## 診斷
- t1 trace：init 的 skills 含 `aget-skill-repo:review-checklist` 與內建 `code-review`，但模型兩者都沒呼叫，直接 Read 後自行審查。Agent 已停用，不是被 code-reviewer agent 搶走，也不是被內建 /code-review 搶走。
- 新 harness 的基線仍是 0/4，所以這是真漏觸發，不是 harness 偽陽性。
- 推測原因：原 description 只寫「用於 code review」，沒寫「先載入」，也沒寫 PR／分支／邏輯錯誤等用語，模型判斷可以自己直接審。

## 候選
- d0（原文）：審查程式碼變更、規格追溯與驗收證據。用於 code review 或交付驗收；純規格撰寫或一般測試不需載入。
- d1（第 1 輪）：審查程式碼變更、PR 或分支 diff，找邏輯錯誤並對照規格／AC 核對驗收證據。使用者要求 code review、審查 PR／變更或交付驗收時，先載入再審；純規格撰寫或一般測試不需載入。

第 1 輪已全過，沒有跑第 2 輪。

## 結果
| case | 期望 | d0 | d1 |
|---|---|---|---|
| t29 ×2 | review-checklist | 0/2（未呼叫） | 2/2 |
| n10 ×2 | review-checklist | 0/2（未呼叫） | 2/2 |
| t31 | spec-conventions（不得觸發 RC） | pass | pass |
| t37 | verify | pass | pass |
| t09 | error-first-debug | 未誤觸 RC（也沒呼叫 skill） | pass（error-first-debug） |
| t34 | start-work | 未誤觸 RC（也沒呼叫 skill） | 未誤觸 RC（也沒呼叫 skill） |

花費：基線 $1.17＋r1 $1.22＝$2.39（上限 $5）。

## 建議 diff
```diff
-description: 審查程式碼變更、規格追溯與驗收證據。用於 code review 或交付驗收；純規格撰寫或一般測試不需載入。
+description: 審查程式碼變更、PR 或分支 diff，找邏輯錯誤並對照規格／AC 核對驗收證據。使用者要求 code review、審查 PR／變更或交付驗收時，先載入再審；純規格撰寫或一般測試不需載入。
```
注意：每案只有 1–2 rep，樣本很小。建議套用後跑一次完整 T1 回歸，並另外確認與 web-design-guidelines（n09「審查 UI」）不衝突；這次沒有測 n09。另外 harness 不允許 `git diff`，模型只能讀檔案的現況。

# Misc description hillclimb（t10 / t15 / t20 / n12，HEAD ef5829b，隔離副本）

Harness：`harness/hc-misc.mjs`。claude CLI 參數與 `hc-start-work.mjs` 相同：`--strict-mcp-config`、`--setting-sources project,local`、`claude-opus-5-5`、max-turns 10、`--max-budget-usd 0.5`，disallowed/allowed tools 也相同。CAP 為 $3。所有數字都能由 `results.jsonl` 重算（16 列；主會話已重算一致）。

- 副本：`git archive HEAD` 解出兩份。v0 是 HEAD 原樣；v1 只改四個目標 skill 的 `description:` 行，其餘與 v0 逐檔相同（已用 `diff -r` 確認）。
- 隔離檢查：16 列的 `init_non_plugin_aget` 全為空，`mcp_tools` 全為 0。init skills 只有 `aget-skill-repo:*`（36 個）和內建 skill，沒有 user-scope `aget-*` 重複。
- **與範本的差異**：`hc-misc.mjs` 會從子行程 env 移除 `MEMORY_VAULT`、`JIRA_TOKEN_FILE`、`SLIDES_OUT`，避免 plugin 的 `hooks/record.mjs` 與 t20 寫入真實 vault。v0、v1 都套用，可互相比較，但與 v4 及 hc-start-work 的執行環境不同。
- 所有 Write/Edit 都落在暫存 fixture 或 scratchpad 目錄。16 次執行全部完成，沒有錯誤列，也沒有因 CAP 中斷。

## 每案診斷（依 327341c v4 trace 與本輪 v0 trace）

四案的工具清單都含 `Skill`，目標 skill 也都在 init skills 內，Skill 呼叫沒有被 allowedTools 擋下。唯一權限拒絕是 v4 n12 rep1 讀完 board 後的 `grep`，不影響路由。失敗模式一致：模型直接用 Bash/Read 作答，沒有呼叫 skill。

| 案例 | 模型做了什麼 | 判斷 |
|---|---|---|
| t10 error-first-debug | `find`＋`cat` 掃 node fixture 後回答「沒有 API、server 或 git 歷史，請提供 trace／diff」 | **description 問題＋fixture 限制**。v1 會先載入 skill，但結論同樣是證據不足；fixture 只能驗路由，不能驗 skill 行為。 |
| t15 java-explain | `grep thenCompose` 後讀 `OrderService.java`，直接用比喻解說 | **純 description 問題**。舊描述沒有載入時機。 |
| t20 llm-wiki-maintainer | 掃空目錄，回答缺內容與知識庫路徑，並說拿到後會用 llm-wiki-maintainer | **主要是環境偽陽性**。`empty` fixture 沒有知識庫也沒有學到的內容。v1 會先載入，但兩次都以追問結束、未寫檔。 |
| n12 plan-coord | 讀 board 後正確回答「只有 A 可認領，B 依賴 A」 | **description 範圍問題**。HEAD 描述只涵蓋建立／接管 board 或受指派 COORD；唯讀查詢不在範圍內。n12 期望值是否應為 plan-coord 需擁有者判斷。 |

## Description 原文

| skill | v0（HEAD） | v1 |
|---|---|---|
| error-first-debug | 診斷 bug、例外、錯誤資料或效能異常，以實際證據辨識根因與修正效果。純新功能開發或規格撰寫不需載入。 | 診斷 bug、例外、錯誤資料或效能異常（變慢、逾時、資源暴增），以實際證據辨識根因與修正效果；使用者要查原因或找根因時，即使線索不足，也在搜檔、下結論或追問前先載入。純新功能開發或規格撰寫不需載入。 |
| java-explain | 依讀者程度解說指定 Java 程式碼、語言機制與實際行為。 | 解說 Java 程式碼、語言機制（如 CompletableFuture、Stream、泛型、並行）與實際行為時，在讀檔回答前先載入，依讀者程度（新手到資深）調整說法。非 Java 程式碼或要修改程式時不使用。 |
| llm-wiki-maintainer | 維護知識庫的穩定知識、來源及導航；用於蒸餾、整理或查詢知識，不在每次 checkpoint 重整全庫。 | 維護知識庫的穩定知識、來源及導航；使用者要把學到的經驗、陷阱或筆記整理／記進知識庫，或查詢知識庫記過的內容時，在追問細節或寫檔前先載入以確認 vault 入口與寫入契約。不在每次 checkpoint 重整全庫。 |
| plan-coord | 建立或接管整張 plan-board，或受指派為 COORD／場控時使用。協調任務依賴、認領、預算與共用資源，派工並獨立核對證據。單一任務執行者依該任務契約工作。 | 建立、接管或檢視整張 plan-board（如判斷哪些任務可平行認領、分波派工、依賴是否解除），或受指派為 COORD／場控時，在讀 board 下結論前先載入。協調任務依賴、認領、預算與共用資源，派工並獨立核對證據。單一任務執行者依該任務契約工作。 |

## 結果（pass/runs）

| 案例 | 期望 | v4 @327341c（參考） | v0 @HEAD | v1 | v1 首個 skill | v1 誤觸 |
|---|---|---|---|---|---|---|
| t10 | error-first-debug | 0/2 | 0/1 | **2/2** | error-first-debug ×2 | 0 |
| t15 | java-explain | 0/2 | 0/1 | **1/2** | -, java-explain | 0 |
| t20 | llm-wiki-maintainer | 0/2 | 0/1 | **2/2** | llm-wiki-maintainer ×2 | 0 |
| n12 | plan-coord | 0/2（舊描述） | 0/1 | **2/2** | plan-coord ×2 | 0 |
| t09（near-miss） | error-first-debug | — | 未跑 | 1/1 | error-first-debug | 0 |
| t33（near-miss） | start-work | — | 未跑 | 0/1 | -（HEAD start-work 本就不觸發） | 0 |
| t29（near-miss） | review-checklist | — | 未跑 | 1/1 | review-checklist | 0 |
| x03（near-miss） | NONE | — | 未跑 | 1/1 | - | 0 |

## 花費

v0 4 次 $0.5652；v1 12 次 $2.2379；合計 **$2.8031**（與 `.cost-total.txt` 一致，低於 CAP $3）。

## 限制與風險

1. **過擬合**：四案即調整集，無 held-out；v1 用詞貼近題目（CompletableFuture、可平行認領、陷阱／知識庫）。套用前應以改寫題各跑 2 rep。
2. **樣本小**：v0 每案 1 rep、v1 每案 2 rep；t15 1/2 仍不穩。
3. **plan-coord 範圍擴大**：v1 加「檢視」，唯讀查詢也會載入 plan-coord，回答變重。t25、t26、t32 蠶食風險未測；n12 期望值需擁有者決定。
4. **llm-wiki-maintainer 與 handover 邊界未測**：t14、t21 未跑。
5. **環境偽陽性**：t10、t20 的 fixture 不足以驗證 skill 行為；要測行為需補 fixture（t10 慢查詢 server＋git 歷史；t20 假 vault＋筆記）。

## 建議 diff（未套用到 repo）

見上方「Description 原文」v1 欄。信心排序：
- error-first-debug、llm-wiki-maintainer：可採用，套用前補跑 held-out 改寫題及 t14、t21、t34。
- java-explain：1/2，可再加強（如「即使只是概念說明」）。
- plan-coord：先釐清 n12 期望值；若採用，補跑 t25、t26、t32。

正式套用需版本對齊（含 `.codex-plugin`）並以 setup-work 同步兩宿主。

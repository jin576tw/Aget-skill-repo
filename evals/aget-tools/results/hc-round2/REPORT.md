# Round 2：候選合併套用的補測、t09 對照與 held-out（HEAD ef5829b，隔離副本）

Harness：`harness/hc-round2.mjs`，以 `hc-combined.mjs` 為範本，claude CLI 參數相同（claude-opus-5-5、`--strict-mcp-config`、`--setting-sources project,local`、max-turns 10、`--max-budget-usd 0.5`、停用 Agent/Task、allowedTools `Write,Edit,Bash(npm *),Bash(python3 *),Bash(node *)`）。

與 hc-combined 的差異：子行程 env 移除 `MEMORY_VAULT`、`JIRA_TOKEN_FILE`、`SLIDES_OUT`；支援自訂 held-out 案例（h01–h03）；rep 編號接續既有列；誤觸對 6 個目標 skill 計算；CAP $2.5，獨立 `.cost-total.txt`。

數字可由 `results.jsonl`（13 列）重算；主會話已重算一致。

## 副本與差異
| skill | cand | ctrl |
|---|---|---|
| start-work | c2 | HEAD（c0） |
| review-checklist | d1 | d1 |
| error-first-debug | v1（hc-misc） | HEAD |
| java-explain | v1（hc-misc） | HEAD |
| llm-wiki-maintainer | v1（hc-misc） | HEAD |
| plan-coord | HEAD | HEAD |

候選原文由腳本從 hc-combined、hc-misc REPORT 抽出。`diff -r` 執行前後一致：cand 與 ctrl 只差 4 個 SKILL.md 第 3 行；ctrl 與 HEAD 只差 review-checklist。

## 隔離檢查
- 13 列 init skills 皆 57 個（36 `aget-skill-repo:*`＋21 內建）；`init_user_aget_dup`（regex `/^aget-(?!skill-repo:)/`）全空；`mcp_tools` 全 0。
- cwd 外寫檔只有 cand t09 r2、r3 各 1 筆，落在子行程自己的 session scratchpad（重現用），不在 vault 或 repo。
- 沒有指令碰到 `personal-memory`、`.aget` 或家目錄；t14 在 cand 副本唯讀執行 `ls`、`node scripts/memory.mjs --help`，副本未變。
- 13 列 exit 0、`is_error=false`、subtype success。

## 結果
| 順序 | 變體 | 案例 | 判定 | pass/runs | 首個 skill | 誤觸 |
|---|---|---|---|---|---|---|
| 1 | cand | x03 | 不呼叫 skill | 2/2 | 無 ×2 | 0 |
| 1 | cand | n03 | start-work | 0/2 | 無 ×2 | 0 |
| 2 | cand | t09 | error-first-debug | 3/3 | error-first-debug ×3 | 0 |
| 2 | ctrl | t09 | error-first-debug | 0/3 | 無 ×3 | 0 |
| 3 | cand | n04 | start-work 或 tdd | 2/2 | start-work ×2 | 0 |
| 4 | cand | t14 | handover | 1/1 | handover | 0 |
| 4 | cand | t21、t34 | — | 未跑（CAP） | | |
| 5 | cand | h01、h02、h03 | — | 未跑（CAP） | | |

## t09：cand vs ctrl
同輪同 env：cand 3/3（皆先載 error-first-debug），ctrl 0/3（直接 Bash/Read）。兩組結論相近（`ERR_MODULE_NOT_FOUND`；`describeCart` meta undefined 丟 TypeError）。

跨輪 2×2（歸因參考）：
| error-first-debug＼start-work | c0（HEAD） | c2 |
|---|---|---|
| HEAD | 0/3（本輪 ctrl） | 0/4（hc-combined） |
| v1 | 1/1（hc-misc） | 3/3（本輪 cand） |

指向 error-first-debug v1 為主因，c2 的「只查根因不修改」不是 t09 失敗原因。限制：hc-combined 未移除 env；hc-misc v1 同時含 plan-coord v1；HEAD 歷來非 0（舊紀錄 2/6）；樣本小。**過擬合風險**：題目與 v1 都含「找根因」，需 h01 驗證（本輪未跑）。

## 其他案例
- **x03 2/2**：c2「即使改動很小」未造成純問答誤觸。
- **n03 0/2**：node fixture 沒有「送出」字串，模型找不到後追問，未改檔；baseline、v4 也 0/2。需補含按鈕的 fixture 才能測 c2。
- **n04 2/2**：先載 start-work 再寫函式與測試；歷史 0/2，但無同條件對照。
- **t14 1/1**：只呼叫 handover，llm-wiki-maintainer v1 未搶結案路由；t21 未跑，邊界只測一半。

## Held-out
h01–h03 未執行，過擬合未驗證。另：java fixture 的 `OrderService.java` 只有 `thenCompose`，h02 提到的 `thenApply` 不存在。

## 花費
| 變體 | 列數 | 花費 |
|---|---|---|
| cand | 10 | $1.8789 |
| ctrl | 3 | $0.6761 |
| 合計 | 13 | **$2.5531**（＝`.cost-total.txt`） |

CAP 於每次 run 前檢查，t14 跑完超出 $0.053。

## 結論與建議
1. 整包候選在 t09 明顯優於現狀（3/3 vs 0/3），主因指向 error-first-debug v1。
2. c2 在 x03 未誤觸、n04 改善；n03 受 fixture 限制無法判斷。
3. d1 與三個 v1 本輪皆無誤觸。
4. **先不要套用到 repo**：補跑 t21、t34、h01、h02、h03（約 $1）後再定案。h01 通過 → error-first-debug v1 可採用；失敗 → 改寫 v1（加「變慢、拖慢、以前不會這樣」等回歸描述）。
5. c2 可與 error-first-debug v1 一起採用（先補 n03 fixture）；d1 兩輪無誤觸可採用；java-explain、llm-wiki-maintainer v1 以 h02、h03、t21 決定；plan-coord 維持 HEAD 待使用者決定。
6. 正式套用只改 Aget-skill-repo，版本對齊（含 `.codex-plugin`），再以 setup-work 同步兩宿主。

## 續跑
`node harness/hc-round2.mjs cand <copies>/cand <copies>/fx t21:1 t34:1 h01:1 h02:1 h03:1`（需先調高 CAP；副本在 session scratchpad，被清除時可用 `scratchpad/r2/apply.mjs` 重建）。

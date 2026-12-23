# consult-codex 模型路由準則

模型定位、tier 與目標模型指令的唯一對照表是 [model-profiles.json](../../../rules/model-profiles.json)。選型先看任務複雜度，再按該模型 tier 組 prompt；不要在此複製模型特性或指令。

## 選型

- 規則固定、範圍明確、驗收容易：優先選 Luna。
- 中型實作、數個相關檔案或一般 debug：優先選 Terra 或 GPT-6 Sol。
- 架構、多系統、重大風險、原因高度不明：選 Sol 或 GPT-6 Astra。
- 使用者指定模型時維持指定模型；模型不可用時回報，不自行替換。

**版本優先**：同等級候選中，從 model-profiles.json 選最新版本（例如 gpt-6.1 → gpt-6 → gpt-5.6）。若 CLI 回 `model_not_found`／not supported，改用下一個較舊版本的同類模型重試一次，並在回報寫明「原選模型、錯誤、實際使用模型」；這是使用者已同意的版本退階，不是換成 Claude 自答。

推理等級獨立判斷，依 [模型派工準則](../../start-work/references/model-dispatch.md)：可直接核對從 low 起，需要多步判斷從 medium 起。實際支援等級以模型選單與 CLI 為準。

## 組 prompt

選定目標模型後執行 `node ~/.aget/plugin/scripts/model-prompt.mjs <model-id>`，將輸出置於既有共通外框的 Task 前。`efficient` tier 以對照表中的「任務目標／輸入與範圍／明確規則／步驟／完成標準／不做的事」格式組織任務；缺少重要業務規則時先問。未知模型時腳本無輸出，不套用預設 tier。

結果不足時先補上下文與可重跑的驗證；仍有具體推理缺口才提高一級 effort 並重查該缺口；有能力不足的證據才升模型。回報選用理由與實際驗證。

---
name: unit-testing
description: 撰寫、補充或修正 Angular（Jasmine／TestBed）、Vue（Jest／Vue Test Utils）或 Java（JUnit／Mockito／AssertJ／MockMvc）的單元、元件或 API 測試時使用，依專案既有 runner 建立行為證據。瀏覽器／E2E 測試用 playwright-patterns。
---

# unit-testing

以可觀察行為覆蓋適用需求、邊界與錯誤路徑，分清純邏輯、元件與真正整合的驗證範圍。

- 沿用專案的版本、runner 與命名；測試結果能追溯至需求，已有 AC 編號時沿用。
- 失敗應來自預期行為未滿足，不用空斷言、固定 fail 或破壞 import 製造紅燈。
- 未執行不能宣稱綠燈，mock 不冒充實際服務整合。

## 參考（只讀符合技術棧的檔案）

| 技術棧 | 邏輯單元 | 元件／API |
|---|---|---|
| Angular | [angular-unit](references/angular-unit.md) | [angular-component](references/angular-component.md) |
| Vue | [vue-unit](references/vue-unit.md) | [vue-component](references/vue-component.md) |
| Java | [java-unit](references/java-unit.md) | [java-mockmvc](references/java-mockmvc.md) |

需要建立或核對 AC／IT 與測試的對應時，讀 [ac-tagging](references/ac-tagging.md)。

# 封面字体

服务端画分享卡片封面用的 TTF（`@napi-rs/canvas` 只能吃 TTF/OTF，不吃 woff2）。

| 文件 | 字体 | 许可 | 来源 |
|---|---|---|---|
| `BlackOpsOne-Regular.ttf` | Black Ops One | SIL Open Font License 1.1 | Google Fonts |
| `RobotoCondensed-Regular.ttf` | Roboto Condensed Regular | Apache License 2.0 | Google Fonts |
| `RobotoCondensed-Bold.ttf` | Roboto Condensed Bold | Apache License 2.0 | Google Fonts |

只覆盖**拉丁字符**：PUBG 昵称本身是拉丁，卡片文案用英文
（MATCHES / KILLS / DEATHS / K/D）。要放中文就得再塞一份 CJK 字体（十几 MB），
所以卡片刻意不写中文 —— 视觉上也更像"战绩卡"。

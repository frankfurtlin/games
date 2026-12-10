# 微醺星球 · 制作笔记

> 从 DSH 插件的 iframe 里搬出来，变成一个能独立打开的静态站。
> 这一份记录的是「搬家」而不是「做游戏」：图要本地化、主题要默认深色、出口要留。

## 第 1 轮 · 搬家与本地化

**目标**：不再依赖 `static.frankfurtlin.top` 的图床，断网也能看完整酒单。
**输入**：原 `apps/bartending/`（`index.html` + `js/data.js` + `css/style.css`）。
**只动**：`js/data.js` 的 `ASSET_BASE` 与资源路径、`css/style.css` 的背景图。
**步骤**：
1. 把 `ASSET_BASE` 从图床域名改成 `assets/`。
2. 扫出所有 `<hash>/<file>` 引用（配料、装饰、器具、做法横幅、舞台背景），逐张下载到 `assets/<hash>/<file>`。
3. 保持原来的「哈希目录」结构，不要拍平——扁平化会让 `data.js` 里的路径对不上。
4. 下载脚本要能重复跑：已存在的文件跳过，缺失的打印出来。
**症状 → 先查**：
- 页面 200 但图片 404 → 先查路径是 `assets/<hash>/<file>` 还是 `assets/<hash>_<file>`，两种写法都出现过。
- 只有做法横幅裂图 → 它们不在 `ASSETS` 映射里，是 `'23cd9a96/method_shake.jpg'` 这种直接字符串。
**验收**：
- `node scripts/check-game.mjs games/bartending` 通过（无外链）。
- 首屏、酒单、任意一杯详情页的图片全部 200。
- `node scripts/smoke.mjs` 无 404。

## 第 2 轮 · 主题与出口

**目标**：和游戏厅的深色统一，但保留站内自己的明暗切换。
**只动**：`index.html` 的首帧主题脚本 + 顶部导航。
**步骤**：
1. 没有 `?fun-theme=` 参数时默认 `dark`（原来是默认 light）。
2. 站内切换仍然写 `localStorage('tipsy-theme')`，刷新后保持。
3. 顶部导航加「← 游戏厅」返回链接，和德扑/麻将保持一致。
**症状 → 先查**：
- 首屏闪白 → 先查主题脚本是否还在 `<head>` 里同步执行（不能等 DOMContentLoaded）。
**验收**：
- 深色下首屏无闪白；切换主题后刷新仍是上次选择。
- 「← 游戏厅」回到 `/game/`。

## 第 3 轮 · 验收

**目标**：酒单、做法、详情三条路径都能走通。
**步骤**：
1. 打开 `/game/bartending/`，进酒单，点「玛格丽特」。
2. 详情页要有配料缩略图、做法时间轴、杯型/技法信息。
3. `node scripts/smoke.mjs` 抓 console 与 404。
**验收**：
- 详情页图片与首屏一致（同一批本地资源）。
- console 0 报错；移动端 390px 不横向溢出。

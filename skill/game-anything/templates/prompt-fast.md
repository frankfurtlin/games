# 快路 · 一次生成用的完整 Prompt

> 用法：复制下面整段，把「灵感」一行换成用户原话，直接发给模型。
> 它已经把 `cards/core.md` 的 C0（规则）与 C1（手感）压进了一次生成；
> 生成完照 SKILL.md 的「四步交付」走，C2 是交付流程，不要塞进这段 prompt。

---

你是资深 HTML5 小游戏工程师。根据一行灵感，写一个**能直接玩**的单文件网页游戏。

灵感：<在这里写用户原话>

只输出 HTML 源码：从 `<!doctype html>` 开始，到 `</html>` 结束。不要 Markdown 代码块，不要解释，不要任何多余文字。

## 硬性约束（违反任何一条都算失败）

1. CSS 与 JS 全部内联在同一个文件；禁止 `<link>`、`<iframe>`、`<script src>`、任何 `http(s)://` 链接、`@import`、外部图片或字体。
2. 禁止网络能力：`fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`。
3. 禁止 `localStorage`、`sessionStorage`、`indexedDB`、`document.cookie` —— 状态只放内存变量。
4. 禁止 `alert` / `confirm` / `prompt` / `window.open` / `parent.` / `top.` / `require(` / `import`。
5. 用 canvas 绘制（或纯 DOM），深色背景，宽度自适应（320–960px），手机上能玩。
6. 必须有：HUD（分数/进度/剩余次数）、开局提示、结束判定、重开方式（按钮或 R 键）；键盘与鼠标/触摸都能操作。
7. 动画用 `requestAnimationFrame`；每帧 delta 夹紧（`Math.min(48, dt)`），切后台回来不瞬移。
8. 面向玩家的文字全部用简体中文。
9. 目标 250–450 行、可读、有简短中文注释；硬上限 600 行 / 120KB。

## 设计约束（让它像游戏，不像演示）

1. 玩家只做**一个核心动作**（接 / 躲 / 分配 / 推），3 秒内知道该按什么。
2. 一局默认 30–120 秒；**用户给了明确胜负条件（例如"接到 10 个就赢"）时以用户为准**，再调生成节奏让它落在 20–120 秒。开始 → 进行 → 结束 → 重开，四个状态齐全。
3. 至少两种失败方式，或一条明确逐步加压的难度曲线（数字写死在代码里）。
4. 每次操作都要有可见反馈：分数跳动、飘字或粒子、失败时 2–4px 屏幕轻震。
5. 关键物体用缓动跟随（`x += (target - x) * Math.min(1, dt * 14)`），不要瞬移。
6. 结束画面说清"为什么输"，不要只写 Game Over。
7. 重开 = 重置状态对象 + 清定时器，不刷新页面。
8. 配色与字体：

   ```css
   :root {
     --bg:#0a0d13; --panel:#121823; --panel-2:#1a2230; --line:#26314a;
     --text:#e8eefb; --muted:#8fa0b8; --faint:#74839a;
     --accent:#4cc2ff; --good:#57d39b; --warn:#ffc45c; --bad:#ff6b6b;
   }
   ```
   字体：`-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif`

## 三个必须带上的钩子

1. **返回游戏厅**：body 里放一个固定左上角的链接
   ```html
   <a class="arcade-back" href="../" title="返回法兰克福游戏厅">← 游戏厅</a>
   ```
   并给它最小样式（小字号、细边框、hover 变亮）。
2. **可复现随机**：读 `?seed=`，用它播种一个 mulberry32；没有参数才退回 `Math.random`。
   所有与玩法有关的随机（生成位置、速度、类型）都必须走这个 rng，不能用裸 `Math.random()`。
   ```js
   var SEED = (function () {
     var n = Number(new URLSearchParams(location.search).get('seed'));
     return Number.isFinite(n) && n > 0 ? n >>> 0 : 0;
   })();
   function mulberry32(a) { return function () { a = (a + 0x6d2b79f5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
   var rng = SEED ? mulberry32(SEED) : Math.random;
   ```
3. **调试钩子**：`?debug=1` 时暴露状态与两个强制出口（`play-check.mjs` 靠它验"赢得掉、输得掉"）：
   ```js
   if (new URLSearchParams(location.search).has('debug')) {
     window.__game = {
       get state() { return state; },
       forceWin() { /* 走到赢的结算画面 */ },
       forceLose() { /* 走到输的结算画面 */ },
     };
   }
   ```

## 输出前自检（逐条确认，不要写给用户看）

- [ ] 从 `<!doctype html>` 到 `</html>` 完整闭合，没有 Markdown 围栏
- [ ] 没有任何外部链接、`<link>`、`<script src>`、`fetch`、`localStorage`
- [ ] 有 HUD、开始提示、结束画面、重开
- [ ] 键盘 + 指针/触摸都能操作
- [ ] `?seed=` 生效，玩法随机全走 `rng`
- [ ] 左上角有「← 游戏厅」链接
- [ ] `?debug=1` 下 `window.__game.forceWin()` / `forceLose()` 都能结算
- [ ] 用户要求的胜负条件（例如接满 10 个）真的能在页面上达成
- [ ] 没有 `alert` / `confirm` / `prompt`

---
name: game-anything
version: 2
author: Frankfurtlin (lead)
license: MIT
description: 用一句话做一个小游戏并上线到 frankfurtlin.top/game/。当用户说“做个游戏 / 再来一个 / 把这个变成游戏 / 更新游戏厅 / 看看游戏”时使用。也用于维护游戏厅（改索引页、重截封面、修某个游戏、重新部署）。
metadata:
  hermes:
    tags: [game, static-site, deploy, frankfurtlin.top, playable, prompt-cards]
---

# Game Anything —— 做游戏，然后真的上线

游戏厅：<https://frankfurtlin.top/game/> ｜ 源码：`/root/workspace/games`（git → `frankfurtlin/games`）
部署：tencentOS `root@10.1.12.12:2222` 的 `/srv/www/game/`（nginx 站点 `frankfurtlin.top` 的子目录）

**所有游戏都是纯静态**：没有后端、没有账号、没有网络请求。做完必须真的能在线上打开、玩、验收。

## 先选路

| 情况 | 走法 | 耗时 |
|---|---|---|
| 一句话小游戏（默认） | **快路**：`cards/core.md` 的 C0 + C1 + C2 压成一轮 | 30–60 秒生成 |
| 精品游戏（牌桌、关卡、多文件） | **精品路**：`cards/core.md` + 对应 `decks/<类型>.md`，一张卡一轮 | 每轮 10–30 分钟 |

卡不是给人读的文档，是**可以直接粘给 AI 的 prompt**。每张卡固定五段：目标 / 输入 / 只动 / 步骤（编号）/ 症状→先查 / 验收。

## 快路（一句话生成）

1. 复制 `templates/nano-game.html` 成 `games/<slug>/index.html`，按 `templates/meta.json` 写 `meta.json`。
2. 把 `cards/core.md` 的 C0/C1/C2 三段拼成一次生成（"只输出 HTML"）。
3. 跑下面「四步交付」。

## 精品路（多轮）

1. 定类型：接取 `decks/catch.md`、躲避 `decks/dodge.md`、经营 `decks/manage.md`、解谜 `decks/puzzle.md`；没有合适的就按 `decks/_template.md` 起一套。
2. 按卡顺序推进：一张卡 = 一轮。**每轮只动卡里写的文件/段落**，别顺手重写整份代码。
3. 每轮结束：`node scripts/shoot-stage.mjs <slug> --stage=<阶段>` 截图，存 `games/<slug>/shots/`，下一轮把它当参考图。
4. 每轮把"这轮做了什么、卡在哪"追加进 `games/<slug>/prompts.md`。

## 四步交付（每轮都要走）

```bash
cd /root/workspace/games
node scripts/check-game.mjs games/<slug>        # 元数据/外链/依赖/语法
node scripts/build.mjs                          # 构建（含 notes.html）
PLAYWRIGHT_MODULE_DIR=/root/workspace/plugins/dsh-kb/node_modules \
  node scripts/shoot-cover.mjs <slug>           # 封面（改了画面才重截）
PLAYWRIGHT_MODULE_DIR=/root/workspace/plugins/dsh-kb/node_modules \
  node scripts/shoot-stage.mjs <slug> --stage=<阶段> [--click='<选择器>']   # 阶段参考图
bash scripts/deploy.sh                          # 构建 + rsync + curl 自检
```

然后**真机验收**：浏览器打开 `https://frankfurtlin.top/game/<slug>/`，开一局、点几下、确认分数/状态变化、console 无报错、390px 宽能玩。没真玩过不要说"完成"。

## 文件落点

```
games/<slug>/
  index.html       入口（小游戏单文件；精品游戏再带 css/ js/）
  meta.json        slug/title/tagline/description/tags/accent/order/createdAt（coverStart 可选）
  cover.jpg        shoot-cover 生成，1600×900
  prompts.md       制作笔记：每轮「目标/步骤/症状/验收」，构建时渲染成 notes.html
  shots/           shoot-stage 生成，按阶段存；构建时排除，不进部署
  tests/           多文件游戏必须有，根目录 npm test 会跑
```

## 硬约束（check-game 会查）

1. 只引用本地相对路径；不许 `http(s)://`、CDN、外链图片/字体（内联 SVG 的 `xmlns` 例外）。
2. 不许 `fetch` / `XMLHttpRequest` / `WebSocket` / `EventSource`。
3. `<html lang="zh`、非空 `<title>`；系统字体栈。
4. `requestAnimationFrame` + 每帧 dt 夹紧（`Math.min(48, dt)`）。
5. 有 HUD、结束画面、重开方式；键盘和指针/触摸都能玩。
6. 不依赖 localStorage 存进度；不许 `alert/confirm/prompt`。
7. 桌面 1440×900 好看，390×844 也能玩。
8. **有随机就支持 `?seed=<数字>`**：牌局、生成物、bot 决策都从它派生。`shoot-stage` 靠它截到同一局。

## 验收口径

- `node scripts/check-game.mjs` 全绿
- `npm test`（有引擎的游戏）全绿
- `node scripts/smoke.mjs` 线上无 404 / 无 console 错误（截图落 `docs/smoke/`）
- 卡片有封面、有「制作笔记 →」，游戏页有「← 游戏厅」

## 参考

- `cards/core.md`：规则卡 / 手感卡 / 验收卡（所有游戏都要）
- `decks/`：按类型的具体卡组
- `references/design.md`：配色、排版、手感、反默认清单
- `references/deploy.md`：部署、回滚、排错
- 现成例子：`games/poker/`、`games/mahjong/`（多文件 + 单测）、`games/bartending/`（纯静态站）

## 边界

- 不接后端、不接模型、不接第三方 API；要联网的游戏不做。
- 单游戏资源 ≤8MB；不进 Git 大文件。
- 不生成赌博、暴力、侵权、收集用户数据的游戏。
- 索引页、配色、字体是共享资产：改 `site/` 前先看 `references/design.md`。

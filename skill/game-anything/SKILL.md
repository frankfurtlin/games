---
name: game-anything
version: 1
author: Frankfurtlin (lead)
license: MIT
description: 用一句话做一个小游戏并上线到 frankfurtlin.top/game/。当用户说“做个游戏 / 再来一个 / 把这个变成游戏 / 更新游戏厅 / 看看游戏”时使用。也用于维护游戏厅（改索引页、重截封面、修某个游戏、重新部署）。
metadata:
  hermes:
    tags: [game, static-site, deploy, frankfurtlin.top, playable]
---

# Game Anything —— 做游戏，然后真的上线

游戏厅：<https://frankfurtlin.top/game/> ｜ 源码：`/root/workspace/games`（git → `frankfurtlin/games`）
部署：tencentOS `root@10.1.12.12:2222` 的 `/srv/www/game/`（nginx 站点 `frankfurtlin.top` 的子目录）

**所有游戏都是纯静态**：没有后端、没有账号、没有网络请求。做完必须真的能在线上打开、玩、验收。

## 一句话流程

```bash
# 1 设计 → 2 写码 → 3 自检 → 4 预览截图 → 5 部署 → 6 真机验收 → 7 提交
cd /root/workspace/games
node scripts/check-game.mjs games/<slug>      # 自检
node scripts/build.mjs && node scripts/shoot-cover.mjs <slug>
bash scripts/deploy.sh                        # 构建 + rsync + curl 自检
git add -A && git commit -m "feat(<slug>): …" && git push
```

## 先看清现场

| 事实 | 值 |
|---|---|
| 仓库 | `/root/workspace/games` |
| 线上 | `https://frankfurtlin.top/game/`；每个游戏 `/game/<slug>/` |
| 部署目标 | tencentOS `root@10.1.12.12:2222`，`/srv/www/game/`（rsync 覆盖，**别动 `/srv/www` 其它目录**） |
| 构建 | `scripts/build.mjs`：`games/<slug>/` → `dist/<slug>/`，并生成 `dist/index.html` |
| 封面 | `games/<slug>/cover.jpg`（`shoot-cover.mjs` 自动截，1600×900） |
| 体检 | `scripts/check-game.mjs`（元数据/离线/依赖/语法四类） |
| 站点样式 | `site/assets/index.css`（索引页）、`site/index.template.html` |
| 参考实现 | `games/bartending`（多文件）、`games/poker`、`games/mahjong`（带引擎与单测） |

## 1. 设计：先把"玩什么"写下来

一句话需求 → 五个答案：**核心操作、胜负条件、难度怎么涨、怎么失败、30 秒能不能上手**。
写成 `games/<slug>/meta.json`（模板 `skill/game-anything/templates/meta.json`）：

```json
{
  "slug": "dumpling-catch",
  "title": "接饺子",
  "tagline": "用盘子接住掉下来的饺子",
  "description": "一句话说清玩什么、怎么赢，索引卡片会显示。",
  "tags": ["反应", "休闲"],
  "accent": "#ff8a5c",
  "entry": "index.html",
  "createdAt": "2026-12-10",
  "order": 10,
  "size": "s",
  "coverStart": ".start-btn"
}
```

- `slug` 必须等于目录名，小写字母/数字/连字符；
- `order` 小的排前面（1–9 留给牌桌/麻将/调酒，新游戏从 10 起）；
- `coverStart` 可选：封面截图前先点一下这个选择器（牌桌、麻将这种要先开局才有画面）。

**设计要求**（详细规范见 `references/design.md`）：

- 有真实操作与取舍，不能只是点按钮看结果；
- 有明确的开始、结束、重开；至少两种失败方式或逐步加压；
- 30 秒内能学会，1–3 分钟一局；
- 中文界面，键鼠 + 触摸都能玩。

## 2. 写游戏

**小游戏（默认）**：单文件 `games/<slug>/index.html`（≤120KB、≤450 行），复制 `templates/nano-game.html` 起步。
**大游戏**：多文件（`css/`、`js/`，ES 模块可用），必须带 `tests/` 并在根目录 `npm test` 能跑。

硬约束（`check-game.mjs` 会查，违反就部署失败）：

1. 只引用**本地相对路径**；不许 `http(s)://`、CDN、外链图片/字体（内联 SVG 的 `xmlns` 例外）。
2. 不许 `fetch` / `XMLHttpRequest` / `WebSocket` / `EventSource`。
3. `<html lang="zh`、非空 `<title>`；字体用系统栈：
   `-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif`。
4. 动画用 `requestAnimationFrame`，每帧 delta 夹紧（`Math.min(48, dt)`），切后台回来不瞬移。
5. 必须有 HUD（分数/进度）、结束画面、重开方式；键盘和指针/触摸都要能玩。
6. 不依赖 `localStorage` 存进度（刷新丢进度可以接受）；不许 `alert/confirm/prompt`。
7. 桌面 1440×900 好看，**390×844 也能玩**。

## 3. 自检

```bash
cd /root/workspace/games
node scripts/check-game.mjs games/<slug>            # 多文件
node scripts/check-game.mjs games/<slug> --single   # 只允许一个 HTML
```

它会打印具体问题（带文件和行内脚本序号），**把问题原文交给修的人/自己**，别只回一句"失败了"。

## 4. 预览与封面

```bash
node scripts/build.mjs                      # 生成 dist/
node scripts/shoot-cover.mjs <slug>         # 截封面 → games/<slug>/cover.jpg
# 本地没装 playwright 时：
PLAYWRIGHT_MODULE_DIR=/root/workspace/plugins/dsh-kb/node_modules node scripts/shoot-cover.mjs <slug>
```

封面是卡片的脸面：开始遮罩挡住画面就设置 `coverStart`，画面太空就换个开局参数。

## 5. 部署

```bash
bash scripts/deploy.sh        # 构建 + rsync 到 /srv/www/game/ + curl 每个 URL
SKIP_BUILD=1 bash scripts/deploy.sh   # 只同步
```

脚本会打印每个游戏的 HTTP 状态；不是 200 就是失败，先查 `dist/` 与 nginx 日志（`/var/log/nginx/frankfurtlin.error.log`）。
**不要**改 nginx 配置：`/game/` 就是站点根 `/srv/www` 的子目录，静态文件天然可访问。

## 6. 真机验收（不能省）

用浏览器打开 `https://frankfurtlin.top/game/<slug>/`：

1. 真的开一局，点/按几下，确认分数或状态**变化**；
2. 结束画面出现，能重开；
3. console 没有报错；
4. 缩到 390px 宽还能玩；
5. 回到 `/game/`，确认卡片、封面、标签都正常（改完先强刷）。

有截图/dump 就贴进交付说明。**没真玩过不要说"完成"。**

## 7. 提交

```bash
cd /root/workspace/games
git add -A
git commit -m "feat(<slug>): <一句话>"
git push
```

提交信息一句话说清"加了什么游戏/改了什么"。不要提交 `dist/`（已在 .gitignore）。

## 常见失败

| 现象 | 处理 |
|---|---|
| check-game 报外链 | 图片转 base64 或内联 SVG；字体删掉 |
| 内联脚本语法错 | `node --check` 定位；把内联脚本抽成 `.js` |
| 部署后 404 | `dist/` 里没有该目录：meta.json 的 `slug` 和目录名不一致 |
| 卡片没更新 | 忘记 build；或浏览器缓存（HTML 不缓存，强刷即可） |
| 封面是黑屏/开始遮罩 | 设置 `coverStart`，或先手动开局再截 |
| 线上能打开但点不动 | 用 DevTools 看 console；多半是 `type="module"` 相对路径或脚本报错 |

## 边界

- 不接后端、不接模型、不接第三方 API；要联网的游戏不做。
- 单个游戏资源 ≤ 8MB；不进 Git 大文件。
- 不生成赌博、暴力、侵权、收集用户数据的游戏。
- 游戏厅的索引页、配色、字体是共享资产：改 `site/` 前先看 `references/design.md`，别把整体风格改跑偏。

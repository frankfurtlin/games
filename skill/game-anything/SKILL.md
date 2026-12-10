---
name: game-anything
version: 3
author: Frankfurtlin (lead)
license: MIT
platforms: [linux]
description: 做小游戏并部署到线上游戏厅：一句话生成、验收、上线。
metadata:
  hermes:
    tags: [game, static-site, deploy, frankfurtlin.top, prompt-cards]
    related_skills: [design-styles]
---

# Game Anything —— 做游戏，然后真的上线

游戏厅：<https://frankfurtlin.top/game/> ｜ 源码：`/root/workspace/games`（git → `frankfurtlin/games`）
部署：tencentOS `root@10.1.12.12:2222` 的 `/srv/www/game/`（nginx 站点 `frankfurtlin.top` 的子目录）

**路径基准**：`templates/`、`cards/`、`decks/`、`references/` 相对**本 skill 目录**；`scripts/`、`games/`、`dist/` 相对**仓库根** `/root/workspace/games`。不在仓库里时先 `cd /root/workspace/games`，下面所有命令都假设当前目录是仓库根。

**所有游戏都是纯静态**：没有后端、没有账号、没有网络请求。做完必须真的能在线上打开、玩、验收。

## 先选路

| 情况 | 走法 | 耗时 |
|---|---|---|
| 一句话小游戏（默认） | **快路**：复制 `templates/prompt-fast.md`，替换灵感行，整段发给模型 | 30–60 秒生成 |
| 精品游戏（牌桌、关卡、多文件） | **精品路**：`cards/core.md` + `decks/<类型>.md`，一张卡一轮 | 每轮 10–30 分钟 |

两条路都先读一遍 `references/design.md`（配色、字体、手感、反默认清单）——不读就会做出"通用 AI 风"。

## 快路（一句话生成）

1. `mkdir -p games/<slug>`，按 `templates/meta.json` 写 `meta.json`。
2. 复制 `templates/prompt-fast.md` 整段，把「灵感」一行换成用户原话，发给模型；拿回的 HTML 存成 `games/<slug>/index.html`。
   （`templates/nano-game.html` 是**没有模型时的骨架/兜底**，不是必经步骤；直接用它会覆盖掉生成结果。）
3. 走「四步交付」（单文件游戏加 `--single`），**不要**把 C2（部署）塞进生成 prompt。

## 精品路（多轮）

0. **先建表**：按 `cards/tuning.md` 写 `TUNING`（胜负口径 + 生成/速度/命数），把整张表贴进 `prompts.md` 的「数值口径」。后面每张卡只改表里的行。
1. 定类型：接取 `decks/catch.md`、躲避 `decks/dodge.md`、经营 `decks/manage.md`、解谜 `decks/puzzle.md`；没有合适的就按 `decks/_template.md` 起一套。
2. 按卡顺序推进：一张卡 = 一轮。**每轮只动卡里写的文件/段落**，别顺手重写整份代码；结束画面归属哪张卡，卡组开头已写明。
3. 每轮收尾三件事：`shoot-stage` 截图存 `shots/`、按 `templates/prompts.md` 追加一轮笔记、**把本卡「验收」逐条打勾**（没做到的写成"未验/未做"，别删）。

## 四步交付（每轮都要走）

```bash
cd /root/workspace/games
node scripts/check-game.mjs games/<slug> --strict   # 元数据/外链/依赖/语法/返回链接/seed（结构）
node scripts/seed-check.mjs <slug>                   # seed 行为检查：同 seed 两遍必须同画面
# 单文件小游戏再加 --single；它允许 meta/cover/prompts.md/shots/，只拦额外运行时文件
PLAYWRIGHT_MODULE_DIR=/root/workspace/plugins/dsh-kb/node_modules \
  node scripts/play-check.mjs <slug> --strict        # 新游戏：必须能验赢/输（缺钩子直接失败）
node scripts/build.mjs
PLAYWRIGHT_MODULE_DIR=/root/workspace/plugins/dsh-kb/node_modules \
  node scripts/shoot-cover.mjs <slug>               # 封面（改了画面才重截）
PLAYWRIGHT_MODULE_DIR=/root/workspace/plugins/dsh-kb/node_modules \
  node scripts/shoot-stage.mjs <slug> --stage=<阶段> # 阶段参考图
bash scripts/deploy.sh                              # 构建 + rsync + curl 自检
```

然后**真机验收**：浏览器打开 `https://frankfurtlin.top/game/<slug>/`，开一局、点几下、确认分数/状态变化、console 无报错、390px 宽能玩。没真玩过不要说"完成"。

**还要验需求**：逐条对照用户原话（核心动作 / 赢 / 输）在页面上走一遍。`check-game` 全绿只证明"能跑、没外链"，**证明不了规则实现对了**——模板本身就是一个能过体检的接饺子游戏。

## 不在仓库里时

五个检查/截图脚本（`check-game`、`play-check`、`seed-check`、`shoot-stage`、`shoot-cover`）都接受**绝对目录**，可以在临时目录里迭代；
`build` 与 `deploy` 绑死仓库根（build 会提示"与当前目录无关"），只能在 `/root/workspace/games` 里跑。

## 停止条件

- 快路：**1–2 轮**。生成不达标就重生成一次；仍不达标就降复杂度（砍到 250 行以内），不要连着修十轮。
- 精品路：**3–5 轮**。同一症状修两次没好转 → 停下来，把现象和已试过的写进 `prompts.md`，换卡或问人。
- 用户没要求"更好看/更复杂"时，不要自己加关卡、加音效、加存档。

## 常见失败

| 现象 | 先查什么 | 处理 |
|---|---|---|
| 输出被截断（没有 `</html>` 或 `<script>` 没闭合） | 是不是模型把 token 花在推理上 | 要求压到 250 行以内重生成；`check-game` 会报 `开合数量不一致` |
| 文件超过 120KB / 行数爆掉 | 是不是把整段 CSS 重复写了几遍 | 砍动画与装饰，保玩法 |
| `?seed=` 不生效 | 随机是不是写成了裸 `Math.random()` | 所有玩法随机走 `rng`（见 `prompt-fast.md` 的钩子） |
| check 报外链 | 图片/字体/CDN | 换成内联 SVG 或 CSS 画；字体删掉 |
| 线上能开但点不动 | console 报错、模块路径 | 看 `pageerror`；单文件优先，别用 `type="module"` 内联 |
| 卡片/封面没更新 | build 有没有跑、浏览器缓存 | 强刷；HTML 不设长缓存 |
| 部署后 404 | `dist/` 里有没有该目录 | `meta.json` 的 slug 必须等于目录名 |
| check 全绿但玩法不对 | 体检只查结构，不查规则 | 对照用户原话验赢/输；用 `play-check` 或手动走一遍 |
| check 报"缺少 meta.json"但文件在 | 相对路径基准不对 | 目标路径按**当前目录**解析、回退仓库根；从游戏目录里跑就写 `.` |
| 自觉 seed 接上了但复现不了 | 文本检查只能挡常见错法 | 用 `shoot-stage` 同 seed 跑两次比图；`?debug=1` 下看 `__game.state` 是否一致 |

## 文件落点

```
games/<slug>/
  index.html       入口（小游戏单文件；精品游戏再带 css/ js/）
  meta.json        slug/title/tagline/description/tags/accent/order/createdAt（coverStart 可选）
  cover.jpg        shoot-cover 生成，1600×900
  prompts.md       制作笔记（按 templates/prompts.md 写），构建时渲染成 notes.html
  shots/           shoot-stage 生成，按阶段存；构建时排除，不进部署
  tests/           多文件游戏必须有，根目录 npm test 会跑
```

## 硬约束（check-game --strict 查机器能查的；钩子缺失只警告，play-check --strict 才是门禁）

1. 只引用本地相对路径；不许 `http(s)://`、CDN、外链图片/字体（内联 SVG 的 `xmlns` 例外）。
2. 不许 `fetch` / `XMLHttpRequest` / `WebSocket` / `EventSource`。
3. `<html lang="zh`、非空 `<title>`；系统字体栈。
4. `requestAnimationFrame` + 每帧 dt 夹紧（`Math.min(48, dt)`）。
5. 有 HUD、结束画面、重开方式；键盘和指针/触摸都能玩。
6. 不依赖 localStorage 存进度；不许 `alert/confirm/prompt`。
7. 桌面 1440×900 好看，390×844 也能玩。
8. 有随机就支持 `?seed=<数字>`，玩法随机全部从它派生。
9. 页面里必须有返回游戏厅的链接（`<a class="arcade-back" href="../">← 游戏厅</a>`）。
10. `?debug=1` 时暴露 `window.__game = { state, forceWin(), forceLose() }`，让 `play-check` 能验赢/输（新游戏必须；老游戏缺了只警告）。

## 验收口径

- `node scripts/check-game.mjs --strict` 全绿
- `npm test`（有引擎的游戏）全绿
- `node scripts/seed-check.mjs <slug>` 同 seed 稳定、换 seed 有变化（有随机的游戏）
- `node scripts/smoke.mjs` 线上无 404 / 无 console 错误（截图落 `docs/smoke/`）
- 卡片有封面、有「制作笔记 →」，游戏页有「← 游戏厅」

## 参考

- `templates/prompt-fast.md`：快路的完整生成 prompt（可直接粘）
- `templates/prompts.md`：制作笔记骨架
- `cards/core.md`：规则卡 / 手感卡 / 验收卡
- `cards/tuning.md`：T0 数值表与胜负口径（精品路第 0 轮）
- `decks/`：按类型的具体卡组
- `references/design.md`：配色、排版、手感、反默认清单
- `references/deploy.md`：部署、回滚、排错
- 现成例子：`games/poker/`、`games/mahjong/`（多文件 + 单测）、`games/bartending/`（纯静态站）

## 边界

- 不接后端、不接模型、不接第三方 API；要联网的游戏不做。
- 单游戏资源 ≤8MB；不进 Git 大文件。
- 不生成赌博、暴力、侵权、收集用户数据的游戏。
- 索引页、配色、字体是共享资产：改 `site/` 前先看 `references/design.md`。

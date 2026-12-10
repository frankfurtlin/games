# 法兰克福游戏厅 · Frankfurtlin Arcade

纯前端小游戏合集，构建成静态站点，跑在 <https://frankfurtlin.top/game/>。

![游戏厅](docs/screenshots/arcade.png)

没有后端、没有账号、没有追踪：每个游戏都是可以离线打开的静态页面。

## 目录

```text
games/<slug>/      一个游戏一个目录：index.html + meta.json + js/css + cover.jpg
  prompts.md       制作笔记（每轮目标/步骤/症状/验收），构建时渲染成 notes.html
  shots/           阶段截图（shoot-stage 生成，构建时排除）
  tests/           引擎类游戏的单测（根目录 npm test 会跑）
site/              索引页与制作笔记的模板 + 样式
scripts/
  build.mjs        校验 meta.json、摊平游戏目录、渲染索引页与 notes.html
  check-game.mjs   部署前体检：元数据 / 外链 / 依赖存在性 / 脚本语法
  shoot-cover.mjs  Playwright 截 16:9 封面
  shoot-stage.mjs  固定 seed + 固定视口截「阶段参考图」（也接受任意目录）
  seed-check.mjs   行为级 seed 检查：假时钟跑两遍，同 seed 必须同画面
  play-check.mjs   开局 + forceWin/forceLose，验「赢得掉、输得掉」
  smoke.mjs        真浏览器打开线上每个游戏，抓 console/404，截图落 docs/smoke/
  deploy.sh        build → rsync 到 tencentOS:/srv/www/game/ → curl 自检
skill/game-anything/  「做游戏并上线」的 skill：SKILL.md 选路 + cards/ 通用卡（含 T0 数值表）+ decks/ 类型卡组
docs/               线上截图与 smoke 证据
```

## 加一个游戏

```bash
mkdir -p games/<slug>
# 写 index.html（可复制 skill/game-anything/templates/nano-game.html 起步）
# 写 meta.json（字段见 skill/game-anything/SKILL.md）
node scripts/check-game.mjs games/<slug>
node scripts/build.mjs && node scripts/shoot-cover.mjs <slug>
bash scripts/deploy.sh
```

完整流程与设计规范见 [`skill/game-anything`](skill/game-anything/SKILL.md)。

## 本地预览

```bash
node scripts/build.mjs
python3 -m http.server 8080 -d dist   # 打开 http://127.0.0.1:8080/
```

## 部署

```bash
bash scripts/deploy.sh
```

构建产物 `dist/` 整份 rsync 到 `tencentOS:/srv/www/game/`（站点根是 `/srv/www`），
不需要改 nginx；部署前会把远端上一版备份成 `game.bak/`，回滚方法见
[`skill/game-anything/references/deploy.md`](skill/game-anything/references/deploy.md)。

## 游戏

| 游戏 | 目录 | 说明 |
|---|---|---|
| 德州扑克 · 训练桌 | `games/poker/` | 4 人无限注，本地蒙特卡洛胜率 + 底池赔率 + 三种风格 bot |
| 四川麻将 · 血战到底 | `games/mahjong/` | 定缺/向听/进张全在浏览器算，算法 bot 对打 |
| 微醺星球 | `games/bartending/` | 十二杯 IBA 经典鸡尾酒的图文教学 |

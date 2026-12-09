# 部署与运维

## 事实

| 项 | 值 |
|---|---|
| 站点 | `https://frankfurtlin.top`（nginx 1.20.1，CentOS 7，2029 到期） |
| 站点根 | `/srv/www`（`/etc/nginx/conf.d/frankfurtlin.conf` 的 `root`） |
| 游戏目录 | `/srv/www/game/`（就是本仓库 `dist/` 的内容） |
| 部署机 | `root@10.1.12.12 -p 2222`（fleet 里的 `tencentOS`，公网 203.0.113.30） |
| 证书 | `/etc/nginx/ssl/`，acme.sh 自动续期，不需要管 |
| 日志 | `/var/log/nginx/frankfurtlin.{access,error}.log` |
| 别的站点 | `/srv/www` 下还有 `earth/`、`floorplan/`、`terraria/` **不要动** |

## 一次部署

```bash
cd /root/workspace/games
bash scripts/deploy.sh
```

脚本做四件事：

1. `node scripts/build.mjs`：校验每个 `meta.json`，把 `games/<slug>/` 拷进 `dist/<slug>/`，渲染 `dist/index.html`；
2. 远端把 `game/` 备份成 `game.bak/`（只留一份，回滚用）；
3. `rsync -az --delete dist/ root@…:/srv/www/game/`（`--delete` 只作用于 `/srv/www/game/`）；
4. `curl` 每个游戏与索引页，非 200 就报错退出。

## 回滚

```bash
ssh -p 2222 root@10.1.12.12 '
  rm -rf /srv/www/game.bad && mv /srv/www/game /srv/www/game.bad &&
  mv /srv/www/game.bak /srv/www/game && chmod -R a+rX /srv/www/game'
```

代码层面回滚：`git revert <commit>` 后重新部署（仓库里没有 `dist/`，一切以源码为准）。

## 权限

- `rsync --chmod=D755,F644` 保证 nginx（非 root 用户）能读；
- 如果出现 403：`namei -l /srv/www/game/<slug>/index.html` 逐级看权限，父目录必须 `o+x`；
- 不要用 `chmod -R 777`。

## 缓存

- HTML 不设长缓存：改了立刻生效；
- 图片/JS 走 nginx 默认缓存（无 `expires`），浏览器会缓存几分钟；验收时用强刷（Ctrl/Cmd+Shift+R）。
- 如果以后要加缓存头，在 `frankfurtlin.conf` 里加**只针对 `/game/assets/`** 的 `location`，不要动 `location /`。

## 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| `/game/` 404 | rsync 没跑或目标写错 | `ssh … 'ls /srv/www/game'` |
| 页面 200 但样式全丢 | 资源路径用了 `/css/…` 这种根绝对路径 | 改成相对路径（`css/style.css`） |
| 某个游戏 403 | 权限/父目录 | `namei -l`，`chmod a+rX` |
| 部署后旧游戏还在 | `--delete` 没生效（目标写错） | 确认目标是 `/srv/www/game/` 带尾斜杠 |
| curl 超时 | 本机到公网 DNS/网络 | 先 `curl -I https://frankfurtlin.top/`，再看 nginx 日志 |

## 不要做的事

- 不要改 `/etc/nginx/conf.d/frankfurtlin.conf`（除非要加缓存头，改完 `nginx -t && systemctl reload nginx`）；
- 不要在服务器上 `git clone`：部署只走 rsync，服务器上没有源码；
- 不要把 `dist/` 提交进仓库；
- 不要为了省事把游戏放到 `/srv/www` 根下（会跟 `/earth/` 等站点抢路径）。

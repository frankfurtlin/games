#!/usr/bin/env bash
# 构建并部署到 tencentOS 的 /srv/www/game/。
#
# 站点根是 /srv/www（nginx 的 frankfurtlin.conf），所以 /game/ 只是它的一个子目录：
# 整个 dist/ 覆盖过去即可，不需要动 nginx。
#
#   bash scripts/deploy.sh            # 构建 + 部署 + 验证
#   SKIP_BUILD=1 bash scripts/deploy.sh
#   GAMES_HOST=root@10.1.12.12 GAMES_PORT=2222 bash scripts/deploy.sh
set -euo pipefail

cd "$(dirname "$0")/.."

HOST="${GAMES_HOST:-root@10.1.12.12}"
PORT="${GAMES_PORT:-2222}"
TARGET="${GAMES_TARGET:-/srv/www/game/}"
URL="${GAMES_URL:-https://frankfurtlin.top/game/}"

if [ "${SKIP_BUILD:-0}" != "1" ]; then
  node scripts/build.mjs
fi

echo "→ 备份远端 game/ → game.bak/"
ssh -p "${PORT}" -o BatchMode=yes -o StrictHostKeyChecking=accept-new "${HOST}" \
  'if [ -d /srv/www/game ]; then rm -rf /srv/www/game.bak && cp -a /srv/www/game /srv/www/game.bak; fi' || true

echo "→ rsync dist/  ${HOST}:${TARGET}"
rsync -az --delete --chmod=D755,F644 \
  -e "ssh -p ${PORT} -o BatchMode=yes -o StrictHostKeyChecking=accept-new" \
  dist/ "${HOST}:${TARGET}"

echo "→ 验证 ${URL}"
code=$(curl -s -o /dev/null -w '%{http_code}' -m 10 "$URL" || true)
echo "  /game/            ${code}"
for dir in dist/*/; do
  slug=$(basename "$dir")
  [ -f "${dir}index.html" ] || continue
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 10 "${URL}${slug}/" || true)
  echo "  /game/${slug}/   ${code}"
done

[ "$code" = "200" ] || { echo "✗ 部署后检查失败"; exit 1; }
echo "✓ 完成"

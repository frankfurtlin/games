#!/usr/bin/env node
/**
 * 给每个游戏截一张 16:9 封面，存回游戏目录（games/<slug>/cover.jpg）。
 *
 * 为什么要截而不是画：卡片就是"这游戏长什么样"的预览，真机截图比任何插画都诚实。
 * 约定：meta.json 里可以写 `"coverStart": "<css selector>"`，脚本会点一下再截
 * （牌桌/麻将这类需要"开始一局"才有牌面的游戏用得上）。
 *
 *   node scripts/shoot-cover.mjs            # 全部
 *   node scripts/shoot-cover.mjs poker      # 只重截某一个
 *   node scripts/shoot-cover.mjs /abs/path  # 也可以指向仓库外的游戏目录
 */
import { createServer } from 'node:http'
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(ROOT, 'dist')
const GAMES = join(ROOT, 'games')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
}

async function loadChromium() {
  try {
    return (await import('playwright')).chromium
  } catch {
    const dir = process.env.PLAYWRIGHT_MODULE_DIR || join(ROOT, 'node_modules')
    const require = createRequire(join(dir, 'noop.js'))
    return require('playwright').chromium
  }
}

function serve() {
  const server = createServer(async (req, res) => {
    try {
      const url = decodeURIComponent(String(req.url || '/').split('?')[0])
      let file = join(DIST, url)
      if (url.endsWith('/')) file = join(file, 'index.html')
      const info = await stat(file).catch(() => null)
      if (!info || !info.isFile()) {
        res.writeHead(404)
        res.end('not found')
        return
      }
      res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' })
      createReadStream(file).pipe(res)
    } catch {
      res.writeHead(500)
      res.end('error')
    }
  })
  return new Promise((resolveServer) => {
    server.listen(0, '127.0.0.1', () => resolveServer(server))
  })
}

async function main() {
  const only = process.argv[2]
  const onlyDir = only ? resolve(process.cwd(), only) : ''
  const isDir = Boolean(only) && (await stat(onlyDir).catch(() => null))?.isDirectory()
  const chromium = await loadChromium()
  const server = await serve()
  const port = server.address().port
  const base = `http://127.0.0.1:${port}`

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  const page = await browser.newContext({ viewport: { width: 1600, height: 900 }, locale: 'zh-CN', deviceScaleFactor: 1 }).then((ctx) => ctx.newPage())
  page.on('pageerror', (error) => console.warn(`  ! pageerror: ${error.message.slice(0, 120)}`))

  const entries = isDir
    ? [{ name: onlyDir, dir: onlyDir }]
    : (await readdir(GAMES, { withFileTypes: true }))
        .filter((item) => item.isDirectory())
        .map((entry) => ({ name: entry.name, dir: join(GAMES, entry.name) }))
  let shot = 0
  for (const entry of entries) {
    if (only && !isDir && entry.name !== only) continue
    const metaPath = join(entry.dir, 'meta.json')
    const meta = JSON.parse(await readFile(metaPath, 'utf8').catch(() => '{}'))
    if (!meta.slug) continue
    await page.goto(`${base}/${meta.slug}/`, { waitUntil: 'networkidle', timeout: 30000 }).catch(() => {})
    await page.waitForTimeout(1600)
    if (meta.coverStart) {
      const target = page.locator(meta.coverStart).first()
      await target.click({ timeout: 3000 }).catch(() => {})
      await page.waitForTimeout(1500)
    }
    const jpeg = await page.screenshot({ type: 'jpeg', quality: 84 })
    const out = join(entry.dir, 'cover.jpg')
    await writeFile(out, jpeg)
    shot += 1
    console.log(`✓ ${meta.slug} → cover.jpg (${Math.round(jpeg.length / 1024)} KB)`)
  }

  await browser.close()
  await new Promise((done) => server.close(done))
  console.log(`\n${shot} cover(s) written`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

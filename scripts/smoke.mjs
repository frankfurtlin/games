#!/usr/bin/env node
/**
 * 上线自检：用真浏览器把每个游戏打开一遍，抓 console/pageerror、截图。
 *
 *   node scripts/smoke.mjs                 # 打线上 https://frankfurtlin.top/game/
 *   node scripts/smoke.mjs --local         # 打本地 dist/（起临时静态服务）
 *   node scripts/smoke.mjs --only poker
 *
 * 它不做"会不会玩"的判断（那要人/agent 真的点），只回答：
 *   页面能不能开、有没有 JS 报错、有没有 404、主内容渲染出来没有。
 * 截图直接落 docs/smoke/<slug>.jpg —— 这是每次上线的证据，跟着仓库走。
 */
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { readdir, mkdir, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(ROOT, 'dist')
const SHOTS = join(ROOT, 'docs/smoke')
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.mp3': 'audio/mpeg',
}

const args = process.argv.slice(2)
const local = args.includes('--local')
const onlyIndex = args.indexOf('--only')
const only = onlyIndex === -1 ? '' : args[onlyIndex + 1]

async function loadChromium() {
  try {
    return (await import('playwright')).chromium
  } catch {
    const dir = process.env.PLAYWRIGHT_MODULE_DIR || join(ROOT, 'node_modules')
    return createRequire(join(dir, 'noop.js'))('playwright').chromium
  }
}

function serveDist() {
  const server = createServer(async (req, res) => {
    let url = decodeURIComponent(String(req.url || '/').split('?')[0])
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
  })
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)))
}

async function main() {
  const chromium = await loadChromium()
  await mkdir(SHOTS, { recursive: true })

  let base = process.env.GAMES_URL || 'https://frankfurtlin.top/game/'
  let server = null
  if (local) {
    server = await serveDist()
    base = `http://127.0.0.1:${server.address().port}/`
  }

  const slugs = (await readdir(join(DIST), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !['assets'].includes(entry.name))
    .map((entry) => entry.name)
    .filter((slug) => !only || slug === only)

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  let failed = 0

  for (const slug of slugs) {
    const page = await context.newPage()
    const problems = []
    page.on('pageerror', (error) => problems.push(`pageerror: ${error.message.slice(0, 160)}`))
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(`console: ${message.text().slice(0, 160)}`)
    })
    page.on('response', (response) => {
      if (response.status() >= 400) problems.push(`HTTP ${response.status()} ${response.url().slice(0, 120)}`)
    })
    try {
      await page.goto(`${base}${slug}/`, { waitUntil: 'networkidle', timeout: 30000 })
      await page.waitForTimeout(1500)
      const text = (await page.locator('body').innerText()).trim()
      const hasCanvas = await page.locator('canvas').count()
      const hasButton = await page.locator('button').count()
      if (text.length < 20 && hasCanvas === 0) problems.push('页面几乎是空的（没文字也没 canvas）')
      await page.screenshot({ path: join(SHOTS, `${slug}.jpg`), type: 'jpeg', quality: 80 })
      if (problems.length) {
        failed += 1
        console.log(`✗ ${slug}`)
        for (const problem of problems.slice(0, 4)) console.log(`   - ${problem}`)
      } else {
        console.log(`✓ ${slug}  (${text.length} 字符 · canvas ${hasCanvas} · button ${hasButton})`)
      }
    } catch (error) {
      failed += 1
      console.log(`✗ ${slug} — 打不开：${error.message.slice(0, 120)}`)
    } finally {
      await page.close()
    }
  }

  await browser.close()
  if (server) await new Promise((done) => server.close(done))
  console.log(`\n截图在 ${SHOTS}/（跟仓库一起提交，作为上线证据）`)
  if (failed) {
    console.log(`${failed} 个游戏没通过`)
    process.exit(1)
  }
  console.log('全部通过')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

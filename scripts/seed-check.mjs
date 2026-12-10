#!/usr/bin/env node
/**
 * 行为级 seed 检查：不靠"源码里有没有 seed 字样"，而是**真跑两遍**。
 *
 *   node scripts/seed-check.mjs /abs/path/to/game
 *   node scripts/seed-check.mjs catch --url=https://frankfurtlin.top/game/catch/
 *
 * 原理：
 *   1. 用 addInitScript 把 requestAnimationFrame / performance.now / Date.now 换成假时钟，
 *      每次 tick 固定推进 16.67ms —— 同一 seed 下，两遍必须走到完全相同的帧；
 *   2. `?seed=42` 跑两遍，比较 canvas 像素哈希与 window.__game.state；
 *   3. 再跑一遍 `?seed=43`，说明 seed 到底有没有影响结果。
 *
 * 判定：
 *   FAIL  同 seed 两遍结果不同 —— 随机没接 seed（check-game 的文本检查抓不到这种）
 *   WARN  同 seed 相同、不同 seed 也相同 —— seed 没起作用（可能这个游戏本来没随机）
 *   PASS  同 seed 相同，不同 seed 不同
 *
 * 只适用于 rAF 驱动的游戏；用 setTimeout 推进逻辑的游戏，假时钟管不到。
 */
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(ROOT, 'dist')

const args = process.argv.slice(2)
const target = args.find((arg) => !arg.startsWith('--'))
const urlFlag = args.find((arg) => arg.startsWith('--url='))
const liveUrl = urlFlag ? urlFlag.slice('--url='.length) : ''
const frames = Number((args.find((arg) => arg.startsWith('--frames=')) || '').split('=')[1] || 180)

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2',
}

/** 假时钟：rAF 由 __tick 推进，时间源一起冻结。 */
const FAKE_CLOCK = () => {
  const FRAME = 1000 / 60
  let t = 0
  let nextId = 1
  const queue = new Map()
  performance.now = () => t
  Date.now = () => 1733700000000 + t
  window.requestAnimationFrame = (cb) => {
    const id = nextId++
    queue.set(id, cb)
    return id
  }
  window.cancelAnimationFrame = (id) => queue.delete(id)
  window.__tick = (count = 1) => {
    for (let i = 0; i < count; i += 1) {
      t += FRAME
      const batch = [...queue.values()]
      queue.clear()
      for (const cb of batch) cb(t)
    }
  }
}

function fail(message) {
  console.error(`✗ ${message}`)
  process.exit(1)
}

async function loadChromium() {
  try {
    return (await import('playwright')).chromium
  } catch {
    const dir = process.env.PLAYWRIGHT_MODULE_DIR || join(ROOT, 'node_modules')
    return createRequire(join(dir, 'noop.js'))('playwright').chromium
  }
}

function fileOf(rootDir, urlPath) {
  let rel
  try {
    rel = decodeURIComponent(urlPath)
  } catch {
    return null
  }
  if (rel.includes('\0')) return null
  rel = rel.replace(/^\/+/, '')
  if (rel === '' || rel.endsWith('/')) rel += 'index.html'
  const root = resolve(rootDir)
  const file = resolve(root, rel)
  if (file !== root && !file.startsWith(`${root}/`)) return null
  return file
}

function serve(rootDir) {
  const server = createServer(async (req, res) => {
    const file = fileOf(rootDir, String(req.url || '/').split('?')[0])
    const info = file ? await stat(file).catch(() => null) : null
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
  if (!target && !liveUrl) fail('用法：node scripts/seed-check.mjs <slug|目录> [--url=<线上地址>] [--frames=180]')

  let base
  let server = null
  let sourceDir = ''
  if (liveUrl) {
    base = liveUrl.endsWith('/') ? liveUrl : `${liveUrl}/`
  } else {
    const abs = resolve(process.cwd(), target)
    const fromDist = join(DIST, target)
    if ((await stat(abs).catch(() => null))?.isDirectory()) {
      sourceDir = abs
    } else if ((await stat(join(fromDist, 'index.html')).catch(() => null))?.isFile()) {
      sourceDir = fromDist
    } else {
      fail(`找不到游戏：${target}（既不是目录，也不在 dist/ 里）`)
    }
    server = await serve(sourceDir)
    base = `http://127.0.0.1:${server.address().port}/`
  }

  const html = sourceDir ? await readFile(join(sourceDir, 'index.html'), 'utf8').catch(() => '') : ''
  const jsFiles = sourceDir
    ? (await import('node:fs/promises')).readdir
      ? await listJs(sourceDir)
      : []
    : []
  const sourceText = [html, ...jsFiles].join('\n')
  const usesRandom = /\bMath\.random\b/.test(sourceText)

  const chromium = await loadChromium()
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })

  async function run(seed) {
    const context = await browser.newContext({ viewport: { width: 960, height: 640 }, locale: 'zh-CN' })
    await context.addInitScript(FAKE_CLOCK)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(`${base}?seed=${seed}&debug=1`, { waitUntil: 'networkidle', timeout: 30000 })
    await page
      .locator('#start, button:has-text("开始"), button:has-text("开始游戏")')
      .first()
      .click({ timeout: 2000 })
      .catch(() => {})
    await page.evaluate((count) => window.__tick(count), frames).catch(() => {})
    const snapshot = await page
      .evaluate(() => {
        const canvas = document.querySelector('canvas')
        const pixels = canvas ? canvas.toDataURL('image/png') : ''
        const state = window.__game && window.__game.state ? JSON.stringify(window.__game.state) : ''
        return { pixels, state }
      })
      .catch(() => ({ pixels: '', state: '' }))
    await context.close()
    const hash = createHash('sha256')
      .update(`${snapshot.pixels}|${snapshot.state}`)
      .digest('hex')
      .slice(0, 16)
    return { hash, errors, hasCanvas: Boolean(snapshot.pixels), hasState: Boolean(snapshot.state) }
  }

  const a = await run(42)
  const b = await run(42)
  const c = await run(43)
  await browser.close()
  if (server) await new Promise((done) => server.close(done))

  const label = liveUrl || target
  if (!a.hasCanvas && !a.hasState) {
    console.log(`· ${label}  SKIP：既没有 canvas 也没有 window.__game.state，假时钟驱动不了它（多半是 setTimeout 驱动）`)
    return
  }
  const same = a.hash === b.hash
  const differs = a.hash !== c.hash
  console.log(`· ${label}  seed42 #${a.hash} / seed42 #${b.hash} / seed43 #${c.hash}${a.hasCanvas ? '' : '（没有 canvas，只比 state）'}`)
  if (a.errors.length) console.log(`· 页面报错：${a.errors[0].slice(0, 120)}`)

  if (!same) {
    console.log(`✗ ${label}  同 seed 两遍结果不同 —— 随机没接 seed（文本检查骗得过去，这个骗不过）`)
    process.exit(1)
  }
  if (!differs) {
    if (usesRandom) {
      console.log(`! ${label}  同 seed 稳定，但换 seed 结果不变 —— seed 没起作用（源码里有 Math.random，检查它是不是被绕过了）`)
    } else {
      console.log(`✓ ${label}  同 seed 稳定；这个游戏本来没有随机，换 seed 不变属于正常`)
    }
    return
  }
  console.log(`✓ ${label}  同 seed 稳定，换 seed 结果变化 —— seed 生效`)
}

async function listJs(dir) {
  const { readdir } = await import('node:fs/promises')
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await listJs(full)))
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) out.push(await readFile(full, 'utf8'))
  }
  return out
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

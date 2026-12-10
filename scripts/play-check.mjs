#!/usr/bin/env node
/**
 * 玩法自检：证明"赢得掉、输得掉"，而不只是"页面能开"。
 *
 *   node scripts/play-check.mjs poker                  # 打线上 dist 构建
 *   node scripts/play-check.mjs /abs/path/to/game      # 打任意游戏目录
 *   node scripts/play-check.mjs mahjong --url=https://frankfurtlin.top/game/mahjong/
 *   node scripts/play-check.mjs <slug> --strict   # 新游戏：没有调试钩子直接失败
 *
 * 约定：游戏在 `?debug=1` 下暴露 `window.__game = { state, forceWin(), forceLose() }`
 * （nano 模板自带，`templates/prompt-fast.md` 要求生成时带上）。没有这个钩子时，
 * 脚本仍会检查"能开局 + 无报错"，但赢/输会标 SKIP。
 */
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(ROOT, 'dist')

const args = process.argv.slice(2)
const strict = args.includes('--strict')
const target = args.find((arg) => !arg.startsWith('--'))
const urlFlag = args.find((arg) => arg.startsWith('--url='))
const liveUrl = urlFlag ? urlFlag.slice('--url='.length) : ''

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.mp3': 'audio/mpeg',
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

/** rootDir 固定，path 来自 URL（已剥 query），越界返回 null。 */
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
    const urlPath = String(req.url || '/').split('?')[0]
    const file = fileOf(rootDir, urlPath)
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
  if (!target) fail('用法：node scripts/play-check.mjs <slug|目录> [--url=<线上地址>]')

  let base
  let server = null
  if (liveUrl) {
    base = liveUrl.endsWith('/') ? liveUrl : `${liveUrl}/`
  } else {
    const abs = resolve(process.cwd(), target)
    const fromDist = join(DIST, target)
    let rootDir
    let path = ''
    if ((await stat(abs).catch(() => null))?.isDirectory()) {
      rootDir = abs
    } else if ((await stat(join(fromDist, 'index.html')).catch(() => null))?.isFile()) {
      rootDir = fromDist
    } else {
      fail(`找不到游戏：${target}（既不是目录，也不在 dist/ 里；先跑 node scripts/build.mjs）`)
    }
    server = await serve(rootDir)
    base = `http://127.0.0.1:${server.address().port}/`
    void path
  }

  const chromium = await loadChromium()
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  const errors = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message.slice(0, 160)}`))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text().slice(0, 160)}`)
  })

  await page.goto(`${base}?debug=1&seed=42`, { waitUntil: 'networkidle', timeout: 30000 })
  await page.waitForTimeout(500)

  // 开局：常见按钮文案 + 模板的 #start
  const started = await page
    .locator('#start, button:has-text("开始"), button:has-text("开始游戏")')
    .first()
    .click({ timeout: 3000 })
    .then(() => true)
    .catch(() => false)
  await page.waitForTimeout(1200)

  const hooked = await page.evaluate(() => Boolean(window.__game)).catch(() => false)
  const snapshot = await page.evaluate(() => {
    const g = window.__game
    if (!g || !g.state) return null
    const s = g.state
    return { score: s.score, misses: s.misses, playing: s.playing, over: s.over, phase: s.phase, goal: g.goal }
  }).catch(() => null)

  const problems = []
  if (!started) console.log('· 没有开始按钮，按自动开局处理（扑克/麻将这类）')
  if (hooked && !started && snapshot && snapshot.playing !== true) problems.push('自动开局后没有进入进行中状态')
  if (hooked && started && (!snapshot || snapshot.playing !== true)) problems.push('点开始后没有进入进行中状态')
  if (!hooked) {
    console.log('· 没有 window.__game 钩子（?debug=1）')
    if (strict) problems.push('缺少 window.__game 钩子：--strict 要求能验赢/输（静态站用 --url 并去掉 --strict）')
  }

  let win = 'SKIP'
  let lose = 'SKIP'
  if (hooked) {
    win = await page
      .evaluate(() => {
        window.__game.forceWin()
        return { text: document.body.innerText, phase: window.__game.state && window.__game.state.phase }
      })
      .then((out) => (out.phase === 'won' || /赢|获胜|通关/.test(out.text) ? 'PASS' : 'FAIL'))
      .catch(() => 'FAIL')
    // 重开再验输
    await page.waitForTimeout(200)
    await page
      .locator('#start, button:has-text("再来"), button:has-text("重开"), button:has-text("开始")')
      .first()
      .click({ timeout: 2000 })
      .catch(() => {})
    await page.waitForTimeout(300)
    lose = await page
      .evaluate(() => {
        window.__game.forceLose()
        return { text: document.body.innerText, phase: window.__game.state && window.__game.state.phase }
      })
      .then((out) => (out.phase === 'lost' || /输|失败|结束|漏了/.test(out.text) ? 'PASS' : 'FAIL'))
      .catch(() => 'FAIL')
  }

  if (errors.length) problems.push(...errors.slice(0, 3))
  if (win === 'FAIL') problems.push('forceWin 后界面上看不到"赢"的文案')
  if (lose === 'FAIL') problems.push('forceLose 后界面上看不到"输/结束"的文案')

  await browser.close()
  if (server) await new Promise((done) => server.close(done))

  const label = liveUrl || target
  if (problems.length) {
    console.log(`✗ ${label}`)
    for (const problem of problems) console.log(`   - ${problem}`)
    process.exit(1)
  }
  const startLabel = started ? 'PASS' : '自动开局'
  console.log(`✓ ${label}  开局 ${startLabel} · 赢 ${win} · 输 ${lose} · 报错 0`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

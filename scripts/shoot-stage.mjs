#!/usr/bin/env node
/**
 * 阶段截图：给游戏的某一轮改动留一张"参考图"，下一轮把它当输入。
 *
 *   node scripts/shoot-stage.mjs poker --stage=play
 *   node scripts/shoot-stage.mjs mahjong --stage=deal --click='button[data-act="void"]'
 *   node scripts/shoot-stage.mjs catch --stage=over --mobile
 *   node scripts/shoot-stage.mjs /abs/path/to/game --stage=play   # 仓库外的目录也能截
 *
 * 两个关键点：
 *   1. **固定随机数**：用 addInitScript 把 Math.random 换成 mulberry32(seed)，
 *      游戏不用改一行代码也能每次截到同一帧；同一 seed 的两次截图可以直接对比。
 *   2. **固定视口与等待**：默认 1440×900、加载后等 1500ms；`--click` 先点一下再等。
 *      对比两张图必须用**同一个 --wait**：差 10ms 就可能差一帧（游戏按真实时间推进）。
 *
 * 产物：games/<slug>/shots/<stage>.jpg（`--mobile` 时为 <stage>-mobile.jpg）
 * 构建时 shots/ 会被排除，不会进部署产物。
 */
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(ROOT, 'dist')
const GAMES = join(ROOT, 'games')

const args = process.argv.slice(2)
const slug = args.find((arg) => !arg.startsWith('--'))
const flag = (name, fallback) => {
  const hit = args.find((arg) => arg.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const has = (name) => args.includes(`--${name}`)

if (!slug) {
  console.error('用法：node scripts/shoot-stage.mjs <slug> --stage=play [--click=<selector>] [--mobile] [--seed=42] [--wait=1500]')
  process.exit(1)
}

const stage = flag('stage', 'play')
const seed = Number(flag('seed', '42')) >>> 0
const wait = Number(flag('wait', '1500'))
const clickSelector = flag('click', '')
const mobile = has('mobile')
const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.mp3': 'audio/mpeg',
}

async function loadChromium() {
  try {
    return (await import('playwright')).chromium
  } catch {
    const dir = process.env.PLAYWRIGHT_MODULE_DIR || join(ROOT, 'node_modules')
    return createRequire(join(dir, 'noop.js'))('playwright').chromium
  }
}

function serveDir(rootDir) {
  const server = createServer(async (req, res) => {
    let url = decodeURIComponent(String(req.url || '/').split('?')[0])
    let file = join(rootDir, url)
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

/** 确定性伪随机：同一个 seed 每次序列一致（mulberry32）。 */
const SEED_SCRIPT = (value) => {
  let a = value >>> 0
  Math.random = function random() {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  // 让游戏自己也能读到 seed（可选）
  try {
    const params = new URLSearchParams(location.search)
    if (!params.has('seed')) {
      params.set('seed', String(value))
      history.replaceState(null, '', `${location.pathname}?${params}${location.hash}`)
    }
  } catch (error) {
    /* file:// 等场景忽略 */
  }
}

async function main() {
  // 目标可以是 slug（打 dist/），也可以是任意目录（打那个目录，用于仓库外的迭代）。
  const abs = resolve(process.cwd(), slug)
  let rootDir = join(DIST, slug)
  let outDir = join(GAMES, slug, 'shots')
  const fromDist = await stat(join(rootDir, 'index.html')).catch(() => null)
  const fromDir = (await stat(abs).catch(() => null))?.isDirectory()
    ? await stat(join(abs, 'index.html')).catch(() => null)
    : null
  if (fromDir) {
    rootDir = abs
    outDir = join(abs, 'shots')
  } else if (!fromDist) {
    console.error(`✗ 既不是目录（带 index.html），也不在 dist/ 里：${slug}`)
    console.error('  先在仓库里 node scripts/build.mjs，或把游戏目录的路径传进来')
    process.exit(1)
  }

  const chromium = await loadChromium()
  const server = await serveDir(rootDir)
  const base = `http://127.0.0.1:${server.address().port}`
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  const context = await browser.newContext({ viewport, locale: 'zh-CN', deviceScaleFactor: mobile ? 2 : 1 })
  await context.addInitScript(SEED_SCRIPT, seed)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))

  await page.goto(`${base}/${slug}/?seed=${seed}`, { waitUntil: 'networkidle', timeout: 30000 })
  await page.waitForTimeout(wait)
  if (clickSelector) {
    await page.locator(clickSelector).first().click({ timeout: 5000 }).catch((error) => {
      console.warn(`! 点击 ${clickSelector} 失败：${error.message.slice(0, 100)}`)
    })
    await page.waitForTimeout(1200)
  }

  const dir = outDir
  await mkdir(dir, { recursive: true })
  const file = join(dir, `${stage}${mobile ? '-mobile' : ''}.jpg`)
  await page.screenshot({ path: file, type: 'jpeg', quality: 82 })

  await browser.close()
  await new Promise((done) => server.close(done))

  console.log(`✓ ${slug} · ${stage}${mobile ? ' (mobile)' : ''} → ${file.replace(`${ROOT}/`, '')}`)
  if (errors.length) {
    console.warn(`! 页面报错 ${errors.length} 条：${errors[0].slice(0, 120)}`)
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

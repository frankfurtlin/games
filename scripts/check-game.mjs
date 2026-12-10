#!/usr/bin/env node
/**
 * 游戏体检：在部署之前回答一个问题 —— 这个游戏能不能安全地放进静态站？
 *
 *   node scripts/check-game.mjs games/<slug>      # 单个
 *   node scripts/check-game.mjs                   # 全部
 *   node scripts/check-game.mjs games/x --single   # 只允许单文件（给"一句话生成"的小游戏）
 *   node scripts/check-game.mjs games/x --strict   # 额外检查：有随机必须支持 ?seed=（新游戏用）
 *
 * 检查分四类：
 *   1. 元数据：meta.json 字段齐全、slug 与目录一致；
 *   2. 离线：不许出现任何 http(s) 外链（内联 SVG 的 xmlns 例外）；
 *   3. 依赖：页面引用的本地 css/js/图片必须真的存在；
 *   4. 语法：内联脚本与本地 js 文件都要能被 V8 解析。
 *
 * 退出码 1 表示有问题，可以直接喂给"让 AI 修"的回合。
 */
import { readFile, readdir, stat } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ALLOWED_URLS = [
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xlink',
  'https://www.w3.org/2000/svg',
]
const REQUIRED_META = ['slug', 'title', 'tagline', 'description', 'tags', 'accent', 'entry', 'createdAt']

const args = process.argv.slice(2)
const single = args.includes('--single')
const strict = args.includes('--strict')
const wantsHelp = args.includes('--help') || args.includes('-h')
const targets = args.filter((arg) => !arg.startsWith('-'))

if (wantsHelp) {
  console.log(`用法：
  node scripts/check-game.mjs                     # 体检 games/ 下全部
  node scripts/check-game.mjs games/<slug>         # 体检一个（相对仓库根）
  node scripts/check-game.mjs ./games/<slug>       # 也可以从仓库根用相对路径
  node scripts/check-game.mjs /abs/path --single   # 单文件游戏（允许 meta/cover/prompts/shots）
  node scripts/check-game.mjs games/<slug> --strict # 新游戏：额外查 ?seed= 支持

目标路径先按当前目录解析，找不到再按仓库根解析。`)
  process.exit(0)
}

async function walk(dir) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await walk(full)))
    else out.push(full)
  }
  return out
}

function stripAllowedUrls(text) {
  let out = text
  for (const url of ALLOWED_URLS) out = out.split(url).join('')
  return out
}

/**
 * 注释里的 URL 不会发请求（比如 vendored 库的版权头），扫描前先去掉：
 * 块注释 + 整行 `//` 注释 + HTML 注释。行尾注释与字符串里的 URL 仍然会被抓到。
 */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/^\s*\/\/.*$/gm, ' ')
}

async function checkGame(dir) {
  const problems = []
  const warnings = []
  const name = relative(ROOT, dir) || dir
  const metaPath = join(dir, 'meta.json')
  let meta = null
  if (!existsSync(metaPath)) {
    problems.push('缺少 meta.json')
  } else {
    try {
      meta = JSON.parse(await readFile(metaPath, 'utf8'))
      for (const key of REQUIRED_META) {
        if (meta[key] === undefined || meta[key] === '' || (Array.isArray(meta[key]) && meta[key].length === 0)) {
          problems.push(`meta.json 缺少 ${key}`)
        }
      }
      if (meta.slug && meta.slug !== dir.split('/').pop()) problems.push(`meta.slug (${meta.slug}) 与目录名不一致`)
      if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(meta.slug || '')) problems.push('meta.slug 只能用小写字母/数字/连字符')
    } catch (error) {
      problems.push(`meta.json 不是合法 JSON：${error.message}`)
    }
  }

  const indexPath = join(dir, 'index.html')
  if (!existsSync(indexPath)) return problems.concat('缺少 index.html')

  const files = await walk(dir)
  const html = await readFile(indexPath, 'utf8')
  const textFiles = await Promise.all(
    files.filter((file) => ['.js', '.mjs', '.css'].includes(extname(file).toLowerCase())).map((file) => readFile(file, 'utf8')),
  )
  const allText = [html, ...textFiles].join('\n')
  const totalBytes = (await Promise.all(files.map((file) => stat(file).then((info) => info.size)))).reduce((a, b) => a + b, 0)

  if (single) {
    // 单文件模式约束的是"运行时资源"：meta/封面/制作笔记/阶段截图都不算。
    const companion = (rel) =>
      ['index.html', 'meta.json', 'prompts.md', 'README.md', 'cover.jpg', 'cover.webp', 'cover.png'].includes(rel) ||
      rel.startsWith('shots/')
    const extra = files.map((file) => relative(dir, file)).filter((rel) => !companion(rel))
    if (extra.length) problems.push(`--single 模式只允许一个 HTML，发现了额外运行时文件：${extra.slice(0, 3).join(', ')}`)
    if (Buffer.byteLength(html) > 200 * 1024) problems.push(`单文件超过 200KB（${Math.round(Buffer.byteLength(html) / 1024)}KB）`)
  }
  if (totalBytes > 8 * 1024 * 1024) problems.push(`整个目录超过 8MB（${(totalBytes / 1048576).toFixed(1)}MB）`)

  if (!/<title>[^<]{2,}<\/title>/i.test(html)) problems.push('index.html 缺少非空 <title>')
  if (!/<html[^>]+lang=["']zh/i.test(html)) problems.push('<html lang> 应该以 zh 开头')
  if (!/href=["']\.\.\/?["']/.test(html)) {
    problems.push('缺少返回游戏厅的链接（<a class="arcade-back" href="../">← 游戏厅</a>）')
  }
  if (!(meta && meta.staticSite) && !existsSync(join(dir, 'prompts.md'))) {
    warnings.push('没有 prompts.md：制作笔记是交付物之一（按 templates/prompts.md 写，构建会渲染成 notes.html）')
  }
  const exemptFromStrict = Boolean(meta && (meta.staticSite || meta.decorativeRandom))
  if (strict && !exemptFromStrict) {
    // 去注释再判：靠注释里写一句 "seed" 骗过检查不算。
    const code = stripComments(allText)
    const usesRandom = /\bMath\.random\b/.test(code)
    const readsSeed = /(URLSearchParams|location\.search)[^;]{0,160}seed/i.test(code)
    const seededRng = /mulberry32|makeRng|seedRandom|seededRng/i.test(code)
    if (usesRandom && !(readsSeed && seededRng)) {
      problems.push('用了 Math.random 但没有「读 ?seed= + seeded rng」的组合 —— shoot-stage 无法复现同一局')
    }
    if (!/__game/.test(code)) {
      warnings.push('没有 ?debug=1 的 window.__game 钩子：play-check 验不了赢/输（新游戏必须补）')
    }
  }

  // ---- 离线检查：HTML / CSS / JS 都不许指向外网
  const scan = [[indexPath, html]]
  for (const file of files) {
    const ext = extname(file).toLowerCase()
    if (ext === '.css' || ext === '.js' || ext === '.mjs') scan.push([file, await readFile(file, 'utf8')])
  }
  for (const [file, text] of scan) {
    const cleaned = stripAllowedUrls(stripComments(text))
    const url = cleaned.match(/(?:https?:)?\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}/i)
    if (url) problems.push(`${relative(ROOT, file)} 里有外链：${url[0]}`)
    if (/\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b/.test(cleaned)) {
      problems.push(`${relative(ROOT, file)} 用了联网 API（fetch/XHR/WebSocket/EventSource）`)
    }
    if (/<link[^>]+href=["']https?:/i.test(cleaned)) problems.push(`${relative(ROOT, file)} 引用了外部样式`)
  }

  // ---- 本地依赖存在性
  const refs = new Set()
  for (const match of html.matchAll(/(?:src|href)=["']([^"']+)["']/gi)) {
    const ref = match[1]
    if (/^(data:|#|mailto:|javascript:|\/\/)/i.test(ref)) continue
    if (/^https?:/i.test(ref)) continue
    refs.add(ref)
  }
  const ASSET_EXT = /\.(css|js|mjs|png|jpe?g|webp|gif|svg|woff2?|ttf|mp3|mp4|webm|json)$/i
  for (const ref of refs) {
    // 页面之间的跳转（`../`、`/foo/`）不是资源引用，不在这里校验存在性。
    if (ref.startsWith('..') || ref.startsWith('/')) continue
    if (!ASSET_EXT.test(ref.split('?')[0])) continue
    const target = resolve(dir, ref.split('?')[0].split('#')[0])
    if (!target.startsWith(resolve(dir))) {
      problems.push(`引用越界：${ref}`)
      continue
    }
    if (!existsSync(target)) problems.push(`引用的文件不存在：${ref}`)
  }

  // ---- 语法：内联脚本 + 本地 js
  const inline = [...html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  let index = 0
  for (const match of inline) {
    const attrs = match[1] || ''
    if (/\bsrc\s*=/.test(attrs)) continue
    // 内联模块脚本没法用 vm.Script 解析，按"请改成经典脚本"处理；外链模块脚本允许。
    if (/type=["']?module/i.test(attrs)) {
      problems.push('内联 <script type="module"> 请改成经典脚本（或抽成 .js 文件外链）')
      continue
    }
    const code = match[2] || ''
    if (!code.trim()) continue
    index += 1
    try {
      new vm.Script(code, { filename: `${name}/index.html#script${index}` })
    } catch (error) {
      problems.push(`内联脚本语法错误（第 ${index} 段）：${error.message}`)
    }
  }
  for (const file of files) {
    if (!['.js', '.mjs'].includes(extname(file).toLowerCase())) continue
    // 用 node --check 而不是 vm.Script：它同时认经典脚本和 ES 模块（按 package type）。
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
    if (result.status !== 0) {
      const message = String(result.stderr || '').split('\n').filter(Boolean).slice(-3).join(' ').slice(0, 300)
      problems.push(`${relative(ROOT, file)} 语法错误：${message}`)
    }
  }

  return { problems, warnings }
}

async function main() {
  const dirs = []
  if (targets.length) {
    for (const target of targets) {
      const fromCwd = resolve(process.cwd(), target)
      const fromRoot = resolve(ROOT, target)
      const picked = existsSync(fromCwd) ? fromCwd : fromRoot
      if (!existsSync(picked)) {
        console.error(`✗ 目录不存在：${target}（也试过 ${fromRoot}）`)
        process.exit(1)
      }
      dirs.push(picked)
    }
  } else {
    const gamesDir = join(ROOT, 'games')
    for (const entry of await readdir(gamesDir, { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(join(gamesDir, entry.name))
    }
  }

  let failed = 0
  for (const dir of dirs) {
    const { problems, warnings } = await checkGame(dir)
    const label = relative(ROOT, dir)
    if (problems.length === 0) {
      console.log(`✓ ${label}`)
      for (const warning of warnings) console.log(`   ! ${warning}`)
      continue
    }
    failed += 1
    console.log(`✗ ${label}`)
    for (const problem of problems) console.log(`   - ${problem}`)
    for (const warning of warnings) console.log(`   ! ${warning}`)
  }
  if (failed) {
    console.log(`\n${failed} 个游戏没通过体检`)
    process.exit(1)
  }
  console.log('\n全部通过')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

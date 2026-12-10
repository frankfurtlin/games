#!/usr/bin/env node
/**
 * 构建：games/<slug>/ → dist/<slug>/，再渲染 dist/index.html。
 *
 * 产物是**纯静态**目录，整份 rsync 到 tencentOS:/srv/www/game/ 即可，不需要 nginx 规则。
 * 构建严格校验 meta.json，缺字段直接失败——索引页的卡片、标签、封面都靠它。
 */
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderMarkdown, escapeHtml as escapeMd } from './lib/markdown.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const GAMES_DIR = join(ROOT, 'games')
const DIST = join(ROOT, 'dist')
const SITE = join(ROOT, 'site')

const REQUIRED = ['slug', 'title', 'tagline', 'description', 'tags', 'accent', 'entry', 'createdAt']
const SKIP_IN_GAME = new Set(['meta.json', 'README.md', 'HANDOFF.md', 'package.json', 'node_modules', 'tests', 'shots', '.git'])

function fail(message) {
  console.error(`✗ ${message}`)
  process.exit(1)
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 找封面：cover.jpg / cover.webp / cover.png，返回相对路径或 null。 */
function findCover(slug) {
  for (const name of ['cover.jpg', 'cover.webp', 'cover.png', 'cover.jpeg']) {
    if (existsSync(join(GAMES_DIR, slug, name))) return `${slug}/${name}`
  }
  return null
}

async function loadGames() {
  let entries
  try {
    entries = await readdir(GAMES_DIR, { withFileTypes: true })
  } catch {
    fail(`没有 games/ 目录：${GAMES_DIR}`)
  }
  const games = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const metaPath = join(GAMES_DIR, entry.name, 'meta.json')
    if (!existsSync(metaPath)) {
      console.warn(`! 跳过 ${entry.name}：没有 meta.json`)
      continue
    }
    let meta
    try {
      meta = JSON.parse(await readFile(metaPath, 'utf8'))
    } catch (error) {
      fail(`${entry.name}/meta.json 不是合法 JSON：${error.message}`)
    }
    for (const key of REQUIRED) {
      if (meta[key] === undefined || meta[key] === null || meta[key] === '') {
        fail(`${entry.name}/meta.json 缺少字段 ${key}`)
      }
    }
    if (meta.slug !== entry.name) fail(`${entry.name}/meta.json 的 slug 必须等于目录名（现在是 ${meta.slug}）`)
    if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(meta.slug)) fail(`${entry.name}: slug 只能是小写字母/数字/连字符`)
    if (!Array.isArray(meta.tags) || meta.tags.length === 0) fail(`${entry.name}: tags 必须是非空数组`)
    const entryFile = join(GAMES_DIR, meta.slug, meta.entry)
    if (!existsSync(entryFile)) fail(`${entry.name}: 入口文件不存在（${meta.entry}）`)
    const info = await stat(entryFile)
    const cover = findCover(meta.slug)
    const promptsPath = join(GAMES_DIR, meta.slug, 'prompts.md')
    const hasNotes = existsSync(promptsPath)
    games.push({
      ...meta,
      order: Number.isFinite(meta.order) ? meta.order : 99,
      cover,
      notes: hasNotes,
      notesPath: hasNotes ? promptsPath : null,
      bytes: info.size,
    })
  }
  if (games.length === 0) fail('games/ 里一个游戏都没有')
  // 索引顺序：显式 order 小的在前，其次新加的在前。
  games.sort((a, b) => a.order - b.order || String(b.createdAt).localeCompare(String(a.createdAt)))
  return games
}

function renderCard(game) {
  const coverStyle = game.cover
    ? `background-image:url('${escapeHtml(game.cover)}')`
    : `background-image:linear-gradient(135deg, ${escapeHtml(game.accent)}33, ${escapeHtml(game.accent)}0d)`
  const tags = game.tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('')
  const notes = game.notes
    ? `          <a class="notes-link" href="./${escapeHtml(game.slug)}/notes.html">制作笔记 →</a>`
    : ''
  return `      <article class="card${game.cover ? '' : ' no-cover'}" data-tags="${escapeHtml(game.tags.join(' '))}">
        <a class="card-main" href="./${escapeHtml(game.slug)}/">
          <div class="cover" style="${coverStyle}"><span class="cover-title">${escapeHtml(game.title)}</span></div>
          <div class="card-body">
            <div class="card-head"><h3>${escapeHtml(game.title)}</h3><span class="play">开始 →</span></div>
            <p class="card-tagline">${escapeHtml(game.tagline)}</p>
          </div>
        </a>
        <div class="card-foot">
          <div class="tags">${tags}</div>
${notes}
        </div>
      </article>`
}

function renderFeatured(game) {
  const coverStyle = game.cover
    ? `background-image:url('${escapeHtml(game.cover)}')`
    : `background-image:linear-gradient(135deg, ${escapeHtml(game.accent)}44, ${escapeHtml(game.accent)}0f)`
  return `    <a class="hero-feature" href="./${escapeHtml(game.slug)}/">
      <div class="hero-cover${game.cover ? '' : ' no-cover'}" style="${coverStyle}"><span class="cover-title">${escapeHtml(game.title)}</span></div>
      <div class="hero-meta">
        <span class="badge">最新上架</span>
        <h2>${escapeHtml(game.title)}</h2>
        <p>${escapeHtml(game.tagline)}</p>
        <span class="hero-play">开始游戏 <span aria-hidden="true">→</span></span>
      </div>
    </a>`
}

async function main() {
  if (resolve(process.cwd()) !== ROOT) {
    console.warn(`! build 永远构建仓库 ${ROOT}，与当前目录无关（当前 ${process.cwd()}）`)
  }
  const games = await loadGames()
  await rm(DIST, { recursive: true, force: true })
  await mkdir(DIST, { recursive: true })

  for (const game of games) {
    const from = join(GAMES_DIR, game.slug)
    const to = join(DIST, game.slug)
    await cp(from, to, {
      recursive: true,
      filter: (source) => {
        const name = source.slice(from.length).replace(/^[/\\]/, '').split(/[/\\]/)[0]
        return !SKIP_IN_GAME.has(name)
      },
    })
    if (game.notesPath) {
      // 首行 `# 标题` 和页面自带的 h1 重复，渲染前去掉。
      const markdown = (await readFile(game.notesPath, 'utf8')).replace(/^\s*#\s+.*\n/, '')
      const template = await readFile(join(SITE, 'notes.template.html'), 'utf8')
      const notesHtml = template
        .replaceAll('{{TITLE}}', escapeMd(game.title))
        .replaceAll('{{TAGLINE}}', escapeMd(game.tagline))
        .replaceAll('{{BODY}}', renderMarkdown(markdown))
      await writeFile(join(to, 'notes.html'), notesHtml, 'utf8')
    }
    console.log(`✓ ${game.slug}  →  dist/${game.slug}/${game.notesPath ? ' (+notes.html)' : ''}`)
  }

  await cp(join(SITE, 'assets'), join(DIST, 'assets'), { recursive: true })

  const tags = [...new Set(games.flatMap((game) => game.tags))]
  // 「最新上架」按 createdAt 选，不按 order：order 决定网格顺序，新游戏永远进 hero。
  const featured = [...games].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0]
  const template = await readFile(join(SITE, 'index.template.html'), 'utf8')
  const html = template
    .replaceAll('{{COUNT}}', String(games.length))
    .replaceAll('{{FEATURED_CARD}}', renderFeatured(featured))
    .replaceAll('{{CARDS}}', games.map(renderCard).join('\n'))
    .replaceAll(
      '{{FILTERS}}',
      ['全部', ...tags].map((tag, index) => `<button type="button" class="chip${index === 0 ? ' is-active' : ''}" data-filter="${index === 0 ? '' : escapeHtml(tag)}">${escapeHtml(tag)}</button>`).join(''),
    )
    .replaceAll('{{BUILT_AT}}', new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date()))
  await writeFile(join(DIST, 'index.html'), html, 'utf8')
  console.log(`\n✓ dist/index.html（${games.length} 个游戏）`)
}

main().catch((error) => fail(error && error.stack ? error.stack : String(error)))

/* 牌 —— 川麻只有万/条/筒 3 门 × 1-9，每张 4 副，共 108 张。
 *
 * 移植自 server/app/domains/mahjong/tiles.py。JS 侧统一用 **整数 idx**（0..26）表示牌，
 * 不再包一层对象：手牌算法跑的是 27 长度计数数组，牌对象只会让热循环多一层解引用。
 * 需要给人看 / 传输时用 `tileAt(idx)` 取 { code: "3m", name: "三万" }。
 *
 * 索引约定：idx = SUITS.index(suit) * 9 + rank - 1
 */
export const SUITS = ['m', 's', 'p']; // 万 / 条 / 筒
export const SUIT_NAMES = { m: '万', s: '条', p: '筒' };
export const CN_NUMBERS = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
export const N_KINDS = 27;
export const TILES_PER_KIND = 4;

const _tileCache = [];

/** idx → 不可变牌对象（code 给机器看，name 给人看）。 */
export function tileAt(idx) {
  let t = _tileCache[idx];
  if (t === undefined) {
    const k = Math.floor(idx / 9);
    const suit = SUITS[k];
    const rank = (idx % 9) + 1;
    t = Object.freeze({
      idx,
      suit,
      rank,
      code: `${rank}${suit}`,
      name: `${CN_NUMBERS[rank]}${SUIT_NAMES[suit]}`,
    });
    _tileCache[idx] = t;
  }
  return t;
}

export function nameOf(idx) {
  return tileAt(idx).name;
}

export function suitOf(idx) {
  return SUITS[Math.floor(idx / 9)];
}

export function rankOf(idx) {
  return (idx % 9) + 1;
}

function idxOf(suit, rank, raw) {
  const k = SUITS.indexOf(suit);
  if (k < 0 || !(rank >= 1 && rank <= 9)) throw new Error(`无法解析的牌: ${raw}`);
  return k * 9 + rank - 1;
}

/** `"3m"` / `"m3"` / `"3万"` → idx。 */
export function parse(code) {
  const s = String(code).trim();
  // 汉字读数优先：Python 里 `"3万"` 会被两字符分支吃掉（它没做校验），这里修掉了。
  for (const suit of SUITS) {
    const cn = SUIT_NAMES[suit];
    if (s.length >= 2 && s.endsWith(cn)) return idxOf(suit, Number(s.slice(0, -1)), code);
  }
  if (s.length === 2 && /[0-9]/.test(s[0])) return idxOf(s[1].toLowerCase(), Number(s[0]), code);
  if (s.length === 2) return idxOf(s[0].toLowerCase(), Number(s[1]), code);
  throw new Error(`无法解析的牌: ${code}`);
}

/** `"123m 456s 789p"` / `"123m456s789p"` / 逗号分隔 → idx[]。 */
export function parseMany(text) {
  if (text.includes(',')) {
    return text.replace(/\s/g, '').split(',').filter(Boolean).map(parse);
  }
  const out = [];
  let buf = '';
  for (const ch of text) {
    if (/[0-9]/.test(ch)) buf += ch;
    else if (ch.trim()) {
      for (const d of buf) out.push(parse(`${d}${ch}`));
      buf = '';
    }
  }
  if (buf) throw new Error(`结尾的门牌缺了门名: ${text}`);
  return out;
}

/** 108 张。</br>顺序：万1×4, 万2×4, … 筒9×4。 */
export function makeWall() {
  const w = [];
  for (let s = 0; s < 3; s++) {
    for (let r = 0; r < 9; r++) {
      const idx = s * 9 + r;
      for (let k = 0; k < TILES_PER_KIND; k++) w.push(idx);
    }
  }
  return w;
}

/** idx[] → 27 长度计数数组。 */
export function toCounts(tiles) {
  const c = new Array(N_KINDS).fill(0);
  for (const t of tiles) c[t] += 1;
  return c;
}

/** 某门总共几张（定缺时挑张数最少的那门用）。 */
export function suitTotal(counts, suit) {
  const k = SUITS.indexOf(suit);
  let n = 0;
  for (let i = k * 9; i < k * 9 + 9; i++) n += counts[i];
  return n;
}

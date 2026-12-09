/* 手牌算法 —— **向听数 / 有效进张 / 和牌判定**，1:1 移植自 hand.py。
 *
 * 德扑给的是胜率和底池赔率；麻将对应的"数学真相"是：
 * - **向听数 (shanten)**：离听牌还差几次换牌。0 = 听牌，-1 = 已和。
 * - **有效进张 (ukeire)**：哪些牌能推进向听、牌墙里还剩几张。直接回答"我该打哪张"。
 *
 * 算法：按门拆解 + 记忆化。每门枚举所有 (面子数, 搭子数, 是否有将) 组合，
 * 再跨门合并取最优。27 个牌种、每张 ≤4 副，状态空间很小，缓存一挂就够快。
 *
 * 定缺的处理：把缺门整门按"不能成面子"算（贡献恒为 0 面子 0 搭子 0 将），
 * 但它占着手牌位、要被换掉 —— 标准公式 `8 - 2*面子 - 搭子` 本来就假定手牌是 13/14 张，
 * 缺门牌当孤张处理正好等价于"每次摸打换掉一张"，所以结果是对的。
 */
import { N_KINDS, TILES_PER_KIND, SUITS, suitOf, tileAt } from './tiles.js';

export const MAX_SHANTEN = 8;
export const TENPAI = 0;
export const WIN = -1;

const EMPTY_SHAPES = [0, 0, 0]; // 只有 (0,0,False)

const _shapeCache = new Map();
const _shantenCache = new Map();
const SHANTEN_CACHE_MAX = 200000;

/* ---------- 单门枚举 ---------- */

/**
 * 枚举某门所有可达的 (面子数, 搭子数, 是否含将)，摊平成 [m,p,q, m,p,q, …]。
 *
 * 枚举项：刻子、顺子、将(对子)、搭子(对子/两面/嵌张)、以及"这张不要"。
 * 「这张不要」分支让同一个牌种可以少用几张，覆盖所有拆解方式。
 */
function shapesOf(c9) {
  const key = c9.join('');
  const hit = _shapeCache.get(key);
  if (hit !== undefined) return hit;

  const c = c9.slice();
  const out = new Set();

  const rec = (i, melds, part, pair) => {
    while (i < 9 && c[i] === 0) i += 1;
    if (i >= 9) {
      // 编码：melds*512 + part*16 + pair
      out.add(melds * 512 + part * 16 + (pair ? 1 : 0));
      return;
    }
    // 把这张当孤张（不要）
    c[i] -= 1;
    rec(i, melds, part, pair);
    c[i] += 1;
    // 刻子
    if (c[i] >= 3) {
      c[i] -= 3;
      rec(i, melds + 1, part, pair);
      c[i] += 3;
    }
    // 顺子
    if (i + 2 < 9 && c[i + 1] && c[i + 2]) {
      c[i] -= 1; c[i + 1] -= 1; c[i + 2] -= 1;
      rec(i, melds + 1, part, pair);
      c[i] += 1; c[i + 1] += 1; c[i + 2] += 1;
    }
    // 将（只能有一个）
    if (c[i] >= 2 && !pair) {
      c[i] -= 2;
      rec(i, melds, part, true);
      c[i] += 2;
    }
    // 搭子：对子
    if (c[i] >= 2) {
      c[i] -= 2;
      rec(i, melds, part + 1, pair);
      c[i] += 2;
    }
    // 搭子：两面/边张
    if (i + 1 < 9 && c[i + 1]) {
      c[i] -= 1; c[i + 1] -= 1;
      rec(i, melds, part + 1, pair);
      c[i] += 1; c[i + 1] += 1;
    }
    // 搭子：嵌张
    if (i + 2 < 9 && c[i + 2]) {
      c[i] -= 1; c[i + 2] -= 1;
      rec(i, melds, part + 1, pair);
      c[i] += 1; c[i + 2] += 1;
    }
  };

  rec(0, 0, 0, false);
  const flat = [];
  for (const code of out) flat.push(code >>> 9, (code >>> 4) & 15, code & 1);
  _shapeCache.set(key, flat);
  return flat;
}

/**
 * 七对的"对数" —— **4 张同牌算 2 对**。
 *
 * 川麻的**龙七对**恰恰就是"七对里含一个暗杠"，所以必须 `n >> 1`。
 * 写成 `n >= 2` 会把龙七对漏判成没和。
 */
export function chiitoiPairs(counts) {
  let n = 0;
  for (let i = 0; i < N_KINDS; i++) n += counts[i] >> 1;
  return n;
}

/** 七对向听 = 6 - 对数。 */
export function chiitoiShanten(counts) {
  return 6 - chiitoiPairs(counts);
}

/* ---------- 向听 ---------- */

function shantenUncached(counts, openMelds, voidSuit, chiitoi) {
  const shapes = [];
  for (let k = 0; k < 3; k++) {
    if (SUITS[k] === voidSuit) shapes.push(EMPTY_SHAPES);
    else shapes.push(shapesOf(counts.slice(k * 9, k * 9 + 9)));
  }

  const A = shapes[0];
  const B = shapes[1];
  const C = shapes[2];
  let best = MAX_SHANTEN;

  for (let a = 0; a < A.length; a += 3) {
    const m1 = A[a], p1 = A[a + 1], q1 = A[a + 2];
    for (let b = 0; b < B.length; b += 3) {
      const m12 = m1 + B[b] + openMelds;
      const p12 = p1 + B[b + 1];
      const q12 = q1 | B[b + 2];
      for (let c = 0; c < C.length; c += 3) {
        const m = m12 + C[c];
        if (m > 4) continue;
        const p = p12 + C[c + 1];
        const q = q12 | C[c + 2];
        const slots = 5 - m; // 4 面子 + 1 将 = 5 组
        const useP = p < slots ? p : slots;
        let d = useP;
        if (q && useP < slots) d += 1;
        let st = 8 - 2 * m - d;
        // 5 组都凑满了却没有将，就还得多换一步
        if (m + d === 5 && !q) st += 1;
        if (st < best) best = st;
      }
    }
  }

  if (chiitoi && openMelds === 0) {
    if (voidSuit !== null) {
      let clean = true;
      for (let i = 0; i < N_KINDS; i++) {
        if (suitOf(i) === voidSuit && counts[i] !== 0) {
          clean = false;
          break;
        }
      }
      if (clean) best = Math.min(best, chiitoiShanten(counts));
    } else {
      best = Math.min(best, chiitoiShanten(counts));
    }
  }
  return best;
}

/**
 * 向听数：-1 已和，0 听牌，n 还差 n 次换牌。
 *
 * @param {number[]} counts 27 长度计数数组
 * @param {number} openMelds 已亮出的面子数（碰/杠各算 1 个）
 * @param {string|null} voidSuit 定缺的那门 —— 整门按僵牌算
 */
export function shanten(counts, openMelds = 0, voidSuit = null, chiitoi = true) {
  if (_shantenCache.size > SHANTEN_CACHE_MAX) _shantenCache.clear();
  const key = `${counts.join('')}|${openMelds}|${voidSuit || '-'}|${chiitoi ? 1 : 0}`;
  const hit = _shantenCache.get(key);
  if (hit !== undefined) return hit;
  const v = shantenUncached(counts, openMelds, voidSuit, chiitoi);
  _shantenCache.set(key, v);
  return v;
}

/** 和牌判定：4 面子 + 1 将，或七对。定缺未打完不算和。 */
export function isWin(counts, openMelds = 0, voidSuit = null) {
  if (voidSuit !== null) {
    for (let i = 0; i < N_KINDS; i++) {
      if (suitOf(i) === voidSuit && counts[i]) return false;
    }
  }
  let total = 3 * openMelds;
  for (let i = 0; i < N_KINDS; i++) total += counts[i];
  if (total !== 14) return false;
  if (shanten(counts, openMelds, voidSuit) === WIN) return true;
  return openMelds === 0 && chiitoiShanten(counts) === WIN;
}

/* ---------- 有效进张 ---------- */

/**
 * 现在这张手牌的有效进张。
 * @returns {[number, Array<{tile: string, idx: number, count: number, shanten: number}>]}
 *          [总枚数, 明细]（沿用 Python 的元组返回，方便逐条对测试向量）
 */
export function ukeire(counts, openMelds = 0, voidSuit = null, left = null) {
  const cur = shanten(counts, openMelds, voidSuit);
  if (cur <= WIN) return [0, []];
  const avail = left === null ? counts.map((n) => TILES_PER_KIND - n) : left;
  let total = 0;
  const detail = [];
  for (let i = 0; i < N_KINDS; i++) {
    if (avail[i] <= 0 || counts[i] >= TILES_PER_KIND) continue;
    if (voidSuit !== null && suitOf(i) === voidSuit) continue; // 缺门牌永远不会推进向听
    const nxt = counts.slice();
    nxt[i] += 1;
    const st = shanten(nxt, openMelds, voidSuit);
    if (st < cur) {
      total += avail[i];
      detail.push({ tile: tileAt(i).code, idx: i, count: avail[i], shanten: st });
    }
  }
  detail.sort((a, b) => a.idx - b.idx);
  return [total, detail];
}

/* ---------- 打哪张 ---------- */

/**
 * 可以打哪些牌（idx 列表）。
 * 川麻**定缺**后必须先打完缺门牌 —— 手里还有缺门牌时不能打别门。
 */
export function legalDiscards(counts, voidSuit = null) {
  const voidIdx = [];
  for (let i = 0; i < N_KINDS; i++) {
    if (counts[i] > 0 && voidSuit !== null && suitOf(i) === voidSuit) voidIdx.push(i);
  }
  if (voidIdx.length) return voidIdx;
  const out = [];
  for (let i = 0; i < N_KINDS; i++) if (counts[i] > 0) out.push(i);
  return out;
}

/**
 * 每张可打的牌都试一遍，给出 (打掉后向听, 进张枚数, 进张明细)，按最优排序。
 *
 * 排序：向听越小越好；同向听则进张越多越好；再同则打孤张（不破坏搭子）。
 */
export function discardAnalysis(counts, openMelds = 0, voidSuit = null, left = null) {
  const baseLeft = left === null ? counts.map((n) => TILES_PER_KIND - n) : left.slice();
  const rows = [];
  for (const d of legalDiscards(counts, voidSuit)) {
    const nxt = counts.slice();
    nxt[d] -= 1;
    const st = shanten(nxt, openMelds, voidSuit);
    // 打掉的这张自己也算回到牌墙里可摸
    const nxtLeft = baseLeft.slice();
    nxtLeft[d] += 1;
    const [n, detail] = ukeire(nxt, openMelds, voidSuit, nxtLeft);
    rows.push({
      discard: tileAt(d).code,
      idx: d,
      shanten: st,
      ukeire: n,
      ukeire_detail: detail,
    });
  }
  rows.sort((a, b) => a.shanten - b.shanten || b.ukeire - a.ukeire || a.idx - b.idx);
  return rows;
}

/** 并列最好的几张（同向听、同进张数）。 */
export function bestDiscards(counts, openMelds = 0, voidSuit = null, left = null) {
  const rows = discardAnalysis(counts, openMelds, voidSuit, left);
  if (!rows.length) return [];
  const top = rows[0];
  return rows.filter((r) => r.shanten === top.shanten && r.ukeire === top.ukeire);
}

/* ---------- 番型 ---------- */

/** 能否拆成 needMelds 个刻子 + 1 个将。 */
export function canAllTriplets(counts, needMelds) {
  const rec = (c, i, melds, pairUsed) => {
    while (i < N_KINDS && c[i] === 0) i += 1;
    if (i >= N_KINDS) return melds === needMelds && pairUsed;
    if (c[i] >= 3) {
      c[i] -= 3;
      const ok = rec(c, i, melds + 1, pairUsed);
      c[i] += 3;
      if (ok) return true;
    }
    if (c[i] >= 2 && !pairUsed) {
      c[i] -= 2;
      const ok = rec(c, i, melds, true);
      c[i] += 2;
      if (ok) return true;
    }
    return false;
  };
  return rec(counts.slice(), 0, 0, false);
}

/**
 * 番型判定（简化）：平胡 / 对对胡 / 清一色 / 七对 / 龙七对 / 金钩钓。
 * 川麻不需要"役"就能和，所以这些是**加番项**而不是和牌门槛。
 */
export function winTypes(counts, openMelds = 0, voidSuit = null, exposedSuits = []) {
  if (!isWin(counts, openMelds, voidSuit)) return [];
  const out = [];
  const suits = new Set();
  for (let i = 0; i < N_KINDS; i++) if (counts[i] > 0) suits.add(suitOf(i));
  for (const s of exposedSuits) suits.add(s);
  if (suits.size === 1) out.push('清一色');
  if (openMelds === 0) {
    if (chiitoiPairs(counts) === 7) {
      out.push(counts.some((n) => n === 4) ? '龙七对' : '七对');
    } else if (canAllTriplets(counts, 4)) {
      out.push('对对胡');
    }
  } else {
    if (canAllTriplets(counts, 4 - openMelds)) out.push('对对胡');
    if (openMelds === 4) out.push('金钩钓');
  }
  if (!out.length) out.push('平胡');
  return out;
}

/* ---------- 给前端看的汇总 ---------- */

/** 决策辅助面板要的一整块数据。 */
export function advise(counts, openMelds = 0, voidSuit = null, left = null) {
  const cur = shanten(counts, openMelds, voidSuit);
  const [n, detail] = ukeire(counts, openMelds, voidSuit, left);
  // discard_analysis 只跑一次：bestDiscards 内部也是它
  const rows = discardAnalysis(counts, openMelds, voidSuit, left);
  const top = rows.length ? rows[0] : null;
  const best = top
    ? rows.filter((r) => r.shanten === top.shanten && r.ukeire === top.ukeire).map((r) => r.discard)
    : [];
  return {
    shanten: cur,
    tenpai: cur === TENPAI,
    ukeire: n,
    ukeire_detail: detail,
    best_discards: best,
    discards: rows,
  };
}

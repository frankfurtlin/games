/**
 * 蒙特卡洛胜率（equity）。
 *
 * 口径照 Python 原实现 equity.py：
 *   - 已知英雄两张底牌 + 公共牌（0/3/4/5 张）；
 *   - 每轮抽样「对手的随机手牌」+「补齐剩余公共牌」，统计胜/平/负；
 *   - 抽样顺序很关键：先抽对手手牌，再从**同一段 Fisher-Yates 前缀**里抽公共牌，
 *     否则公共牌会偏向剩余牌堆的原始顺序（原实现的注释专门强调过这一点）；
 *   - equity = win + 平局份额。单挑时平局份额是 tie/2，与原实现一致；
 *     多路时按 1/(并列人数) 计（原实现一律 tie/2 会把「公共牌成牌」的胜率抬得离谱，
 *     这里做了修正，单挑口径不变，见 HANDOFF.md）。
 *
 * 性能：默认用本文件内置的快速 7 张评估器（与 evaluator.py 的位运算实现同构，
 * 结果与 pokersolver 完全同序，tests/equity.test.mjs 有交叉校验）。
 * 引擎摊牌用 vendored pokersolver，这两套评估器是独立实现，互为对照。
 *
 * 迭代次数：默认 2000 次起，若跑得快（<40ms）自动加到 8000 次；慢设备就停在 2000。
 * 带一个小 LRU 缓存（默认 64 条），同一条街反复渲染时直接命中。
 */

import { makeDeck, rankValue } from './deck.js';

export const EQUITY_BASE_ITERS = 2000;
export const EQUITY_MAX_ITERS = 8000;
const CACHE_LIMIT = 64;

const POW15 = [1, 15, 225, 3375, 50625];
const SUIT_INDEX = { s: 0, h: 1, d: 2, c: 3 };

/** 把 (牌型, 5 个比大小用的点数) 打包成一个可比较的数字。牌型 0..8，点数为 0..14。 */
function pack(cat, a = 0, b = 0, c = 0, d = 0, e = 0) {
  return cat * 759375 + a * POW15[3] + b * POW15[2] + c * POW15[1] + d * 15 + e;
}

function straightHigh(mask) {
  let m = mask;
  if (m & (1 << 14)) m |= 1 << 1; // A 也能当 1（A-2-3-4-5 轮子）
  let run = 0;
  let high = 0;
  for (let r = 1; r <= 14; r += 1) {
    if (m & (1 << r)) {
      run += 1;
      if (run >= 5) high = r;
    } else {
      run = 0;
    }
  }
  return high;
}

function topRanks(mask, n) {
  const out = [];
  for (let r = 14; r >= 2 && out.length < n; r -= 1) {
    if (mask & (1 << r)) out.push(r);
  }
  return out;
}

function topRanksExcl(counts, exclude, n) {
  const out = [];
  for (let r = 14; r >= 2 && out.length < n; r -= 1) {
    if (counts[r] && r !== exclude) out.push(r);
  }
  return out;
}

/**
 * 评估 5~7 张牌，返回可比较的分数（越大越强）。
 * 分类编号与 evaluator.py 一致：0 高牌 / 1 一对 / 2 两对 / 3 三条 / 4 顺子 /
 * 5 同花 / 6 葫芦 / 7 四条 / 8 同花顺。
 */
export function evaluateCards(cards) {
  const counts = new Int8Array(15);
  const smask = [0, 0, 0, 0];
  const scount = [0, 0, 0, 0];
  let rmask = 0;

  for (const code of cards) {
    const r = rankValue(code);
    const s = SUIT_INDEX[code[1]];
    if (s === undefined) throw new Error(`无效牌码: ${code}`);
    counts[r] += 1;
    smask[s] |= 1 << r;
    scount[s] += 1;
    rmask |= 1 << r;
  }

  let flushSuit = -1;
  for (let s = 0; s < 4; s += 1) {
    if (scount[s] >= 5) {
      flushSuit = s;
      break;
    }
  }
  if (flushSuit >= 0) {
    const sf = straightHigh(smask[flushSuit]);
    if (sf) return pack(8, sf);
  }

  const groups = [];
  for (let r = 14; r >= 2; r -= 1) if (counts[r]) groups.push([counts[r], r]);
  groups.sort((x, y) => y[0] - x[0] || y[1] - x[1]);

  const g0 = groups[0];

  if (g0[0] === 4) {
    const kicker = topRanksExcl(counts, g0[1], 1)[0] || 0;
    return pack(7, g0[1], kicker);
  }
  if (g0[0] === 3 && groups[1] && groups[1][0] >= 2) {
    return pack(6, g0[1], groups[1][1]);
  }
  if (flushSuit >= 0) {
    const t = topRanks(smask[flushSuit], 5);
    return pack(5, t[0] || 0, t[1] || 0, t[2] || 0, t[3] || 0, t[4] || 0);
  }
  const sh = straightHigh(rmask);
  if (sh) return pack(4, sh);
  if (g0[0] === 3) {
    const k = topRanksExcl(counts, g0[1], 2);
    return pack(3, g0[1], k[0] || 0, k[1] || 0);
  }
  if (g0[0] === 2 && groups[1] && groups[1][0] === 2) {
    const hi = Math.max(g0[1], groups[1][1]);
    const lo = Math.min(g0[1], groups[1][1]);
    const kicker = topRanksExcl(counts, 0, 5).filter((r) => r !== hi && r !== lo)[0] || 0;
    return pack(2, hi, lo, kicker);
  }
  if (g0[0] === 2) {
    const k = topRanksExcl(counts, g0[1], 3);
    return pack(1, g0[1], k[0] || 0, k[1] || 0, k[2] || 0);
  }
  const t = topRanks(rmask, 5);
  return pack(0, t[0] || 0, t[1] || 0, t[2] || 0, t[3] || 0, t[4] || 0);
}

/** 同花顺/皇家同花顺等展示用牌型名（与 ui 的中文映射一致） */
export const CATEGORY_NAMES = [
  '高牌',
  '一对',
  '两对',
  '三条',
  '顺子',
  '同花',
  '葫芦',
  '四条',
  '同花顺',
];

/** 分数 -> 牌型名（皇家同花顺单独判定） */
export function categoryNameOfScore(score) {
  const cat = Math.floor(score / 759375);
  if (cat === 8) return '同花顺';
  return CATEGORY_NAMES[cat] || '高牌';
}

/**
 * 估算胜率。
 *
 * @param {string[]} hero 两张底牌
 * @param {string[]} board 0/3/4/5 张公共牌
 * @param {object} [opts]
 * @param {number} [opts.iters=2000] 基础抽样次数
 * @param {number} [opts.nOpponents=1] 随机对手数量（多人底池）
 * @param {string[]|null} [opts.villainHole=null] 已知对手底牌（读牌/复盘口径，对应 equity_vs_hand）
 * @param {Function|number} [opts.rng] 随机源，默认 Math.random
 * @param {boolean} [opts.adaptive=false] 是否在跑得快时自动加到 maxIters
 * @param {number} [opts.maxIters=8000] 自适应上限
 * @param {number} [opts.timeBudgetMs=40] 自适应时间预算
 * @returns {{win:number,tie:number,lose:number,iters:number,equity:number}}
 */
export function equity(hero, board, opts = {}) {
  const {
    iters = EQUITY_BASE_ITERS,
    nOpponents = 1,
    villainHole = null,
    rng,
    adaptive = false,
    maxIters = EQUITY_MAX_ITERS,
    timeBudgetMs = 40,
  } = opts;

  if (!Array.isArray(hero) || hero.length !== 2) throw new Error('英雄必须正好两张底牌');
  if (!Array.isArray(board) || board.length > 5) throw new Error('公共牌最多 5 张');
  if (!Number.isInteger(iters) || iters < 1) throw new Error('抽样次数必须是正整数');

  const fixedVillain = villainHole ? villainHole.slice() : null;
  if (fixedVillain) {
    if (fixedVillain.length !== 2) throw new Error('已知对手手牌必须是两张');
    const overlap = fixedVillain.some((c) => hero.includes(c) || board.includes(c));
    if (overlap) throw new Error('对手手牌与已知牌冲突');
  } else if (!Number.isInteger(nOpponents) || nOpponents < 1) {
    throw new Error('对手数量至少 1');
  }

  const random = typeof rng === 'function' ? rng : Math.random;
  const known = hero.concat(board).concat(fixedVillain || []);
  const baseDeck = makeDeck().filter((c) => !known.includes(c));
  const needBoard = 5 - board.length;
  const capacity = Math.floor((baseDeck.length - needBoard) / 2);
  const opponents = fixedVillain ? 1 : Math.min(nOpponents, capacity);
  if (opponents < 1) throw new Error('剩余牌不足以发对手手牌');

  let wins = 0;
  let ties = 0;
  let losses = 0;
  let share = 0;
  let samples = 0;
  const target = adaptive ? Math.max(iters, maxIters) : iters;
  const started = Date.now();

  while (samples < target) {
    const chunk = Math.min(iters, target - samples);
    for (let n = 0; n < chunk; n += 1) {
      const deck = baseDeck.slice();
      let rest = deck.length - 1;

      // 抽对手手牌（与 Python 一样从末尾换牌、缩短可用长度）；已知对手手牌时直接固定
      const villainCards = [];
      let ok = true;
      if (fixedVillain) {
        villainCards.push(fixedVillain);
      } else {
        for (let k = 0; k < opponents; k += 1) {
          if (rest < 1) {
            ok = false;
            break;
          }
          let i = Math.floor(random() * (rest + 1));
          let tmp = deck[i];
          deck[i] = deck[rest];
          deck[rest] = tmp;
          const c1 = deck[rest];
          rest -= 1;

          i = Math.floor(random() * (rest + 1));
          tmp = deck[i];
          deck[i] = deck[rest];
          deck[rest] = tmp;
          const c2 = deck[rest];
          rest -= 1;
          villainCards.push([c1, c2]);
        }
      }
      if (!ok) continue;

      // 补公共牌：必须继续从同一段被打乱的前缀里抽，不能直接取剩余牌堆末尾
      const runBoard = board.slice();
      for (let k = 0; k < needBoard; k += 1) {
        if (rest < 0) break;
        const i = Math.floor(random() * (rest + 1));
        const tmp = deck[i];
        deck[i] = deck[rest];
        deck[rest] = tmp;
        runBoard.push(deck[rest]);
        rest -= 1;
      }
      if (runBoard.length !== 5) continue;

      const heroScore = evaluateCards(hero.concat(runBoard));
      const villainScores = villainCards.map((v) => evaluateCards(v.concat(runBoard)));
      let bestScore = -1;
      for (const s of villainScores) if (s > bestScore) bestScore = s;
      if (heroScore > bestScore) {
        wins += 1;
        share += 1;
      } else if (heroScore === bestScore) {
        let tieCount = 0;
        for (const s of villainScores) if (s === bestScore) tieCount += 1;
        ties += 1;
        share += 1 / (tieCount + 1);
      } else {
        losses += 1;
      }
      samples += 1;
    }

    if (!adaptive) break;
    if (samples >= target) break;
    if (Date.now() - started >= timeBudgetMs) break;
  }

  const total = Math.max(1, samples);
  return {
    win: wins / total,
    tie: ties / total,
    lose: losses / total,
    iters: total,
    equity: share / total,
  };
}

/** 底池赔率：跟注额 / (底池 + 跟注额)。返回「需要多少胜率才值得跟」。 */
export function potOdds(callAmount, potBeforeCall) {
  if (callAmount <= 0) return 0;
  return callAmount / (potBeforeCall + callAmount);
}

/** 跟注 EV = eq*(pot+call) - (1-eq)*call（eq 已含平局份额） */
export function evCall(eq, potBeforeCall, callAmount) {
  return eq * (potBeforeCall + callAmount) - (1 - eq) * callAmount;
}

// ---------- 小缓存 ----------

const cache = new Map();

function cacheKey(hero, board, nOpponents, villainHole) {
  return `${hero.join('')}|${board.join('')}|${nOpponents}|${villainHole ? villainHole.join('') : ''}`;
}

/**
 * 带缓存的胜率估算（UI 每条街刷新时用）。缓存按「底牌 + 公共牌 + 对手数」命中，
 * 与抽样次数无关；默认开启自适应（跑得快就加样到 8000）。
 */
export function cachedEquity(hero, board, opts = {}) {
  const nOpponents = opts.nOpponents ?? 1;
  const key = cacheKey(hero, board, nOpponents, opts.villainHole);
  const hit = cache.get(key);
  if (hit) return hit;
  const result = equity(hero, board, {
    adaptive: true,
    ...opts,
    nOpponents,
  });
  cache.set(key, result);
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
  return result;
}

export function clearEquityCache() {
  cache.clear();
}

export function equityCacheSize() {
  return cache.size;
}

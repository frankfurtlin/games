/* AI 对手 —— 用 **向听数 + 有效进张** 驱动（也就是决策辅助面板用的同一套数学）。
 * 移植自 ai.py。
 *
 * 刻意**不做成纯确定性**：如果 AI 每次都打数学最优的那张，玩家看两圈就能学会它的出牌习惯；
 * 所以同向听、同进张的并列牌之间随机选，另外留了一小部分概率打次优（牺牲一点强度换不可预测）。
 *
 * 取舍上：
 * - 能和就和（川麻没有"不和等自摸"的理由，自摸已经 ×2 了）。
 * - 碰/杠只在**不让向听变差**时才做（碰完还要打一张，所以按碰后的向听比较）。
 * - 打牌一律从 `discardAnalysis` 的最优里挑。
 */
import { discardAnalysis, shanten } from './hand.js';
import { N_KINDS, SUITS, suitOf } from './tiles.js';

/** 打次优牌的概率（换一点强度，换不被读死） */
export const BLUNDER = 0.1;
/** 碰：同向听时的容忍概率 */
export const PONG_BASE = 0.55;
/** 杠：同向听时的容忍概率 */
export const KONG_BASE = 0.75;

const HU = { kind: 'hu', tile: -1, suit: '' };
const PASS = { kind: 'pass', tile: -1, suit: '' };
const disc = (idx) => ({ kind: 'discard', tile: idx, suit: '' });

/** 给 idx 号玩家选一个动作。`options` 来自 `game.legalActions()`。 */
export function choose(game, idx, options, rng = null) {
  const r = rng || game.rng;
  if (!options.length) return { ...PASS };
  const kinds = new Set(options.map((a) => a.kind));

  if (kinds.has('void')) {
    return chooseVoid(game, idx, options.filter((a) => a.kind === 'void'), r);
  }
  if (kinds.has('hu')) return { ...HU }; // 能和就和

  const p = game.players[idx];
  const kong = maybeKong(p, options.filter((a) => a.kind === 'kong'), r);
  if (kong) return kong;
  const pong = maybePong(p, options.filter((a) => a.kind === 'pong'), r);
  if (pong) return pong;

  const discs = options.filter((a) => a.kind === 'discard');
  if (discs.length) return chooseDiscard(game, p, discs, r);
  return { ...PASS };
}

/** 定缺哪门：手里张数最少的那门（并列随机）。 */
export function chooseVoid(game, idx, voids, rng) {
  const p = game.players[idx];
  const counts = {};
  for (const s of SUITS) {
    let n = 0;
    for (let i = 0; i < N_KINDS; i++) if (suitOf(i) === s) n += p.hand[i];
    counts[s] = n;
  }
  const fewest = Math.min(...SUITS.map((s) => counts[s]));
  const best = voids.filter((a) => counts[a.suit] === fewest);
  return rng.choice(best);
}

/** 杠：手牌少 3 张、面子多 1 个，向听不退化就杠（还能多摸一张）。 */
export function maybeKong(p, kongs, rng) {
  if (!kongs.length) return null;
  const cur = shanten(p.hand, p.nMelds, p.void);
  for (const a of kongs) {
    const c = p.hand.slice();
    const n = c[a.tile];
    let delta;
    if (n >= 3) {
      // 暗杠(4 张) / 明杠(3 张)：面子 +1
      c[a.tile] -= n >= 4 ? 4 : 3;
      delta = 1;
    } else {
      // 补杠：碰升级成杠，面子数不变
      c[a.tile] -= 1;
      delta = 0;
    }
    const after = shanten(c, p.nMelds + delta, p.void);
    if (after <= cur && rng.random() < KONG_BASE) return a;
  }
  return null;
}

/** 碰：碰完还要打一张，所以拿"碰后的向听"和当前向听比。 */
export function maybePong(p, pongs, rng) {
  if (!pongs.length) return null;
  const cur = shanten(p.hand, p.nMelds, p.void);
  for (const a of pongs) {
    const c = p.hand.slice();
    c[a.tile] -= 2;
    const after = shanten(c, p.nMelds + 1, p.void);
    if (after < cur) return a; // 明确推进，就碰
    if (after === cur && rng.random() < PONG_BASE) return a;
  }
  return null;
}

/**
 * 从 `discardAnalysis` 的结果里挑一张打。
 * 最优口径：向听最小 → 进张最多。并列时随机（天然的不确定性，不损失强度）；
 * 另外 BLUNDER 概率打次优，避免玩家把 AI 的出牌规律背下来。
 */
export function chooseDiscard(game, p, discs, rng) {
  const rows = discardAnalysis(p.hand, p.nMelds, p.void, game.leftCounts(p.idx));
  const byIdx = new Map(rows.map((r) => [r.idx, r]));
  const allowed = discs.filter((a) => byIdx.has(a.tile));
  if (!allowed.length) return disc(rng.choice(discs).tile);
  const bestSt = Math.min(...allowed.map((a) => byIdx.get(a.tile).shanten));
  const top = allowed.filter((a) => byIdx.get(a.tile).shanten === bestSt);
  if (rng.random() < BLUNDER && rows.length > top.length) {
    // 打一张次优：在同向听之外挑（只在还有余量时）
    const worse = rows.filter((r) => r.shanten > bestSt);
    if (worse.length) {
      const pick = rng.choice(worse);
      if (byIdx.has(pick.idx)) return disc(pick.idx);
    }
  }
  // 并列最优里随机（进张相同、向听相同，强度无损）
  return disc(rng.choice(top).tile);
}

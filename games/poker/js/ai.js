/**
 * 三种风格化对手（逐条移植 Python 原实现 ai.py）。
 *
 * - tight_passive  紧弱：只玩强牌、被动跟注、极少诈唬
 * - loose_aggressive 松凶：宽范围入局、高频加注施压、诈唬频率最高
 * - gto_approx     GTO 近似：跟注阈值 = 底池赔率，加注频率随 equity 单调
 *
 * 每个档位都留了混合策略（强牌慢打 / 弱牌诈唬 / 边缘牌弃），否则「他加注=有牌、
 * 他跟注=弱牌」几手就能被读死。随机源由调用方注入，所以同一 seed 可复现。
 *
 * decide(game, idx, equityFn, opts)：
 *   equityFn(hole, board, { iters, nOpponents }) -> { equity }
 * 决策只依赖外部注入的胜率函数，AI 不直接依赖蒙特卡洛实现。
 */

import { rankValue, suitOf } from './deck.js';
import { Action, PREFLOP } from './engine.js';

export const STYLE_KEYS = ['tight_passive', 'loose_aggressive', 'gto_approx'];

export const STYLES = {
  tight_passive: {
    key: 'tight_passive',
    label: '紧弱',
    short: '紧弱',
    full: '紧弱 (Tight-Passive)',
    desc: '只玩强牌，被动跟注，极少诈唬',
  },
  loose_aggressive: {
    key: 'loose_aggressive',
    label: '松凶',
    short: '松凶',
    full: '松凶 (Loose-Aggressive)',
    desc: '宽范围入局，高频加注施压',
  },
  gto_approx: {
    key: 'gto_approx',
    label: 'GTO 近似',
    short: 'GTO',
    full: 'GTO近似 (Equity/EV)',
    desc: '跟注阈值等于底池赔率，加注随胜率单调',
  },
};

const BROADWAY = new Set([10, 11, 12, 13, 14]);

/** 翻牌前起手强度 0~1（只在 preflop 用，避免每次都跑蒙特卡洛） */
export function holeStrength(hole) {
  const a = rankValue(hole[0]);
  const b = rankValue(hole[1]);
  const pair = a === b;
  const suited = suitOf(hole[0]) === suitOf(hole[1]);
  const high = (a >= 10 && b >= 10) || (BROADWAY.has(a) && BROADWAY.has(b));
  if (pair && a >= 10) return 1.0;
  if (pair) return 0.7;
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  if (suited && hi === 14 && (lo === 13 || lo === 12 || lo === 11)) return 0.95;
  if (high && suited) return 0.75;
  if (high) return 0.55;
  if (suited) return 0.35;
  return 0.2;
}

/** 需要的胜率（底池赔率） */
export function potOddsNeeded(callAmount, pot) {
  if (callAmount <= 0) return 0;
  return callAmount / (pot + callAmount);
}

function canRaise(game, legal) {
  return legal.some((a) => a.kind === 'raise');
}

function raiseTo(game, legal, mode = 'min') {
  const raises = legal.filter((a) => a.kind === 'raise');
  if (!raises.length) return null;
  if (mode === 'min') return Math.min(...raises.map((a) => a.amount));
  return Math.max(...raises.map((a) => a.amount));
}

/** 从合法动作里挑一个匹配的（加注取最接近的目标额，其余取同类型第一个） */
function pickAction(game, legal, kind, amount = 0) {
  if (!legal.length) return new Action('fold');
  if (kind === 'raise') {
    const raises = legal.filter((a) => a.kind === 'raise');
    if (raises.length) {
      const exact = raises.find((a) => a.amount === amount);
      if (exact) return exact;
      let best = raises[0];
      for (const a of raises) {
        if (Math.abs(a.amount - amount) < Math.abs(best.amount - amount)) best = a;
      }
      return best;
    }
  }
  const same = legal.filter((a) => a.kind === kind);
  if (same.length) return same[0];
  return legal[0];
}

/** 决策主入口。style 未知时按 gto_approx 处理（与原实现一致）。 */
export function decide(game, idx, equityFn, opts = {}) {
  const {
    style = 'gto_approx',
    iters = 2000,
    nOpponents = 1,
    rng = null,
    mix = true,
  } = opts;

  const legal = game.legalActions();
  if (!legal.length) return new Action('fold');

  const toCall = game.currentBet - game.streetBet[idx];
  const pot = game.pot;

  let strength;
  if (game.street === PREFLOP) {
    strength = holeStrength(game.holes[idx]);
  } else {
    const eq = equityFn(game.holes[idx], game.board, { iters, nOpponents });
    strength = eq.equity;
  }

  const draw = mix ? (typeof rng === 'function' ? rng() : Math.random()) : null;

  if (style === 'tight_passive') {
    return tightPassive(game, legal, strength, toCall, pot, draw);
  }
  if (style === 'loose_aggressive') {
    return looseAggressive(game, legal, strength, toCall, pot, draw);
  }
  return gtoApprox(game, legal, strength, toCall, pot, draw);
}

function tightPassive(game, legal, strength, toCall, pot, r) {
  const hasRaise = canRaise(game, legal);
  if (toCall <= 0) {
    if (!hasRaise) return pickAction(game, legal, 'check');
    let cut = 0;
    if (strength >= 0.85) cut = 0.75;
    else if (strength >= 0.6) cut = 0.2;
    if (cut && (r === null || r < cut)) {
      return pickAction(game, legal, 'raise', raiseTo(game, legal, 'min'));
    }
    return pickAction(game, legal, 'check');
  }
  if (strength >= 0.9 && hasRaise) {
    if (r === null || r < 0.7) return pickAction(game, legal, 'raise', raiseTo(game, legal, 'min'));
    return pickAction(game, legal, 'call', toCall);
  }
  if (strength >= 0.75) {
    if (hasRaise && (r === null || r < 0.35)) {
      return pickAction(game, legal, 'raise', raiseTo(game, legal, 'min'));
    }
    return pickAction(game, legal, 'call', toCall);
  }
  if (strength >= 0.55) {
    // 边缘牌偶尔直接弃 —— 不让「跟注」等价于「有牌」
    if (r !== null && r < 0.2) return pickAction(game, legal, 'fold');
    return pickAction(game, legal, 'call', toCall);
  }
  if (hasRaise && r !== null && r < 0.03) {
    return pickAction(game, legal, 'raise', raiseTo(game, legal, 'min'));
  }
  return pickAction(game, legal, 'fold');
}

function looseAggressive(game, legal, strength, toCall, pot, r) {
  const needed = potOddsNeeded(toCall, pot);
  const hasRaise = canRaise(game, legal);
  if (toCall <= 0) {
    if (!hasRaise) return pickAction(game, legal, 'check');
    let cut;
    if (strength >= 0.7) cut = 0.85;
    else if (strength >= 0.35) cut = 0.55;
    else cut = 0.25; // 空气也高频下注施压
    if (r === null || r < cut) return pickAction(game, legal, 'raise', raiseTo(game, legal, 'min'));
    return pickAction(game, legal, 'check');
  }
  if (strength >= 0.8) {
    if (hasRaise && (r === null || r < 0.6)) {
      return pickAction(game, legal, 'raise', raiseTo(game, legal, 'min'));
    }
    return pickAction(game, legal, 'call', toCall);
  }
  if (strength >= Math.max(needed - 0.05, 0.5)) {
    if (hasRaise && (r === null || r < 0.5)) {
      return pickAction(game, legal, 'raise', raiseTo(game, legal, 'min'));
    }
    return pickAction(game, legal, 'call', toCall);
  }
  if (strength >= needed - 0.05) {
    const raiseP = 0.3;
    const foldP = strength <= needed + 0.05 ? 0.2 : 0;
    if (hasRaise && r !== null && r < raiseP) {
      return pickAction(game, legal, 'raise', raiseTo(game, legal, 'min'));
    }
    if (r !== null && r >= raiseP && r < raiseP + foldP) return pickAction(game, legal, 'fold');
    if (r === null && hasRaise) return pickAction(game, legal, 'raise', raiseTo(game, legal, 'min'));
    return pickAction(game, legal, 'call', toCall);
  }
  if (hasRaise && (r === null || r < 0.2)) {
    return pickAction(game, legal, 'raise', raiseTo(game, legal, 'min'));
  }
  return pickAction(game, legal, 'fold');
}

function gtoApprox(game, legal, strength, toCall, pot, r) {
  const needed = potOddsNeeded(toCall, pot);
  const hasRaise = canRaise(game, legal);
  if (toCall <= 0) {
    if (!hasRaise) return pickAction(game, legal, 'check');
    let cut;
    if (strength >= 0.75) cut = 0.8;
    else if (strength >= 0.5) cut = 0.5;
    else if (strength >= 0.3) cut = 0.28;
    else cut = 0.15;
    if (r === null || r < cut) return pickAction(game, legal, 'raise', raiseTo(game, legal, 'min'));
    return pickAction(game, legal, 'check');
  }
  if (strength >= 0.85 && hasRaise) {
    // 怪兽牌 25% 慢打 —— 让「跟注」也可能是坚果
    if (r === null || r >= 0.25) return pickAction(game, legal, 'raise', raiseTo(game, legal, 'min'));
    return pickAction(game, legal, 'call', toCall);
  }
  if (strength >= needed) {
    const raiseP = strength >= 0.65 ? 0.55 : 0.25;
    const foldP = strength < needed + 0.1 ? 0.15 : 0;
    if (hasRaise && r !== null && r < raiseP) {
      return pickAction(game, legal, 'raise', raiseTo(game, legal, 'min'));
    }
    if (r !== null && r >= raiseP && r < raiseP + foldP) return pickAction(game, legal, 'fold');
    if (r === null && hasRaise && strength >= 0.65) {
      return pickAction(game, legal, 'raise', raiseTo(game, legal, 'min'));
    }
    return pickAction(game, legal, 'call', toCall);
  }
  if (hasRaise && r !== null && r < 0.12) {
    return pickAction(game, legal, 'raise', raiseTo(game, legal, 'min'));
  }
  return pickAction(game, legal, 'fold');
}

/**
 * 给玩家看的「数学建议」：取 gto_approx 在每个档位上的**众数动作**。
 * 建议必须稳定（每次刷新在跟注/加注之间跳变就没法读），所以不走混合抽样。
 *
 * @returns {{ action:'fold'|'check'|'call'|'raise', label:string, reason:string }}
 */
export function advise(game, idx, equityValue) {
  const eq = equityValue;
  const legal = game.legalActions();
  const toCall = game.currentBet - game.streetBet[idx];
  const needed = potOddsNeeded(toCall, game.pot);
  const can = legal.some((a) => a.kind === 'raise');

  if (toCall <= 0) {
    if (eq >= 0.72 && can) {
      return { action: 'raise', label: '下注', reason: `胜率 ${(eq * 100).toFixed(0)}% 明显领先，价值下注` };
    }
    if (eq >= 0.48) {
      return { action: 'check', label: '过牌', reason: '中等牌力，过牌控池' };
    }
    return { action: 'check', label: '过牌', reason: '牌力不足，过牌看牌更便宜' };
  }
  if (eq >= 0.85 && can) {
    return { action: 'raise', label: '加注', reason: `胜率 ${(eq * 100).toFixed(0)}%，远高于赔率，加注拿价值` };
  }
  if (eq >= needed) {
    if (eq >= 0.65 && can) {
      return { action: 'raise', label: '加注', reason: '胜率高于跟注门槛，加注比被动跟注更赚' };
    }
    return {
      action: 'call',
      label: '跟注',
      reason: `胜率 ${(eq * 100).toFixed(0)}% ≥ 需要的 ${(needed * 100).toFixed(0)}%`,
    };
  }
  return {
    action: 'fold',
    label: '弃牌',
    reason: `胜率 ${(eq * 100).toFixed(0)}% < 需要的 ${(needed * 100).toFixed(0)}%`,
  };
}

/** 每手给每个 bot 随机分配风格（打乱 3 种风格，保证一桌三种都出现） */
export function assignStyles(rng) {
  const pool = STYLE_KEYS.slice();
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }
  return pool;
}

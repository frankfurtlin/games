/**
 * 无限注德州下注状态机（4 人桌；支持 2~N 人与边池）。
 *
 * 行为逐条移植自 Python 原实现 game.py：
 *   - 盲注与行动顺序：N==2 时按钮位就是小盲（翻牌前先动）；N>=3 时按钮左邻小盲、
 *     再左邻大盲，翻牌前从大盲左侧 UTG 开始，翻牌后从小盲开始。
 *   - 下注轮用 pending 集合精确判定，兼容全下与不足额跟注。
 *   - 边池在摊牌时按每人累计贡献逐层剥离（buildPots）。
 *   - 无人能跟的多余下注按「最高注 - 次高注」退还（_refundExcess）。
 *   - 筹码守恒是核心不变量。
 *
 * 牌型比较不在这里实现：构造时注入 evaluator（见 createPokersolverEvaluator），
 * 这样引擎不静态依赖 vendored pokersolver，Node 与浏览器都能用同一个注入点。
 */

import { makeDeck, shuffle } from './deck.js';

export const PREFLOP = 0;
export const FLOP = 1;
export const TURN = 2;
export const RIVER = 3;
export const SHOWDOWN = 4;

export const STREET_NAMES = {
  [PREFLOP]: '翻牌前',
  [FLOP]: '翻牌',
  [TURN]: '转牌',
  [RIVER]: '河牌',
  [SHOWDOWN]: '摊牌',
};

/** 单个动作。amount：call 是实际投入，raise 是「本街加注到」的总额。 */
export class Action {
  constructor(kind, amount = 0, isAllin = false) {
    this.kind = kind;
    this.amount = amount;
    this.isAllin = isAllin;
  }

  get label() {
    if (this.kind === 'raise') {
      return this.isAllin ? `全下 ${this.amount}` : `加注到 ${this.amount}`;
    }
    if (this.kind === 'call') {
      return this.isAllin ? `全下跟注 ${this.amount}` : `跟注 ${this.amount}`;
    }
    if (this.kind === 'check') return '过牌';
    return '弃牌';
  }

  toString() {
    return this.label;
  }
}

/**
 * 按累计投入逐层剥离出主池/边池。
 * 返回 [{ eligible: number[], amount }]，主池在前；入池的玩家若已弃牌则不在 eligible。
 */
export function buildPots(contrib, inHand) {
  const c = contrib.slice();
  const pots = [];
  for (;;) {
    const positive = c.filter((x) => x > 0);
    if (!positive.length) break;
    const level = Math.min(...positive);
    const contributors = [];
    for (let j = 0; j < c.length; j += 1) if (c[j] >= level) contributors.push(j);
    const amount = level * contributors.length;
    for (const j of contributors) c[j] -= level;
    const eligible = contributors.filter((j) => inHand[j]);
    if (eligible.length) pots.push({ eligible, amount });
  }
  return pots;
}

/**
 * 用 pokersolver 的 Hand 类包一个评估器（浏览器传 window.Hand，Node 用 createRequire 读 vendor）。
 * 注意 pokersolver 的 compare 是「输赢方向相反」的：a.compare(b) < 0 表示 a 更大。
 * 这里统一翻正成常规语义：a 更强返回正数。
 */
export function createPokersolverEvaluator(HandCtor) {
  if (!HandCtor || typeof HandCtor.solve !== 'function') {
    throw new Error('createPokersolverEvaluator 需要一个带 solve() 的 Hand 类（pokersolver）');
  }
  const CATEGORY = ['高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺'];
  return {
    evaluate(cards) {
      return HandCtor.solve(cards);
    },
    /** 常规比较：a 强 -> 1，相等 -> 0，a 弱 -> -1 */
    compare(a, b) {
      const raw = a.compare(b); // pokersolver：a 更弱时返回 1，方向相反
      return raw === 0 ? 0 : -raw;
    },
    category(hand) {
      if (hand.rank === 9 && /^Royal/.test(hand.descr || '')) return '皇家同花顺';
      return CATEGORY[hand.rank - 1] || '高牌';
    },
    describe(hand) {
      return hand.descr;
    },
  };
}

export class Hand {
  /**
   * @param {number[]} stacks 各座位筹码
   * @param {object} [opts]
   * @param {number} [opts.button=0] 按钮位座位号
   * @param {number} [opts.sb=1] 小盲
   * @param {number} [opts.bb=2] 大盲
   * @param {string[]|null} [opts.deck] 固定牌堆（按「给牌顺序倒序」摆放，末尾先发出）；传了就不洗
   * @param {Function|number} [opts.rng] 随机源（可注入 seed）
   * @param {object|null} [opts.evaluator] { evaluate, compare, category }
   */
  constructor(stacks, opts = {}) {
    const {
      button = 0,
      sb = 1,
      bb = 2,
      deck = null,
      rng = Math.random,
      evaluator = null,
    } = opts;

    if (!Array.isArray(stacks) || stacks.length < 2) throw new Error('至少需要 2 个座位');
    this.n = stacks.length;
    this.sb = sb;
    this.bb = bb;
    this.button = ((button % this.n) + this.n) % this.n;
    this.stacks = stacks.map((x) => x);
    this.contrib = new Array(this.n).fill(0);
    this.inHand = new Array(this.n).fill(true);
    this.evaluator = evaluator;

    const d = deck ? deck.slice() : makeDeck();
    if (!deck) shuffle(d, rng);
    this.deck = d;
    this.holes = [];
    for (let i = 0; i < this.n; i += 1) {
      const a = this.deck.pop();
      const b = this.deck.pop();
      if (!a || !b) throw new Error('牌堆不够发底牌');
      this.holes.push([a, b]);
    }
    this.board = [];

    this.street = PREFLOP;
    this.streetBet = new Array(this.n).fill(0);
    this.totalBet = new Array(this.n).fill(0);
    this.folded = new Array(this.n).fill(false);
    this.allIn = new Array(this.n).fill(false);
    this.currentBet = 0;
    this.lastRaiseSize = bb;
    this.actions = [];
    this.result = null;
    this.lastAction = new Array(this.n).fill(null);

    if (this.n === 2) {
      this.sbIdx = this.button;
      this.bbIdx = 1 - this.button;
    } else {
      this.sbIdx = (this.button + 1) % this.n;
      this.bbIdx = (this.button + 2) % this.n;
    }
    this._commit(this.sbIdx, Math.min(sb, this.stacks[this.sbIdx]));
    this._commit(this.bbIdx, Math.min(bb, this.stacks[this.bbIdx]));
    this.currentBet = this.streetBet[this.bbIdx];

    this.pending = new Set();
    for (let i = 0; i < this.n; i += 1) this.pending.add(i);
    this._refreshAllin();
    this.toAct = this._firstToAct();
    if (this.toAct === null) {
      // 盲注后所有人都已全下（筹码极短的情况）：直接跑完公共牌摊牌
      this._endStreet();
    }
  }

  // ---------- 内部 ----------
  _commit(i, amt) {
    const real = Math.max(0, Math.min(amt, this.stacks[i]));
    this.stacks[i] -= real;
    this.streetBet[i] += real;
    this.totalBet[i] += real;
    this.contrib[i] += real;
    return real;
  }

  _refreshAllin() {
    for (let i = 0; i < this.n; i += 1) {
      if (this.stacks[i] === 0) {
        this.allIn[i] = true;
        this.pending.delete(i);
      }
    }
  }

  _firstToAct() {
    let first;
    if (this.n === 2) first = this.sbIdx;
    else if (this.street === PREFLOP) first = (this.bbIdx + 1) % this.n;
    else first = this.sbIdx;
    if (this.allIn[first] || !this.inHand[first]) first = this._nextAfter(first);
    return first;
  }

  _nextAfter(after) {
    if (!this.pending.size) return null;
    const start = (after + 1) % this.n;
    for (let k = 0; k < this.n; k += 1) {
      const i = (start + k) % this.n;
      if (this.pending.has(i)) return i;
    }
    return null;
  }

  get pot() {
    let sum = 0;
    for (const x of this.totalBet) sum += x;
    return sum;
  }

  get livePlayers() {
    const out = [];
    for (let i = 0; i < this.n; i += 1) if (this.inHand[i]) out.push(i);
    return out;
  }

  // ---------- 对外 ----------
  legalActions() {
    if (this.toAct === null || this.street === SHOWDOWN) return [];
    const i = this.toAct;
    const s = this.stacks[i];
    const toCall = this.currentBet - this.streetBet[i];
    const acts = [];

    if (toCall > 0) {
      acts.push(new Action('fold'));
      const callAmt = Math.min(toCall, s);
      acts.push(new Action('call', callAmt, callAmt === s));
      const maxTo = this.streetBet[i] + s;
      const minTo = this.currentBet + this.lastRaiseSize;
      if (s > toCall) {
        if (minTo > maxTo) {
          acts.push(new Action('raise', maxTo, true));
        } else {
          acts.push(new Action('raise', minTo));
          acts.push(new Action('raise', maxTo, true));
        }
      }
    } else {
      acts.push(new Action('check'));
      if (s > 0) {
        const minTo = Math.max(this.bb, this.currentBet + this.lastRaiseSize);
        const maxTo = this.streetBet[i] + s;
        if (minTo >= maxTo) {
          acts.push(new Action('raise', maxTo, true));
        } else {
          acts.push(new Action('raise', minTo));
          acts.push(new Action('raise', maxTo, true));
        }
      }
    }

    const seen = new Set();
    const out = [];
    for (const a of acts) {
      const key = `${a.kind}|${a.amount}|${a.isAllin}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(a);
      }
    }
    return out;
  }

  /** 最小加注到（无加注权限时返回 null），UI 滑杆用 */
  minRaiseTo() {
    const raises = this.legalActions().filter((a) => a.kind === 'raise');
    if (!raises.length) return null;
    return Math.min(...raises.map((a) => a.amount));
  }

  maxRaiseTo() {
    const raises = this.legalActions().filter((a) => a.kind === 'raise');
    if (!raises.length) return null;
    return Math.max(...raises.map((a) => a.amount));
  }

  apply(action) {
    const i = this.toAct;
    if (i === null) throw new Error('当前没有待行动的玩家');
    if (!action || typeof action.kind !== 'string') throw new Error('动作格式不对');
    const kind = action.kind;

    if (kind === 'fold') {
      this.folded[i] = true;
      this.inHand[i] = false;
      this.pending.delete(i);
    } else if (kind === 'check') {
      if (this.currentBet !== this.streetBet[i]) throw new Error('有人下注时不能过牌');
      this.pending.delete(i);
    } else if (kind === 'call') {
      const toCall = this.currentBet - this.streetBet[i];
      if (toCall <= 0) throw new Error('当前无需跟注');
      this._commit(i, Math.min(toCall, this.stacks[i]));
      this.pending.delete(i);
    } else if (kind === 'raise') {
      if (!(action.amount > this.currentBet)) throw new Error('加注额必须高于当前注');
      // 遵守最小加注额；筹码不够一个完整加注时只允许直接全下（不足额全下合法）
      const minTo = this.currentBet + this.lastRaiseSize;
      const maxTo = this.streetBet[i] + this.stacks[i];
      if (action.amount < minTo && action.amount < maxTo) {
        throw new Error(`加注至少要加到 ${minTo}（或直接全下 ${maxTo}）`);
      }
      const old = this.currentBet;
      this._commit(i, action.amount - this.streetBet[i]);
      const raiseSize = this.streetBet[i] - old;
      if (raiseSize > this.lastRaiseSize) this.lastRaiseSize = raiseSize;
      this.currentBet = this.streetBet[i];
      this.pending.delete(i);
      for (let j = 0; j < this.n; j += 1) {
        if (j !== i && this.inHand[j] && !this.allIn[j]) this.pending.add(j);
      }
    } else {
      throw new Error(`未知动作 ${kind}`);
    }

    this.lastAction[i] = action;
    this.actions.push({ street: this.street, seat: i, action });
    this._refreshAllin();
    for (let j = 0; j < this.n; j += 1) if (this.folded[j]) this.pending.delete(j);

    if (this._handOver()) return this._finish();
    if (!this.pending.size) this._endStreet();
    else this.toAct = this._nextAfter(i);
    return null;
  }

  _handOver() {
    return this.livePlayers.length <= 1;
  }

  _endStreet() {
    this._refundExcess();
    const liveNotAllin = [];
    for (let j = 0; j < this.n; j += 1) if (this.inHand[j] && !this.allIn[j]) liveNotAllin.push(j);

    if (this.street === RIVER) return this._showdown();
    if (liveNotAllin.length < 2) return this._runoutIfAllin();

    this.street += 1;
    const k = this.street === FLOP ? 3 : 1;
    for (let i = 0; i < k; i += 1) this.board.push(this.deck.pop());
    this.streetBet = new Array(this.n).fill(0);
    this.currentBet = 0;
    this.lastRaiseSize = this.bb;
    this.pending = new Set();
    for (let i = 0; i < this.n; i += 1) this.pending.add(i);
    this._refreshAllin();
    for (let j = 0; j < this.n; j += 1) {
      if (!this.inHand[j] || this.allIn[j]) this.pending.delete(j);
    }
    this.toAct = this._firstToAct();
    return null;
  }

  /** 本街唯一最高注超出次高注的部分无人能跟，退还给该玩家。 */
  _refundExcess() {
    if (this.n < 2) return;
    const bets = this.streetBet.slice().sort((a, b) => b - a);
    const [top, second] = bets;
    if (top <= second) return;
    for (let j = 0; j < this.n; j += 1) {
      if (this.streetBet[j] === top) {
        const refund = top - second;
        this.stacks[j] += refund;
        this.totalBet[j] -= refund;
        this.contrib[j] -= refund;
        this.streetBet[j] -= refund;
        return;
      }
    }
  }

  _runoutIfAllin() {
    while (this.street !== RIVER) {
      this.street += 1;
      const k = this.street === FLOP ? 3 : 1;
      for (let i = 0; i < k; i += 1) this.board.push(this.deck.pop());
    }
    return this._showdown();
  }

  _requireEvaluator() {
    if (!this.evaluator) throw new Error('摊牌需要注入牌型评估器（见 createPokersolverEvaluator）');
    return this.evaluator;
  }

  _showdown() {
    const evaluator = this._requireEvaluator();
    this.street = SHOWDOWN;
    this.toAct = null;
    const pots = buildPots(this.contrib, this.inHand);

    const winnerSet = new Set();
    const rankCache = new Map();
    const payouts = new Array(this.n).fill(0);
    const detail = [];

    for (const pot of pots) {
      if (pot.amount <= 0) continue;
      let best = null;
      let bestSeats = [];
      for (const j of pot.eligible) {
        if (!rankCache.has(j)) rankCache.set(j, evaluator.evaluate(this.holes[j].concat(this.board)));
        const r = rankCache.get(j);
        if (best === null) {
          best = r;
          bestSeats = [j];
        } else {
          const cmp = evaluator.compare(r, best);
          if (cmp > 0) {
            best = r;
            bestSeats = [j];
          } else if (cmp === 0) {
            bestSeats.push(j);
          }
        }
      }
      const share = Math.floor(pot.amount / bestSeats.length);
      const rem = pot.amount - share * bestSeats.length;
      const entries = [];
      bestSeats.forEach((j, k) => {
        const got = share + (k === 0 ? rem : 0);
        this.stacks[j] += got;
        payouts[j] += got;
        winnerSet.add(j);
        entries.push({ seat: j, amount: got });
      });
      detail.push({
        amount: pot.amount,
        eligible: pot.eligible.slice(),
        winners: entries,
        split: bestSeats.length > 1,
      });
    }

    this.result = {
      showdown: true,
      winners: [...winnerSet].sort((a, b) => a - b),
      pot: this.contrib.reduce((a, b) => a + b, 0),
      payouts,
      pots: detail,
      tie: detail.some((p) => p.split),
      ranks: Object.fromEntries(
        [...rankCache.keys()].sort((a, b) => a - b).map((j) => [j, evaluator.category(rankCache.get(j))]),
      ),
    };
    return this.result;
  }

  /** 所有人都弃牌只剩一家：不亮牌，整池给他。 */
  _finish() {
    this.toAct = null;
    this.street = SHOWDOWN;
    const live = this.livePlayers;
    const w = live.length ? live[0] : null;
    const pot = this.contrib.reduce((a, b) => a + b, 0);
    if (w !== null) this.stacks[w] += pot;
    this.result = {
      showdown: false,
      winners: w !== null ? [w] : [],
      pot,
      payouts: this.stacks.map((_, j) => (j === w ? pot : 0)),
      pots: [
        {
          amount: pot,
          eligible: w !== null ? [w] : [],
          winners: w !== null ? [{ seat: w, amount: pot }] : [],
          split: false,
        },
      ],
      tie: false,
      ranks: null,
    };
    return this.result;
  }

  /** 给 UI 的快照 */
  state() {
    return {
      street: this.street,
      streetName: STREET_NAMES[this.street],
      board: this.board.slice(),
      holes: this.holes.map((h) => h.slice()),
      pot: this.pot,
      stacks: this.stacks.slice(),
      streetBet: this.streetBet.slice(),
      totalBet: this.totalBet.slice(),
      contrib: this.contrib.slice(),
      currentBet: this.currentBet,
      lastRaiseSize: this.lastRaiseSize,
      toAct: this.toAct,
      button: this.button,
      sbIdx: this.sbIdx,
      bbIdx: this.bbIdx,
      folded: this.folded.slice(),
      allIn: this.allIn.slice(),
      inHand: this.inHand.slice(),
      result: this.result,
    };
  }

  /** 一句话结算（日志/结算卡用） */
  describeResult() {
    if (!this.result) return '未结束';
    const ws = this.result.winners.filter((w) => w !== null && w !== undefined);
    if (!ws.length) return '无人获胜';
    const payouts = this.result.payouts || [];
    const names = ws.map((w) => `P${w}`).join('、');
    if (ws.length === 1) {
      const amt = payouts.length ? payouts[ws[0]] : this.result.pot;
      return `${names} 赢得 ${amt}`;
    }
    const detail = payouts.length ? ws.map((w) => `P${w} +${payouts[w]}`).join('、') : names;
    const verb = this.result.tie ? '平分' : '分得';
    return `${names} ${verb}底池（${detail}）`;
  }
}

export default Hand;

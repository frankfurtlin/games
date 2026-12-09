/* 对局状态机 —— 定缺 / 摸打 / 碰杠和 / **血战到底**。移植自 game.py。
 *
 * 结构：`Game` 持有全部状态，`legalActions()` 给出当前等待者的合法动作，
 * `apply()` 落地并推进。人类固定 0 号位，其余由 ai.js 驱动。
 *
 * 川麻的关键规则都在这里：
 * - **定缺**：开局每人定一门"缺"，缺门牌必须先打完才能打别门，和牌时手里不能有缺门牌。
 * - **不能吃**：只有碰、杠、和。
 * - **血战到底**：有人和牌后其余家继续打，直到只剩一家没和或牌墙摸完。
 *   已和的玩家不再摸打、也不能再碰杠，但仍参与结算。
 *
 * 本文件不碰 DOM，可在 node 里直接单测。
 */
import {
  N_KINDS,
  SUITS,
  SUIT_NAMES,
  TILES_PER_KIND,
  makeWall,
  suitOf,
  suitTotal,
  tileAt,
} from './tiles.js';
import { advise, isWin, legalDiscards, winTypes } from './hand.js';
import { choose } from './ai.js';

export const PHASE_VOID = 'void';
export const PHASE_PLAY = 'play';
export const PHASE_OVER = 'over';

/** 番型 → 倍数（简化，够表达川麻的牌型差距）。取多个番型里最大的那个。 */
export const FAN_MULTIPLIER = {
  平胡: 1,
  对对胡: 2,
  金钩钓: 2,
  七对: 4,
  清一色: 4,
  龙七对: 8,
};

export const ACTION_NAMES = {
  discard: '打',
  pong: '碰',
  kong: '杠',
  hu: '和',
  pass: '过',
  void: '定缺',
};

export const MELD_KIND_NAMES = {
  pong: '碰',
  kong: '明杠',
  ankong: '暗杠',
  bukong: '补杠',
};

/** 亮出的面子。kind: pong / kong(明杠) / ankong(暗杠) / bukong(补杠) */
export function meld(kind, tile, fromPlayer = -1) {
  return { kind, tile, fromPlayer };
}

/** 动作对象。kind: discard / pong / kong / hu / pass / void */
export function action(kind, tile = -1, suit = '') {
  return { kind, tile, suit };
}

export function actionLabel(a) {
  if (!a) return '';
  if (a.kind === 'void') return `定缺${SUIT_NAMES[a.suit] || ''}`;
  const name = ACTION_NAMES[a.kind] || a.kind;
  return a.tile < 0 ? name : `${name}${tileAt(a.tile).name}`;
}

/* ---------- 确定性随机数（同 seed 可复现） ---------- */
export function makeRng(seed = 1) {
  let a = (typeof seed === 'number' ? seed : 1) >>> 0;
  if (a === 0) a = 0x9e3779b9;
  const random = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng = {
    random,
    /** 0..n-1 */
    int(n) {
      return Math.floor(random() * n);
    },
    /** a..b（含） */
    between(a2, b2) {
      return a2 + Math.floor(random() * (b2 - a2 + 1));
    },
    choice(arr) {
      return arr[Math.floor(random() * arr.length)];
    },
    /** 原地洗牌（Fisher-Yates） */
    shuffle(arr) {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        const t = arr[i];
        arr[i] = arr[j];
        arr[j] = t;
      }
      return arr;
    },
    sample(arr, k) {
      const copy = arr.slice();
      rng.shuffle(copy);
      return copy.slice(0, k);
    },
  };
  return rng;
}

/* ---------- 玩家 ---------- */
export class Player {
  constructor(idx) {
    this.idx = idx;
    this.hand = new Array(N_KINDS).fill(0);
    this.melds = [];
    this.discards = [];
    this.void = null;
    this.hu = false;
    this.huInfo = null;
    this.score = 0;
  }

  get nMelds() {
    return this.melds.length;
  }

  /** 还在打。血战到底里和了的就不再摸打。 */
  get active() {
    return !this.hu;
  }

  handTiles() {
    const out = [];
    for (let i = 0; i < N_KINDS; i++) for (let k = 0; k < this.hand[i]; k++) out.push(i);
    return out;
  }

  get handCount() {
    let n = 0;
    for (let i = 0; i < N_KINDS; i++) n += this.hand[i];
    return n;
  }

  exposedSuits() {
    return this.melds.map((m) => suitOf(m.tile));
  }
}

/* ---------- 一局 ---------- */
export class Game {
  /** @param {{human?: number, rng?: object, dealer?: number}} opts */
  constructor({ human = 0, rng = null, dealer = 0 } = {}) {
    this.rng = rng || makeRng(Date.now() & 0xffffffff);
    this.human = human;
    this.dealer = dealer;
    this.wall = makeWall();
    this.rng.shuffle(this.wall);
    this.players = [new Player(0), new Player(1), new Player(2), new Player(3)];
    this.phase = PHASE_VOID;
    this.turn = dealer;
    this.waiting = null; // [who, idx]
    this.pending = null; // {tile, from, remaining:Set, actor}
    this.log = [];
    this.result = null;
    this.lastDraw = null;
    // 发牌：每人 13 张
    for (let k = 0; k < 13; k++) {
      for (const p of this.players) p.hand[this._drawIdx()] += 1;
    }
    this._refresh();
  }

  /* ---------- 基础 ---------- */
  _drawIdx() {
    if (!this.wall.length) throw new Error('牌墙已摸完');
    return this.wall.pop();
  }

  _say(player, text, kind = '') {
    this.log.push({ player, action: text, kind });
  }

  /** 最后 n 条记录（UI 用）。 */
  recentLog(n = 24) {
    return this.log.slice(-n);
  }

  get over() {
    return this.phase === PHASE_OVER;
  }

  _alive() {
    return this.players.filter((p) => p.active);
  }

  /** 重算"现在等谁"。 */
  _refresh() {
    if (this.phase === PHASE_OVER) {
      this.waiting = null;
      return;
    }
    if (this.phase === PHASE_VOID) {
      const nxt = this.players.find((p) => p.void === null);
      if (nxt) {
        this.waiting = ['void', nxt.idx];
        return;
      }
      this.phase = PHASE_PLAY;
      // 定缺结束 → 庄家摸第一张。
      // 少了这一下，庄家只有 13 张就被要求打牌，而且此后**永久少一张**
      // （其余三家都是「摸完再打」），等于庄家整局都和不了。
      // 这里只会执行一次：phase 已经改成 PLAY，下次进来不再进这个分支。
      if (this.wall.length) {
        this.lastDraw = this._drawIdx();
        const dp = this.players[this.turn];
        dp.hand[this.lastDraw] += 1;
        this._say(dp.idx, '摸牌', 'draw');
      }
    }
    if (this.pending !== null) {
      this.waiting = ['react', this.pending.actor];
      return;
    }
    this.waiting = ['act', this.turn];
  }

  /* ---------- 合法动作 ---------- */
  legalActions() {
    if (this.over || this.waiting === null) return [];
    const [who, idx] = this.waiting;
    const p = this.players[idx];
    if (who === 'void') return SUITS.map((s) => action('void', -1, s));
    if (who === 'react') return this._reactOptions(p, this.pending.tile, this.pending.from);
    return this._actOptions(p);
  }

  /** 轮到 p、刚摸完牌（或碰完）的选择。 */
  _actOptions(p) {
    const out = [];
    if (this.lastDraw !== null && isWin(p.hand, p.nMelds, p.void)) out.push(action('hu'));
    for (let i = 0; i < N_KINDS; i++) {
      if (p.hand[i] === 4) out.push(action('kong', i)); // 暗杠
    }
    for (const m of p.melds) {
      if (m.kind === 'pong' && p.hand[m.tile] >= 1) out.push(action('kong', m.tile)); // 补杠
    }
    for (const i of legalDiscards(p.hand, p.void)) out.push(action('discard', i));
    return out;
  }

  /** 别人打出 t 之后，p 能做什么。 */
  _reactOptions(p, t, frm) {
    if (p.hu || p.idx === frm) return [];
    const out = [];
    const probe = p.hand.slice();
    probe[t] += 1;
    if (isWin(probe, p.nMelds, p.void)) out.push(action('hu', t));
    // 缺门牌不碰不杠（留着只会拖慢自己）
    if (p.void === null || suitOf(t) !== p.void) {
      if (p.hand[t] >= 3) out.push(action('kong', t));
      if (p.hand[t] >= 2) out.push(action('pong', t));
    }
    out.push(action('pass'));
    return out;
  }

  _canReact(p, t, frm) {
    return this._reactOptions(p, t, frm).length > 1; // 除 pass 外还有别的
  }

  /* ---------- 落地 ---------- */
  chooseVoid(player, suit) {
    if (this.phase !== PHASE_VOID || !SUITS.includes(suit)) throw new Error('不在定缺阶段');
    this.players[player].void = suit;
    this._say(player, `定缺${SUIT_NAMES[suit]}`, 'void');
    this._refresh();
  }

  /**
   * 对当前等待者落地一个动作，然后自动推进（一次跑完所有 AI 回合）。
   * 测试 / 自对弈用这个；页面要用 `step()` 才能一步一动画。
   */
  apply(a) {
    this._applyInternal(a);
    this.advance();
  }

  /** 只落地一个动作，不推进。UI 靠它控制节奏（每次只走一步）。 */
  step(a) {
    this._applyInternal(a);
  }

  /**
   * 只落地，不推进。
   * 必须和 `advance()` 分开：`advance()` 内部也要落地 AI 的动作，
   * 如果它直接调 `apply()` 就会 `apply → advance → apply` 无限互相递归。
   */
  _applyInternal(a) {
    if (this.over || this.waiting === null) return;
    const [who, idx] = this.waiting;
    const p = this.players[idx];
    if (who === 'void') this.chooseVoid(idx, a.suit);
    else if (who === 'react') this._applyReact(p, a);
    else this._applyTurn(p, a);
  }

  _applyTurn(p, a) {
    if (a.kind === 'hu') {
      this._declareHu(p, '自摸', p.idx);
      if (!this.over) this._nextTurn(); // 和完必须换人，否则会一直被问同一个玩家
    } else if (a.kind === 'kong') {
      this._doKong(p, a.tile, p.idx);
    } else if (a.kind === 'discard') {
      this._doDiscard(p, a.tile);
    }
  }

  _applyReact(p, a) {
    const t = this.pending.tile;
    const frm = this.pending.from;
    if (a.kind === 'pass') {
      this.pending.remaining.delete(p.idx);
      if (this.pending.remaining.size) {
        this.pending.actor = this._nextReactor();
        this._refresh();
      } else {
        this.pending = null;
        this._nextTurn();
      }
      return;
    }
    // 有人真做了动作，其余家就没机会了（v1 不支持一炮多响）
    this.pending = null;
    if (a.kind === 'hu') {
      this._declareHu(p, '点炮', frm, t);
      if (!this.over) this._nextTurn();
    } else if (a.kind === 'kong') {
      this._doKong(p, t, frm);
    } else if (a.kind === 'pong') {
      this._doPong(p, t, frm);
    }
  }

  _doDiscard(p, t) {
    p.hand[t] -= 1;
    p.discards.push(t);
    this.lastDraw = null;
    this._say(p.idx, `打 ${tileAt(t).name}`, 'discard');
    const reactors = [];
    for (const q of this.players) if (this._canReact(q, t, p.idx)) reactors.push(q.idx);
    if (reactors.length) {
      this.pending = { tile: t, from: p.idx, remaining: new Set(reactors), actor: -1 };
      this.pending.actor = this._nextReactor();
      this._refresh();
    } else {
      this._nextTurn();
    }
  }

  _nextReactor() {
    const rem = this.pending.remaining;
    if (!rem.size) return -1;
    // 人类优先，否则 AI 会先把牌碰掉、玩家永远没机会做选择
    return rem.has(this.human) ? this.human : Math.min(...rem);
  }

  _doPong(p, t, fromPlayer) {
    p.hand[t] -= 2;
    p.melds.push(meld('pong', t, fromPlayer));
    this._takeDiscard(fromPlayer);
    this._say(p.idx, `碰 ${tileAt(t).name}`, 'pong');
    this.turn = p.idx;
    this.lastDraw = null;
    this._refresh();
  }

  _doKong(p, t, fromPlayer) {
    let m;
    if (fromPlayer !== p.idx) {
      // 明杠：杠别人打出的牌
      p.hand[t] -= 3;
      m = meld('kong', t, fromPlayer);
      this._takeDiscard(fromPlayer);
    } else if (p.hand[t] === 4) {
      // 暗杠
      p.hand[t] -= 4;
      m = meld('ankong', t, p.idx);
    } else {
      // 补杠：已碰过，手里第 4 张
      p.hand[t] -= 1;
      m = meld('bukong', t, p.idx);
      const k = p.melds.findIndex((old) => old.kind === 'pong' && old.tile === t);
      if (k >= 0) p.melds.splice(k, 1);
    }
    p.melds.push(m);
    this._say(p.idx, `${m.kind === 'ankong' ? '暗杠' : '杠'} ${tileAt(t).name}`, 'kong');
    this.turn = p.idx;
    this.lastDraw = null;
    if (this.wall.length) {
      // 杠了补一张
      this.lastDraw = this._drawIdx();
      p.hand[this.lastDraw] += 1;
    }
    this._refresh();
  }

  /** 被碰/杠/和走的那张牌从对方河里拿走（显示上更贴近真实牌桌）。 */
  _takeDiscard(who) {
    const d = this.players[who].discards;
    if (d.length) d.pop();
  }

  _declareHu(p, how, fromPlayer, tile = null) {
    if (tile !== null) {
      p.hand[tile] += 1;
      this._takeDiscard(fromPlayer);
    }
    const types = winTypes(p.hand, p.nMelds, p.void, p.exposedSuits());
    let mult = Math.max(...types.map((t) => FAN_MULTIPLIER[t] ?? 1), 1);
    if (how === '自摸') mult *= 2;
    p.hu = true;
    p.huInfo = { how, types, fan: mult, from: how === '自摸' ? null : fromPlayer };
    const shown = tile !== null ? tileAt(tile).name : '';
    this._say(p.idx, `${how} ${shown}（${types.join('/')} ×${mult}）`, 'hu');
    this._settle(p, fromPlayer, mult);
    this.pending = null;
    // 自摸从和家下家继续；点炮从放炮的下家继续（牌是他打的）
    this.turn = how === '自摸' ? p.idx : fromPlayer;
    if (this._alive().length <= 1) this._finish(); // 血战到底：只剩一家就收
  }

  /** 自摸每家赔；点炮只由放炮那家赔（v1 简化，已和的也照赔）。 */
  _settle(winner, fromPlayer, mult) {
    if (fromPlayer === winner.idx) {
      for (const q of this.players) {
        if (q.idx === winner.idx) continue;
        q.score -= mult;
        winner.score += mult;
      }
    } else {
      this.players[fromPlayer].score -= mult;
      winner.score += mult;
    }
  }

  /* ---------- 推进 ---------- */
  /** 轮到下一个还在打的人并让他摸牌。 */
  _nextTurn() {
    if (!this.wall.length) {
      this._finish();
      return;
    }
    let found = false;
    for (let k = 0; k < 4; k++) {
      this.turn = (this.turn + 1) % 4;
      if (this.players[this.turn].active) {
        found = true;
        break;
      }
    }
    if (!found) {
      this._finish();
      return;
    }
    const p = this.players[this.turn];
    this.lastDraw = this._drawIdx();
    p.hand[this.lastDraw] += 1;
    this._say(p.idx, '摸牌', 'draw');
    this._refresh();
  }

  _finish() {
    this.phase = PHASE_OVER;
    this.pending = null;
    this.result = {
      reason: this.players.some((p) => p.hu) ? '血战结束' : '流局（牌墙摸完）',
      winners: this.players.filter((p) => p.hu).map((p) => p.idx),
      scores: this.players.map((p) => p.score),
    };
    this._say(-1, this.result.reason, 'over');
    this._refresh();
  }

  /**
   * 先把 AI 的定缺补上（等价于 `advance()` 开局会做的事）。
   * 页面在人类还没选缺时就要显示桌上三家的缺门，所以单独提出来。
   */
  prepareAiVoids() {
    for (const p of this.players) {
      if (p.void === null && p.idx !== this.human) {
        p.void = this._aiVoid(p);
        this._say(p.idx, `定缺${SUIT_NAMES[p.void]}`, 'void');
      }
    }
    this._refresh();
  }

  /**
   * 走一步 AI。返回是否真的动了（false = 该等人类了 / 已结束）。
   * UI 用它做 300-500ms 一步的节奏；测试里 `advance()` 循环调用它。
   */
  aiStep() {
    if (this.over) return false;
    if (this.phase === PHASE_VOID) this.prepareAiVoids();
    // 每轮都重算 waiting，绝不读可能过期的值。
    this._refresh();
    if (this.waiting === null) return false;
    const [, idx] = this.waiting;
    if (idx === this.human) return false; // 等玩家（定缺或行动）
    const opts = this.legalActions();
    if (!opts.length) {
      this._nextTurn(); // 兜底，避免卡死
      return true;
    }
    this._applyInternal(choose(this, idx, opts));
    return true;
  }

  /** 把 AI 的回合跑掉，直到需要人类输入或终局。 */
  advance() {
    let guard = 0;
    while (!this.over && guard < 600) {
      guard += 1;
      if (!this.aiStep()) return;
    }
  }

  /** 定缺：选手里张数最少的那门（并列随机）。 */
  _aiVoid(p) {
    const counts = {};
    for (const s of SUITS) counts[s] = suitTotal(p.hand, s);
    const fewest = Math.min(...SUITS.map((s) => counts[s]));
    return this.rng.choice(SUITS.filter((s) => counts[s] === fewest));
  }

  /* ---------- 对外快照 ---------- */
  /**
   * 牌墙里各牌种还剩几张 —— 扣掉所有河里的明牌、亮出的面子、以及自己手里的。
   *
   * 这是进张枚数的分母，直接影响"打哪张"的排序：
   * 别人手里握着的牌**不扣**（那属于未知信息，扣了就成作弊了）。
   */
  leftCounts(me) {
    const left = new Array(N_KINDS).fill(TILES_PER_KIND);
    for (const q of this.players) {
      for (const i of q.discards) left[i] -= 1;
      for (const m of q.melds) left[m.tile] -= m.kind === 'ankong' ? 4 : 3;
      if (q.idx === me) for (let i = 0; i < N_KINDS; i++) left[i] -= q.hand[i];
    }
    return left.map((n) => (n > 0 ? n : 0));
  }

  /** 人类面前的决策辅助数据（UI 面板用）。 */
  myAdvise() {
    const p = this.players[this.human];
    return advise(p.hand, p.nMelds, p.void, this.leftCounts(this.human));
  }

  /** 手牌里"刚摸的那张"（只能有一张，用来单独显示在右侧）。 */
  drawnTile() {
    if (this.lastDraw === null) return null;
    if (!this.waiting || this.waiting[0] !== 'act') return null;
    if (this.waiting[1] !== this.human) return null;
    return this.lastDraw;
  }

  snapshot(me = this.human) {
    const p = this.players[me];
    const waiting = this.waiting;
    return {
      players: this.players.map((q) => ({
        idx: q.idx,
        hand: q.idx === me ? q.handTiles() : null,
        hand_count: q.handCount,
        melds: q.melds.map((m) => ({ kind: m.kind, tile: tileAt(m.tile).code })),
        discards: q.discards.map((i) => tileAt(i).code),
        void: q.void,
        hu: q.hu,
        hu_info: q.huInfo,
        score: q.score,
      })),
      me,
      wall_left: this.wall.length,
      phase: this.phase,
      turn: this.turn,
      waiting: waiting ? [waiting[0], waiting[1]] : null,
      my_turn: Boolean(waiting && waiting[1] === me),
      need_void: Boolean(waiting && waiting[0] === 'void' && waiting[1] === me),
      log: this.recentLog(40),
      result: this.result,
      legal: waiting && waiting[1] === me
        ? this.legalActions().map((a) => ({
            kind: a.kind,
            tile: a.tile >= 0 ? tileAt(a.tile).code : null,
            suit: a.suit || null,
          }))
        : [],
      advice: advise(p.hand, p.nMelds, p.void, this.leftCounts(me)),
    };
  }
}

export function newGame(seed = null, human = 0) {
  return new Game({ human, rng: makeRng(seed === null ? Date.now() & 0xffffffff : seed) });
}

/** 全 AI 自对弈（测试 / 演示用）。返回 {game, steps}。 */
export function playGame(seed, maxSteps = 4000, human = 0) {
  const g = newGame(seed, human);
  let steps = 0;
  while (!g.over && steps < maxSteps) {
    steps += 1;
    if (g.waiting === null) {
      g.advance();
      if (g.waiting === null) break;
      continue;
    }
    const opts = g.legalActions();
    if (!opts.length) throw new Error(`等待 ${g.waiting} 却没有任何合法动作（状态机卡死）`);
    g.apply(choose(g, g.waiting[1], opts));
  }
  return { game: g, steps };
}

/** 牌张总数（守恒检查用）。 */
const MELD_TILES = { kong: 4, ankong: 4, bukong: 4, pong: 3 };
export function totalTiles(g) {
  let n = g.wall.length;
  for (const p of g.players) {
    n += p.handCount;
    for (const m of p.melds) n += MELD_TILES[m.kind];
    n += p.discards.length;
  }
  return n;
}

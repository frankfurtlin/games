/**
 * 入口：装配牌局会话、AI 调度、胜率面板与全部事件。
 *
 * 这里是唯一持有定时器的地方：每次开局 / 重开都会 clearTimers()，
 * 所以自动开下一手、bot 思考、胜率异步计算都不会在重开后继续跑。
 */

import {
  Hand,
  Action,
  createPokersolverEvaluator,
  STREET_NAMES,
  SHOWDOWN,
} from './engine.js';
import { equity, cachedEquity, potOdds, evCall } from './equity.js';
import { decide, assignStyles, advise } from './ai.js';
import { mulberry32, cardLabel } from './deck.js';
import { createUI, seatName } from './ui.js';

const HERO = 0;

/**
 * 固定 seed：`?seed=42` 让牌局、bot 决策、胜率抽样全部可复现。
 * 阶段截图（scripts/shoot-stage.mjs）靠它保证同一 seed 截到同一局。
 */
const URL_SEED = (() => {
  const raw = new URLSearchParams(location.search).get('seed');
  const n = raw === null ? NaN : Number(raw);
  return Number.isFinite(n) && n > 0 ? n >>> 0 : null;
})();
const SEATS = 4;
const START_STACK = 200;
const SB = 1;
const BB = 2;
const MAX_HANDS = 50;
const BOT_ITERS = 1500;

const session = {
  stacks: new Array(SEATS).fill(START_STACK),
  maxHands: MAX_HANDS,
  handNo: 0,
  button: 0,
  hand: null,
  styles: new Array(SEATS).fill(null),
  phase: 'idle', // idle | playing | result | over
  hint: '',
  stats: { hands: 0, wins: 0, showdowns: 0 },
  seed: URL_SEED ?? ((Date.now() ^ 0x5f3759df) >>> 0),
  botRng: URL_SEED ? mulberry32((URL_SEED ^ 0x9e3779b9) >>> 0) : Math.random,
  eqRng: URL_SEED ? mulberry32((URL_SEED ^ 0x85ebca6b) >>> 0) : Math.random,
};

const timers = new Set();
let equityToken = 0;
let evaluator = null;
let ui = null;

// ---------- 定时器 ----------
function schedule(fn, ms) {
  const id = setTimeout(() => {
    timers.delete(id);
    fn();
  }, ms);
  timers.add(id);
  return id;
}

function clearTimers() {
  for (const id of timers) clearTimeout(id);
  timers.clear();
  equityToken += 1;
}

// ---------- 小工具 ----------
function boardText(codes) {
  return codes
    .map((c) => {
      const l = cardLabel(c);
      return `${l.rank}${l.suit}`;
    })
    .join(' ');
}

function pushLog(entry) {
  if (ui) ui.appendLog(entry);
}

function describeResult(result) {
  const winners = result.winners.filter((w) => w !== null && w !== undefined);
  if (!winners.length) return '无人获胜';
  if (result.showdown) {
    const details = winners.map((w) => {
      const rank = result.ranks && result.ranks[w] ? `（${result.ranks[w]}）` : '';
      return `${seatName(w)}${rank} +${result.payouts[w]}`;
    });
    const prefix = result.tie ? '平分' : '赢家';
    return `${prefix}：${details.join('，')} · 底池 ${result.pot}`;
  }
  return `${seatName(winners[0])} 收下 ${result.pot}（其他人都弃牌）`;
}

function aliveOpponents(hand, seat) {
  let n = 0;
  for (let j = 0; j < SEATS; j += 1) if (j !== seat && hand.inHand[j]) n += 1;
  return Math.max(1, n);
}

// ---------- 胜率 ----------
function equityProvider(hole, board, opts) {
  return equity(hole, board, {
    iters: opts.iters,
    nOpponents: opts.nOpponents,
    rng: session.eqRng,
  });
}

function requestEquity() {
  const h = session.hand;
  if (!ui) return;
  if (!h || h.result) {
    const remaining = h ? h.inHand.filter((v, j) => v && j !== HERO).length : 0;
    ui.renderEquity({ state: 'idle', opponents: remaining, ended: Boolean(h && h.result) });
    return;
  }
  if (!h.inHand[HERO]) {
    ui.renderEquity({ state: 'folded', opponents: aliveOpponents(h, HERO) });
    return;
  }

  const opponents = aliveOpponents(h, HERO);
  const heroTurn = h.toAct === HERO;
  const token = (equityToken += 1);
  ui.renderEquity({ state: 'loading', opponents, heroTurn });

  schedule(() => {
    if (token !== equityToken) return;
    const hand = session.hand;
    if (!hand || hand !== h || hand.result || !hand.inHand[HERO]) return;

    let eq;
    try {
      eq = cachedEquity(hand.holes[HERO], hand.board, { nOpponents: opponents });
    } catch (err) {
      console.warn('[poker] 胜率计算失败', err);
      return;
    }
    const toCall = hand.currentBet - hand.streetBet[HERO];
    const pots = hand.pot;
    const odds = potOdds(toCall, pots);
    const ev = evCall(eq.equity, pots, toCall);
    const advice = hand.toAct === HERO ? advise(hand, HERO, eq.equity) : null;
    ui.renderEquity({
      state: 'ready',
      equity: eq,
      potOdds: odds,
      ev,
      toCall,
      pot: pots,
      advice,
      opponents,
      heroTurn: hand.toAct === HERO,
    });
  }, 40);
}

// ---------- 牌局调度 ----------
function startHand() {
  clearTimers();
  if (session.stacks[HERO] <= 0 || session.handNo >= session.maxHands) {
    finishSession();
    return;
  }

  session.handNo += 1;
  session.phase = 'playing';
  const button = session.button;
  session.button = (session.button + 1) % SEATS;

  const handSeed = (session.seed + session.handNo * 0x9e3779b1) >>> 0;
  const dealRng = mulberry32(handSeed);
  const stylePool = assignStyles(dealRng);
  session.styles = [null, stylePool[0], stylePool[1], stylePool[2]];
  session.botRng = mulberry32((handSeed ^ 0x85ebca6b) >>> 0);
  session.eqRng = mulberry32((handSeed ^ 0xc2b2ae35) >>> 0);

  session.hand = new Hand(session.stacks, {
    button,
    sb: SB,
    bb: BB,
    rng: dealRng,
    evaluator,
  });
  session.stacks = session.hand.stacks.slice();
  session.hint = '';

  ui.resetActionBar();
  pushLog({
    kind: 'hand',
    text: `第 ${session.handNo} 手开始 · 按钮位 ${seatName(button)}`,
  });
  ui.hideResult();
  ui.render(session);
  requestEquity();
  advance();
}

function advance() {
  const h = session.hand;
  if (!h || h.result) return;
  if (h.toAct === null) return;

  if (h.toAct === HERO) {
    const toCall = h.currentBet - h.streetBet[HERO];
    session.phase = 'playing';
    session.hint =
      toCall > 0 ? `轮到你：跟注 ${toCall}，或加注 / 弃牌` : '轮到你：可以过牌或下注';
    ui.render(session);
    requestEquity();
    return;
  }

  session.hint = `${seatName(h.toAct)} 正在思考…`;
  ui.render(session);
  const seat = h.toAct;
  const delay = 420 + Math.floor(Math.random() * 300);
  schedule(() => botAct(seat), delay);
}

function botAct(seat) {
  const h = session.hand;
  if (!h || h !== session.hand || h.result || h.toAct !== seat) return;

  let action;
  try {
    action = decide(h, seat, equityProvider, {
      style: session.styles[seat] || 'gto_approx',
      iters: BOT_ITERS,
      nOpponents: aliveOpponents(h, seat),
      rng: session.botRng,
      mix: true,
    });
  } catch (err) {
    console.error('[poker] AI 决策失败，退回最小合法动作', err);
    const legal = h.legalActions();
    action = legal[0] || { kind: 'fold' };
  }
  applyAction(seat, action);
}

function applyAction(seat, action) {
  const h = session.hand;
  if (!h || h.result || h.toAct !== seat) return;

  const streetBefore = h.street;
  let applied = action;
  try {
    h.apply(applied);
  } catch (err) {
    console.error('[poker] 非法动作被拦下，改走最小合法动作', action, err);
    const legal = h.legalActions();
    if (!legal.length) return;
    applied = legal[0];
    h.apply(applied);
  }

  pushLog({
    seat,
    who: seatName(seat),
    street: STREET_NAMES[streetBefore],
    text: applied.label,
  });

  if (h.street !== streetBefore && h.street !== SHOWDOWN) {
    pushLog({ kind: 'street', text: `${STREET_NAMES[h.street]} ${boardText(h.board)}` });
  }

  session.stacks = h.stacks.slice();

  if (h.result) {
    finishHand();
    return;
  }

  ui.render(session);
  requestEquity();
  advance();
}

function finishHand() {
  clearTimers();
  const h = session.hand;
  if (!h || !h.result) return;

  const result = h.result;
  session.stacks = h.stacks.slice();
  session.phase = 'result';

  const heroNet = result.payouts[HERO] - h.contrib[HERO];
  session.stats.hands += 1;
  if (heroNet > 0) session.stats.wins += 1;
  if (result.showdown) session.stats.showdowns += 1;

  if (result.showdown) {
    pushLog({ kind: 'street', text: `摊牌 ${boardText(h.board)}` });
  }
  pushLog({ kind: 'result', text: describeResult(result) });

  const busted = session.stacks[HERO] <= 0;
  const reachedLimit = session.handNo >= session.maxHands;
  session.hint = busted
    ? '筹码见底，本局结束'
    : reachedLimit
      ? `${session.maxHands} 手已打完`
      : '本手结束 · 即将开始下一手';

  ui.render(session);
  requestEquity();

  if (busted || reachedLimit) {
    schedule(() => finishSession(), 900);
    return;
  }
  schedule(() => {
    if (session.phase === 'result') startHand();
  }, 3000);
}

function finishSession() {
  clearTimers();
  const h = session.hand;
  session.phase = 'over';
  session.hint =
    session.stacks[HERO] <= 0
      ? '筹码见底，本局结束'
      : `本局结束：打完 ${session.handNo} 手，最终筹码 ${session.stacks[HERO]}`;
  if (h && h.result) ui.render(session);
  ui.hideResult();
  ui.showSummary(session);
}

// ---------- 交互 ----------
function onAction(action) {
  const h = session.hand;
  if (!h || h.result || h.toAct !== HERO) return;
  const legal = h.legalActions();

  let chosen = null;
  if (action.kind === 'raise') {
    const min = h.minRaiseTo();
    const max = h.maxRaiseTo();
    if (min === null || max === null) return;
    const amount = Math.max(min, Math.min(max, Math.round(action.amount)));
    chosen = new Action('raise', amount);
  } else {
    chosen = legal.find((a) => a.kind === action.kind) || null;
  }
  if (!chosen) return;
  applyAction(HERO, chosen);
}

function onNextHand() {
  if (session.phase !== 'result') return;
  startHand();
}

function onReset() {
  clearTimers();
  session.stacks = new Array(SEATS).fill(START_STACK);
  session.handNo = 0;
  session.button = 0;
  session.hand = null;
  session.phase = 'idle';
  session.styles = new Array(SEATS).fill(null);
  session.stats = { hands: 0, wins: 0, showdowns: 0 };
  session.hint = '';
  session.seed = URL_SEED ?? ((Date.now() ^ ((Math.random() * 0xffffffff) >>> 0)) >>> 0);

  ui.hideSummary();
  ui.hideResult();
  ui.clearLog();
  ui.resetActionBar();
  ui.renderEquity({ state: 'idle', opponents: 0 });
  ui.render(session);
  startHand();
}

function bindKeyboard() {
  window.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const h = session.hand;
    if (!h || h.result || h.toAct !== HERO) return;
    const key = event.key.toLowerCase();
    const legal = h.legalActions();

    if (key === 'f') {
      const action = legal.find((a) => a.kind === 'fold');
      if (!action) return;
      event.preventDefault();
      applyAction(HERO, action);
    } else if (key === 'c') {
      const action = legal.find((a) => a.kind === 'call') || legal.find((a) => a.kind === 'check');
      if (!action) return;
      event.preventDefault();
      applyAction(HERO, action);
    } else if (key === 'r') {
      if (h.minRaiseTo() === null) return;
      event.preventDefault();
      ui.openRaise();
    } else if (key === 'a') {
      const max = h.maxRaiseTo();
      if (max === null) return;
      event.preventDefault();
      applyAction(HERO, new Action('raise', max));
    }
  });
}

function fatal(err) {
  console.error(err);
  const hint = document.getElementById('hintRow');
  const actions = document.getElementById('actions');
  if (hint) hint.textContent = '初始化失败：牌型评估库未加载（请检查 vendor/pokersolver.js）。';
  if (actions) actions.innerHTML = '<div class="waiting">无法开局</div>';
}

// ---------- 启动 ----------
function boot() {
  try {
    if (typeof window.Hand !== 'function') {
      throw new Error('pokersolver 的 Hand 类没有挂到 window 上');
    }
    evaluator = createPokersolverEvaluator(window.Hand);
    ui = createUI({
      onAction,
      onNextHand,
      onReset,
      getSession: () => session,
    });
    bindKeyboard();
    ui.render(session);
    ui.renderEquity({ state: 'idle', opponents: 0 });
    startHand();
  } catch (err) {
    fatal(err);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}

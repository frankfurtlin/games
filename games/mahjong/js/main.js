/* 装配入口 —— 只管"节奏"和"人机边界"，规则在 engine.js，渲染在 ui.js。
 *
 * 节奏：
 * - 人做完动作 → `kick()` 让 AI 一步步走，每步之间 BOT_DELAY 毫秒（不是一次跑完，
 *   否则牌桌会瞬间跳到终局，看不到别家摸打）。
 * - 等人类碰/杠/和时给 REACT_SECONDS 秒倒计时，超时自动"过"。
 * - 重开一局会把所有定时器清掉（stopAll），监听器只在 UI 构造时绑一次。
 */
import { newGame } from './engine.js';
import { legalDiscards } from './hand.js';
import { SUIT_NAMES, suitOf } from './tiles.js';
import { UI } from './ui.js';

const BOT_DELAY = 420; // 正常一步
const BOT_DELAY_FAST = 170; // 玩家已经和牌 / 局终阶段，快进
const REACT_SECONDS = 9; // 碰杠和的决策倒计时

const state = {
  game: null,
  handNo: 0,
  totals: [0, 0, 0, 0],
  selected: null,
  settled: false,
  baseSeed: null,
  botTimer: null,
};

const ui = new UI({
  onTile: onTile,
  onAction: onAction,
  onBlank: onBlank,
  onNew: () => startSession(),
  onRules: () => ui.showRules(),
  onReplay: () => startNextHand(),
  onPanelToggle: () => ui.togglePanel(),
});

/* ---------- 视图数据 ---------- */
let adviceKey = null;
let adviceValue = null;

/** 面板数据按状态缓存：每次渲染都重算 discardAnalysis 会白烧 CPU。 */
function adviceFor(g) {
  const p = g.players[g.human];
  const key = `${g.log.length}|${p.hand.join('')}|${p.nMelds}|${p.void}|${p.melds
    .map((m) => m.kind + m.tile)
    .join(',')}`;
  if (key !== adviceKey) {
    adviceKey = key;
    adviceValue = g.myAdvise();
  }
  return adviceValue;
}

function buildView() {
  const g = state.game;
  const waiting = g.waiting;
  const myTurn = !g.over && waiting !== null && waiting[1] === g.human;
  const canAct = myTurn && waiting[0] === 'act';
  const canReact = myTurn && waiting[0] === 'react';
  const needVoid = myTurn && waiting[0] === 'void';
  const advice = adviceFor(g);
  const p = g.players[g.human];

  const bestIdx = new Set();
  if (canAct && advice.discards.length) {
    const top = advice.discards[0];
    for (const r of advice.discards) {
      if (r.shanten === top.shanten && r.ukeire === top.ukeire) bestIdx.add(r.idx);
    }
  }

  return {
    game: g,
    advice,
    bestIdx,
    canAct,
    canReact,
    needVoid,
    options: myTurn ? g.legalActions() : [],
    legalDiscards: canAct ? legalDiscards(p.hand, p.void) : [],
    selected: state.selected,
    handNo: state.handNo,
    totals: state.totals,
  };
}

function render() {
  if (!state.game) return;
  ui.render(buildView());
}

/* ---------- 节奏 ---------- */
function clearBotTimer() {
  if (state.botTimer) {
    clearTimeout(state.botTimer);
    state.botTimer = null;
  }
}

function stopAll() {
  clearBotTimer();
  ui.stopCountdown();
}

function needHuman() {
  const g = state.game;
  return !g.over && g.waiting !== null && g.waiting[1] === g.human;
}

/** 推进一步：轮到人 → 停下来等他；轮到 AI → 走一步再排下一帧。 */
function kick() {
  const g = state.game;
  if (!g) return;
  clearBotTimer();
  if (g.over) {
    finishHand();
    return;
  }
  if (needHuman()) {
    render();
    onHumanTurn();
    return;
  }
  const moved = g.aiStep();
  if (g.over) {
    render();
    finishHand();
    return;
  }
  if (needHuman()) {
    render();
    onHumanTurn();
    return;
  }
  render();
  if (!moved) return; // 兜底：没动又不是人等，停住别空转
  const fast = g.players[g.human].hu;
  state.botTimer = setTimeout(() => {
    state.botTimer = null;
    kick();
  }, fast ? BOT_DELAY_FAST : BOT_DELAY);
}

/** 轮到人类。碰/杠/和 要给倒计时，超时自动过。 */
function onHumanTurn() {
  const g = state.game;
  if (!g || !g.waiting) return;
  const [who] = g.waiting;
  if (who !== 'react') return;
  ui.startCountdown(REACT_SECONDS, () => {
    const cur = state.game;
    if (!cur || cur.over || !cur.waiting) return;
    if (cur.waiting[0] !== 'react' || cur.waiting[1] !== cur.human) return; // 已经做过动作了
    applyHuman({ kind: 'pass', tile: -1, suit: '' });
  });
}

/* ---------- 人类操作 ---------- */
function onTile(idx) {
  const g = state.game;
  if (!g) return;
  if (g.over) {
    ui.toast('本局结束了，点「再来一局」');
    return;
  }
  const view = buildView();
  if (!view.canAct) {
    if (view.canReact) ui.toast('先决定碰 / 杠 / 和（或点「过」）');
    else ui.toast('还没轮到你出牌');
    return;
  }
  if (!view.legalDiscards.includes(idx)) {
    const p = g.players[g.human];
    const stillVoid = p.void !== null && suitOf(idx) === p.void;
    ui.toast(stillVoid ? `必须先打完${SUIT_NAMES[p.void]}才能打别门` : '这张不能打');
    return;
  }
  state.selected = state.selected === idx ? null : idx;
  render();
}

function onBlank() {
  const g = state.game;
  if (!g || g.over) return;
  const view = buildView();
  if (!view.canAct) return;
  if (state.selected === null) {
    ui.toast('先点一张手牌');
    return;
  }
  applyHuman({ kind: 'discard', tile: state.selected, suit: '' });
}

function onAction(a) {
  const g = state.game;
  if (!g || g.over) return;
  if (a.kind === 'discard-selected') {
    if (state.selected === null) {
      ui.toast('先点一张手牌');
      return;
    }
    applyHuman({ kind: 'discard', tile: state.selected, suit: '' });
    return;
  }
  if (a.kind === 'noop') return;
  applyHuman(a);
}

/** 人的动作统一走这里：清倒计时 → 单步落地 → 清选中 → 继续推进。 */
function applyHuman(action) {
  const g = state.game;
  if (!g || g.over) return;
  ui.stopCountdown();
  state.selected = null;
  try {
    g.step(action);
  } catch (err) {
    ui.toast('这一步走不了，换一个吧');
    // eslint-disable-next-line no-console
    console.error('[mahjong] 非法动作', action, err);
    render();
    return;
  }
  render();
  kick();
}

/* ---------- 开一局 ---------- */
function readSeed() {
  const v = new URLSearchParams(location.search).get('seed');
  if (v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.abs(Math.trunc(n)) : null;
}

function startSession() {
  stopAll();
  state.totals = [0, 0, 0, 0];
  state.handNo = 0;
  state.baseSeed = readSeed();
  state.settled = false;
  state.selected = null;
  ui.hideResult();
  ui.setPanelOpen(false);
  startNextHand();
}

function startNextHand() {
  stopAll();
  state.handNo += 1;
  state.settled = false;
  state.selected = null;
  adviceKey = null;
  ui.hideResult();

  const base = state.baseSeed;
  const seed =
    base === null
      ? // 每局换一副牌：同一天连开也不会总是同一手
        (Date.now() ^ (state.handNo * 2654435761)) >>> 0
      : (base + (state.handNo - 1) * 7919) >>> 0;

  state.game = newGame(seed, 0);
  state.game.prepareAiVoids();
  render();
  kick();
}

function finishHand() {
  const g = state.game;
  if (!g || state.settled) return;
  state.settled = true;
  clearBotTimer();
  ui.stopCountdown();
  for (let i = 0; i < 4; i++) state.totals[i] += g.players[i].score;
  state.selected = null;
  render();
  ui.showResult({ game: g, handNo: state.handNo, totals: state.totals });
}

/* ---------- 启动 ---------- */
startSession();

// 调试钩子：浏览器里能直接看状态 / 手动推进（HANDOFF 里写了用法）
window.__mahjong = {
  state,
  ui,
  start: startSession,
  next: startNextHand,
  act: applyHuman,
  kick,
  view: () => buildView(),
};

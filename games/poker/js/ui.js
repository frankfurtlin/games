/**
 * 渲染与交互（只碰 DOM，不含牌局规则）。
 * main.js 负责会话、定时器与 AI；这里只把 session 画出来，并把点击翻译成动作。
 */

import { cardLabel } from './deck.js';
import { STREET_NAMES } from './engine.js';
import { STYLES } from './ai.js';

const SEAT_NAMES = ['你', '对手 A', '对手 B', '对手 C'];

const SUIT_PATHS = {
  s: 'M12 2.2c2.4 3.6 6.6 6 6.6 9.6 0 2.2-1.7 3.9-3.8 3.9-1.1 0-2.1-.4-2.8-1.1.2 1.9 1 3.5 2.2 4.8H9.8c1.2-1.3 2-2.9 2.2-4.8-.7.7-1.7 1.1-2.8 1.1-2.1 0-3.8-1.7-3.8-3.9C5.4 8.2 9.6 5.8 12 2.2z',
  h: 'M12 21.2l-1.3-1.2C6 15.9 3 13.2 3 9.9 3 7.2 5.1 5 7.8 5c1.6 0 3.1.8 4.2 2.1C13.1 5.8 14.6 5 16.2 5 18.9 5 21 7.2 21 9.9c0 3.3-3 6-7.7 10.1L12 21.2z',
  d: 'M12 2.3l7.2 9.7-7.2 9.7-7.2-9.7 7.2-9.7z',
  c: 'M12 2.6c1.9 0 3.4 1.5 3.4 3.4 0 .5-.1 1-.3 1.4 1.7.2 3.1 1.7 3.1 3.5 0 2-1.6 3.5-3.5 3.5-1.2 0-2.3-.6-2.9-1.6.3 1.7 1 3.2 2 4.5H8.2c1-1.3 1.7-2.8 2-4.5-.6 1-1.7 1.6-2.9 1.6-1.9 0-3.5-1.5-3.5-3.5 0-1.8 1.4-3.3 3.1-3.5-.2-.4-.3-.9-.3-1.4 0-1.9 1.5-3.4 3.4-3.4z',
};

const SUIT_NAMES = { s: '黑桃', h: '红桃', d: '方块', c: '梅花' };
const POSITION_NAMES = { button: '按钮', sb: '小盲', bb: '大盲', utg: '前位' };

function suitSvg(suit, cls = 'suit') {
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${SUIT_PATHS[suit] || SUIT_PATHS.s}"/></svg>`;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => {
    if (ch === '&') return '&amp;';
    if (ch === '<') return '&lt;';
    if (ch === '>') return '&gt;';
    if (ch === '"') return '&quot;';
    return '&#39;';
  });
}

export function seatName(seat) {
  return SEAT_NAMES[seat] || `座位 ${seat}`;
}

function cardHtml(code, opts = {}) {
  const { back = false, dim = false, empty = false } = opts;
  if (empty) return '<div class="card card-empty" aria-hidden="true"></div>';
  if (back) {
    return `<div class="card card-back" aria-hidden="true">${suitSvg('s', 'suit back-mark')}</div>`;
  }
  const label = cardLabel(code);
  return `<div class="card${label.red ? ' red' : ''}${dim ? ' dim' : ''}" aria-label="${label.text}">
    <span class="card-rank">${label.rank}</span>
    <span class="card-suit">${suitSvg(code[1])}</span>
  </div>`;
}

function positionOf(hand, seat) {
  if (!hand) return '';
  if (hand.button === seat) return POSITION_NAMES.button;
  if (hand.sbIdx === seat) return POSITION_NAMES.sb;
  if (hand.bbIdx === seat) return POSITION_NAMES.bb;
  return POSITION_NAMES.utg;
}

export function createUI(handlers) {
  const el = (id) => document.getElementById(id);
  const els = {
    handCount: el('handCount'),
    heroStack: el('heroStack'),
    resetBtn: el('resetBtn'),
    potValue: el('potValue'),
    board: el('board'),
    streetLabel: el('streetLabel'),
    seats: el('seats'),
    banner: el('banner'),
    actions: el('actions'),
    raiseRow: el('raiseRow'),
    raiseTo: el('raiseTo'),
    raiseSlider: el('raiseSlider'),
    raiseQuick: el('raiseQuick'),
    confirmRaiseBtn: el('confirmRaiseBtn'),
    hintRow: el('hintRow'),
    oppTag: el('oppTag'),
    eqValue: el('eqValue'),
    eqFill: el('eqFill'),
    eqMark: el('eqMark'),
    eqNote: el('eqNote'),
    oddsValue: el('oddsValue'),
    evValue: el('evValue'),
    adviceBadge: el('adviceBadge'),
    adviceText: el('adviceText'),
    logList: el('logList'),
    logCount: el('logCount'),
    logToggle: el('logToggle'),
    logPanel: el('logPanel'),
    resultPop: el('resultPop'),
    resultKicker: el('resultKicker'),
    resultTitle: el('resultTitle'),
    resultSub: el('resultSub'),
    resultRows: el('resultRows'),
    resultTip: el('resultTip'),
    resultTimerBar: el('resultTimerBar'),
    nextHandBtn: el('nextHandBtn'),
    resultResetBtn: el('resultResetBtn'),
    overlay: el('overlay'),
    summaryTitle: el('summaryTitle'),
    summarySub: el('summarySub'),
    summaryGrid: el('summaryGrid'),
    restartBtn: el('restartBtn'),
    stayBtn: el('stayBtn'),
  };

  let raiseOpen = false;
  let raiseValue = 0;
  let lastActionKey = '';
  let logCount = 0;

  // ---------- 动作栏 ----------
  function heroTurn(session) {
    const h = session.hand;
    return Boolean(h && !h.result && h.toAct === 0);
  }

  function actionKey(session) {
    const h = session.hand;
    if (!h) return `none|${session.phase}`;
    if (h.result) return `result|${session.handNo}`;
    const legal = h
      .legalActions()
      .map((a) => `${a.kind}:${a.amount}:${a.isAllin ? 1 : 0}`)
      .join(',');
    return `${session.handNo}|${h.street}|${h.toAct}|${legal}`;
  }

  function clampRaise(session) {
    const h = session.hand;
    const min = h ? h.minRaiseTo() : null;
    const max = h ? h.maxRaiseTo() : null;
    if (min === null || max === null) return null;
    const value = Math.max(min, Math.min(max, Math.round(raiseValue || min)));
    return { min, max, value };
  }

  function syncRaiseRow(session) {
    const h = session.hand;
    const turn = heroTurn(session);
    if (!turn || !raiseOpen) {
      els.raiseRow.hidden = true;
      return;
    }
    const range = clampRaise(session);
    if (!range) {
      els.raiseRow.hidden = true;
      return;
    }
    raiseValue = range.value;
    els.raiseRow.hidden = false;
    els.raiseSlider.min = String(range.min);
    els.raiseSlider.max = String(range.max);
    els.raiseSlider.step = '1';
    els.raiseSlider.value = String(range.value);
    els.raiseTo.textContent = `${range.value}（范围 ${range.min}–${range.max}）`;
    const potTarget = Math.min(range.max, Math.max(range.min, Math.round(h.currentBet + h.pot)));
    els.raiseQuick.innerHTML = `
      <button type="button" class="chip" data-amount="${range.min}">最小 ${range.min}</button>
      <button type="button" class="chip" data-amount="${potTarget}">底池 ${potTarget}</button>
      <button type="button" class="chip" data-amount="${range.max}">全下 ${range.max}</button>
    `;
  }

  function renderActions(session) {
    const h = session.hand;
    const turn = heroTurn(session);
    els.actions.innerHTML = '';

    if (!h) {
      els.actions.innerHTML = '<div class="waiting">准备发牌…</div>';
      els.raiseRow.hidden = true;
      return;
    }
    if (session.phase === 'result' || h.result) {
      els.actions.innerHTML = '';
      els.raiseRow.hidden = true;
      return;
    }
    if (!turn) {
      const who = h.toAct === null ? '' : seatName(h.toAct);
      els.actions.innerHTML = `<div class="waiting"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>${escapeHtml(who)} 正在思考…</div>`;
      els.raiseRow.hidden = true;
      return;
    }

    const legal = h.legalActions();
    const toCall = h.currentBet - h.streetBet[0];
    const call = legal.find((a) => a.kind === 'call');
    const raises = legal.filter((a) => a.kind === 'raise');
    const maxTo = raises.length ? Math.max(...raises.map((a) => a.amount)) : 0;
    const parts = [];

    parts.push(`<button class="btn btn-fold" type="button" data-act="fold">弃牌<kbd>F</kbd></button>`);
    if (toCall > 0 && call) {
      parts.push(
        `<button class="btn btn-main" type="button" data-act="call">跟注 ${call.amount}${call.isAllin ? '（全下）' : ''}<kbd>C</kbd></button>`,
      );
    } else {
      parts.push(`<button class="btn btn-main" type="button" data-act="check">过牌<kbd>C</kbd></button>`);
    }
    if (raises.length) {
      parts.push(`<button class="btn btn-raise" type="button" data-act="raise">加注<kbd>R</kbd></button>`);
      parts.push(
        `<button class="btn btn-allin" type="button" data-act="allin">全下 ${maxTo}<kbd>A</kbd></button>`,
      );
    }
    els.actions.innerHTML = parts.join('');
    syncRaiseRow(session);
  }

  // ---------- 牌桌 ----------
  function renderBoard(session) {
    const h = session.hand;
    const board = h ? h.board : [];
    const cards = [];
    for (let i = 0; i < 5; i += 1) {
      cards.push(board[i] ? cardHtml(board[i]) : cardHtml(null, { empty: true }));
    }
    els.board.innerHTML = cards.join('');
    els.potValue.textContent = String(h ? h.pot : 0);
    els.streetLabel.textContent = h ? STREET_NAMES[h.street] : '等待发牌';
    if (h) {
      const heroPos = positionOf(h, 0);
      els.banner.textContent = `第 ${session.handNo} 手 · 你在${heroPos}`;
    } else {
      els.banner.textContent = '';
    }
  }

  function renderSeats(session) {
    const h = session.hand;
    const html = [];
    for (let i = 0; i < 4; i += 1) {
      const isHero = i === 0;
      const folded = h ? h.folded[i] : false;
      const allIn = h ? h.allIn[i] : false;
      const active = Boolean(h && !h.result && h.toAct === i);
      const stack = h ? h.stacks[i] : session.stacks[i];
      const styleKey = session.styles[i];
      const style = styleKey ? STYLES[styleKey] : null;
      const hole = h ? h.holes[i] : null;
      const showdown = Boolean(h && h.result && h.result.showdown);
      const showCards = Boolean(hole) && (isHero || (showdown && h.inHand[i]));
      let cardsHtml = '';
      if (hole) {
        cardsHtml = showCards
          ? hole.map((c) => cardHtml(c, { dim: folded })).join('')
          : cardHtml(null, { back: true }) + cardHtml(null, { back: true });
      } else {
        cardsHtml = cardHtml(null, { empty: true }) + cardHtml(null, { empty: true });
      }

      const pos = positionOf(h, i);
      const isButton = Boolean(h && h.button === i);
      const lastAction = h && h.lastAction[i] ? h.lastAction[i].label : '';
      const net = h && h.result ? h.result.payouts[i] - h.contrib[i] : 0;
      const win = Boolean(h && h.result && h.result.payouts[i] > 0);

      const cls = [
        'seat',
        `seat-${i}`,
        isHero ? 'is-hero' : '',
        folded ? 'is-folded' : '',
        active ? 'is-active' : '',
        allIn ? 'is-allin' : '',
        win && h.result ? 'is-winner' : '',
      ]
        .filter(Boolean)
        .join(' ');

      const bet = h ? h.totalBet[i] : 0;
      const tags = [];
      if (pos) tags.push(`<span class="seat-pos">${pos}</span>`);
      if (allIn) tags.push('<span class="seat-pos allin">全下</span>');
      const styleTag = !isHero && style ? `<span class="seat-style">${style.short || style.label}</span>` : '';
      const tagsHtml = `${tags.join('')}${styleTag}`;

      html.push(`
        <div class="${cls}">
          ${isButton ? '<span class="dealer" title="按钮位">D</span>' : ''}
          <div class="seat-head">
            <span class="seat-name">${escapeHtml(seatName(i))}</span>
            <span class="seat-tags">${tagsHtml}</span>
          </div>
          <div class="seat-cards">${cardsHtml}</div>
          <div class="seat-foot">
            <span class="seat-stack${stack === 0 ? ' broke' : ''}">${stack}</span>
            ${bet > 0 ? `<span class="seat-bet">投入 ${bet}</span>` : ''}
          </div>
          ${lastAction && !h.result ? `<div class="seat-action">${escapeHtml(lastAction)}</div>` : ''}
          ${h && h.result && net !== 0 ? `<div class="seat-net ${net > 0 ? 'pos' : 'neg'}">${net > 0 ? '+' : ''}${net}</div>` : ''}
        </div>
      `);
    }
    els.seats.innerHTML = html.join('');
  }

  function renderHud(session) {
    const stack = session.hand ? session.hand.stacks[0] : session.stacks[0];
    els.handCount.textContent = `${session.handNo} / ${session.maxHands}`;
    els.heroStack.textContent = String(stack);
    els.heroStack.classList.toggle('low', stack > 0 && stack < 20);
    els.heroStack.classList.toggle('broke', stack <= 0);
  }

  function renderResult(session) {
    const h = session.hand;
    if (!h || !h.result) {
      els.resultPop.hidden = true;
      return;
    }
    const r = h.result;
    const heroNet = r.payouts[0] - h.contrib[0];
    const winners = r.winners.filter((w) => w !== null && w !== undefined);
    const heroWins = winners.includes(0);
    const split = winners.length > 1 && r.tie;

    els.resultPop.hidden = false;
    els.resultKicker.textContent = `第 ${session.handNo} 手结算`;

    let title;
    if (!winners.length) title = '无人获胜';
    else if (split && heroWins) title = '你与对手平分底池';
    else if (split) title = `${winners.map(seatName).join('、')} 平分底池`;
    else if (heroWins) title = `你赢得底池 ${r.payouts[0]}`;
    else title = `${winners.map(seatName).join('、')} 赢得底池`;
    els.resultTitle.textContent = title;

    const rankText = winners
      .map((w) => (r.ranks && r.ranks[w] ? `${seatName(w)} · ${r.ranks[w]}` : seatName(w)))
      .join('，');
    els.resultSub.textContent = r.showdown
      ? `${rankText} · 底池 ${r.pot}`
      : `${winners.length ? seatName(winners[0]) : '—'} 收下底池 ${r.pot}（其他人都弃牌）`;

    const rows = [];
    for (let i = 0; i < 4; i += 1) {
      if (!h.inHand[i] && h.contrib[i] === 0) continue;
      const net = r.payouts[i] - h.contrib[i];
      const handName = r.ranks && r.ranks[i] ? `<span class="row-hand">${r.ranks[i]}</span>` : '';
      const style = session.styles[i] ? `<span class="row-style">${STYLES[session.styles[i]].label}</span>` : '';
      rows.push(`
        <li class="${winners.includes(i) ? 'row-win' : ''}">
          <span class="row-who">${escapeHtml(seatName(i))}${style}</span>
          ${handName}
          <span class="row-net ${net > 0 ? 'pos' : net < 0 ? 'neg' : ''}">${net > 0 ? '+' : ''}${net}</span>
        </li>
      `);
    }
    els.resultRows.innerHTML = rows.join('');

    const autoNext = session.phase !== 'over';
    els.resultTip.textContent = autoNext
      ? '即将自动开始下一手，也可以直接点「下一手」'
      : '本局结束';
    els.nextHandBtn.disabled = !autoNext;
    els.resultTimerBar.style.animation = 'none';
    // 强制重排以重启动画
    void els.resultTimerBar.offsetWidth;
    els.resultTimerBar.style.animation = autoNext ? 'resultCountdown 3s linear forwards' : 'none';
  }

  // ---------- 对外 ----------
  function render(session) {
    renderHud(session);
    renderBoard(session);
    renderSeats(session);
    const key = actionKey(session);
    if (key !== lastActionKey) {
      lastActionKey = key;
      raiseOpen = false;
      raiseValue = 0;
      renderActions(session);
    } else {
      syncRaiseRow(session);
    }
    renderResult(session);
    if (session.hint) els.hintRow.textContent = session.hint;
  }

  function renderEquity(view) {
    const state = view.state;
    els.oppTag.textContent = view.opponents ? `对手 ${view.opponents}` : '对手 —';

    if (state === 'idle' || state === 'folded') {
      els.eqValue.textContent = '—';
      els.eqFill.style.width = '0%';
      els.eqMark.style.left = '0%';
      els.oddsValue.textContent = '—';
      els.evValue.textContent = '—';
      els.evValue.className = '';
      els.adviceBadge.textContent = '等待';
      els.adviceBadge.className = 'advice-badge muted';
      els.adviceText.textContent =
        state === 'folded' ? '你已弃牌，本手不再计算胜率。' : '轮到你时给出跟注 / 加注 / 弃牌的数学建议。';
      els.eqNote.textContent =
        state === 'folded' ? '已弃牌' : view.ended ? '本手结束' : '等待发牌…';
      return;
    }

    if (state === 'loading') {
      els.eqNote.textContent = '蒙特卡洛计算中…';
      els.adviceBadge.textContent = '计算中';
      els.adviceBadge.className = 'advice-badge muted';
      els.adviceText.textContent = '正在抽样补齐公共牌与对手手牌。';
      return;
    }

    // state === 'ready'
    const eq = view.equity;
    const pct = Math.round(eq.equity * 1000) / 10;
    const oddsPct = Math.round(view.potOdds * 1000) / 10;
    els.eqValue.textContent = `${pct.toFixed(1)}%`;
    els.eqFill.style.width = `${Math.min(100, Math.max(0, pct))}%`;
    els.eqFill.className = `bar-fill ${eq.equity >= view.potOdds ? 'good' : 'bad'}`;
    els.eqMark.style.left = `${Math.min(100, Math.max(0, oddsPct))}%`;
    els.oddsValue.textContent = view.toCall > 0 ? `${oddsPct.toFixed(1)}%` : '无需跟注';
    const ev = view.ev;
    els.evValue.textContent = view.toCall > 0 ? `${ev >= 0 ? '+' : ''}${ev.toFixed(1)}` : '—';
    els.evValue.className = view.toCall > 0 ? (ev >= 0 ? 'pos' : 'neg') : '';
    if (!view.advice) {
      els.adviceBadge.textContent = '等待';
      els.adviceBadge.className = 'advice-badge muted';
      els.adviceText.textContent = '轮到你时给出跟注 / 加注 / 弃牌的数学建议。';
    } else {
      els.adviceBadge.textContent = view.advice.label;
      els.adviceBadge.className = `advice-badge ${
        view.advice.action === 'fold' ? 'bad' : view.advice.action === 'raise' ? 'good' : view.advice.action === 'call' ? 'accent' : 'muted'
      }`;
      els.adviceText.textContent = view.advice.reason;
    }
    const iters = eq.iters >= 1000 ? `${(eq.iters / 1000).toFixed(eq.iters % 1000 === 0 ? 0 : 1)}k` : String(eq.iters);
    els.eqNote.textContent = `蒙特卡洛 ${iters} 次 · 已计入 ${view.opponents} 名对手`;
  }

  function appendLog(entry) {
    const li = document.createElement('li');
    const cls = ['log-item'];
    if (entry.seat === 0) cls.push('mine');
    if (entry.kind) cls.push(`log-${entry.kind}`);
    li.className = cls.join(' ');
    const parts = [];
    if (entry.street) parts.push(`<span class="log-street">${escapeHtml(entry.street)}</span>`);
    if (entry.who) parts.push(`<b class="log-who">${escapeHtml(entry.who)}</b>`);
    parts.push(`<span class="log-text">${escapeHtml(entry.text)}</span>`);
    li.innerHTML = parts.join('');
    els.logList.appendChild(li);
    while (els.logList.children.length > 160) els.logList.removeChild(els.logList.firstChild);
    logCount += 1;
    els.logCount.textContent = String(logCount);
    els.logList.scrollTop = els.logList.scrollHeight;
  }

  function clearLog() {
    els.logList.innerHTML = '';
    logCount = 0;
    els.logCount.textContent = '0';
  }

  function hideResult() {
    els.resultPop.hidden = true;
  }

  function showSummary(session) {
    const heroStack = session.stacks[0];
    const net = heroStack - 200;
    const busted = heroStack <= 0;
    els.summaryTitle.textContent = busted ? '筹码见底' : `${session.maxHands} 手结束`;
    els.summarySub.textContent = `你打了 ${session.stats.hands} 手，最终筹码 ${heroStack}（初始 200，盲注 1/2）。`;
    const items = [
      ['手数', String(session.stats.hands)],
      ['最终筹码', String(heroStack)],
      ['净变化', `${net > 0 ? '+' : ''}${net}`],
      ['赢下手数', String(session.stats.wins)],
      ['摊牌次数', String(session.stats.showdowns)],
      ['平均每手', `${session.stats.hands ? (net / session.stats.hands).toFixed(1) : '0.0'}`],
    ];
    els.summaryGrid.innerHTML = items
      .map(
        ([label, value], idx) =>
          `<div class="summary-item"><span>${label}</span><b class="${idx === 2 ? (net > 0 ? 'pos' : net < 0 ? 'neg' : '') : ''}">${escapeHtml(value)}</b></div>`,
      )
      .join('');
    els.overlay.hidden = false;
  }

  function hideSummary() {
    els.overlay.hidden = true;
  }

  // ---------- 事件（只绑一次） ----------
  els.actions.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'raise') {
      const h = handlers.getSession().hand;
      if (!h) return;
      raiseOpen = true;
      raiseValue = h.minRaiseTo() || 0;
      syncRaiseRow(handlers.getSession());
      return;
    }
    if (act === 'allin') {
      const h = handlers.getSession().hand;
      if (!h) return;
      handlers.onAction({ kind: 'raise', amount: h.maxRaiseTo() });
      return;
    }
    handlers.onAction({ kind: act });
  });

  els.raiseSlider.addEventListener('input', () => {
    raiseValue = Number(els.raiseSlider.value) || 0;
    const session = handlers.getSession();
    if (!session.hand) return;
    const range = clampRaise(session);
    if (range) {
      raiseValue = range.value;
      els.raiseTo.textContent = `${range.value}（范围 ${range.min}–${range.max}）`;
    }
  });

  els.raiseQuick.addEventListener('click', (event) => {
    const chip = event.target.closest('button[data-amount]');
    if (!chip) return;
    raiseValue = Number(chip.dataset.amount) || 0;
    syncRaiseRow(handlers.getSession());
  });

  els.confirmRaiseBtn.addEventListener('click', () => {
    const session = handlers.getSession();
    const h = session.hand;
    if (!h || h.toAct !== 0) return;
    const range = clampRaise(session);
    if (!range) return;
    handlers.onAction({ kind: 'raise', amount: range.value });
    raiseOpen = false;
  });

  els.nextHandBtn.addEventListener('click', () => handlers.onNextHand());
  els.resultResetBtn.addEventListener('click', () => handlers.onReset());
  els.resetBtn.addEventListener('click', () => handlers.onReset());
  els.restartBtn.addEventListener('click', () => handlers.onReset());
  els.stayBtn.addEventListener('click', hideSummary);
  els.logToggle.addEventListener('click', () => {
    const collapsed = els.logPanel.classList.toggle('collapsed');
    els.logToggle.textContent = collapsed ? '展开' : '收起';
  });

  return {
    render,
    renderEquity,
    appendLog,
    clearLog,
    hideResult,
    showSummary,
    hideSummary,
    openRaise() {
      const session = handlers.getSession();
      const h = session.hand;
      if (!h || !heroTurn(session)) return;
      raiseOpen = true;
      raiseValue = h.minRaiseTo() || 0;
      syncRaiseRow(session);
      if (typeof els.raiseSlider.focus === 'function') els.raiseSlider.focus();
    },
    closeRaise() {
      raiseOpen = false;
      syncRaiseRow(handlers.getSession());
    },
    resetActionBar() {
      lastActionKey = '';
    },
  };
}

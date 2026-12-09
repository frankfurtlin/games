/* 渲染与交互层 —— 只认 engine/hand 算好的数据，自己不做规则判断。
 *
 * 设计约束：
 * - 牌面用 DOM + CSS 画（万=数字+「万」，条=竹节，筒=圆点），不引外链图片、不用 emoji。
 * - 事件全部用委托，只在构造时绑一次 —— 重开一局不会叠加监听。
 * - 所有 setTimeout / setInterval 都留句柄，stopCountdown() 能一次清干净。
 */
import { CN_NUMBERS, nameOf, tileAt, suitOf } from './tiles.js';
import { MELD_KIND_NAMES } from './engine.js';

const SEAT_NAMES = ['我', '下家', '对家', '上家'];
const SUIT_CN = { m: '万', s: '条', p: '筒' };

/* 3×3 网格里的点位（行, 列），按传统牌面形状摆 */
const MARK_LAYOUT = {
  1: [[2, 2]],
  2: [[1, 2], [3, 2]],
  3: [[1, 1], [2, 2], [3, 3]],
  4: [[1, 1], [1, 3], [3, 1], [3, 3]],
  5: [[1, 1], [1, 3], [2, 2], [3, 1], [3, 3]],
  6: [[1, 1], [1, 3], [2, 1], [2, 3], [3, 1], [3, 3]],
  7: [[1, 1], [1, 2], [1, 3], [2, 1], [2, 3], [3, 1], [3, 3]],
  8: [[1, 1], [1, 2], [1, 3], [2, 1], [2, 3], [3, 1], [3, 2], [3, 3]],
  9: [[1, 1], [1, 2], [1, 3], [2, 1], [2, 2], [2, 3], [3, 1], [3, 2], [3, 3]],
};

function faceHTML(idx) {
  const t = tileAt(idx);
  if (t.suit === 'm') {
    return `<span class="face face-m"><b>${CN_NUMBERS[t.rank]}</b><i>万</i></span>`;
  }
  const cls = t.suit === 's' ? 'bam' : 'dot';
  // 一张的牌（一条/一筒）是"一个大图案居中"：1×1 网格里不能再写 grid-area，
  // 否则行列 2 会落进隐式轨道，被 overflow 裁掉（第一版就是这么让一条变空白的）。
  const marks =
    t.rank === 1
      ? `<i class="${cls}"></i>`
      : MARK_LAYOUT[t.rank].map(([r, c]) => `<i class="${cls}" style="grid-area:${r}/${c}"></i>`).join('');
  return `<span class="face marks${t.rank === 1 ? ' n1' : ''}">${marks}</span>`;
}

/** 一张明牌。cls 追加类名，extra 追加 data-* 之类。 */
export function tileHTML(idx, cls = '', extra = '') {
  const t = tileAt(idx);
  return `<span class="tile t-${t.suit}${cls ? ` ${cls}` : ''}" data-idx="${idx}" title="${t.name}"${extra}>${faceHTML(idx)}</span>`;
}

/** 一张暗牌（别家手牌背面）。 */
export function backHTML(cls = '') {
  return `<span class="tile tile-back${cls ? ` ${cls}` : ''}" aria-hidden="true"></span>`;
}

const signed = (n) => (n > 0 ? `+${n}` : String(n));
const scoreClass = (n) => (n > 0 ? 'good' : n < 0 ? 'bad' : '');

function meldsHTML(p) {
  if (!p.melds.length) return '';
  const groups = p.melds
    .map((m) => {
      const n = m.kind === 'pong' ? 3 : 4;
      const tiles = new Array(n).fill(0).map(() => tileHTML(m.tile)).join('');
      const title = `${MELD_KIND_NAMES[m.kind] || m.kind} ${nameOf(m.tile)}`;
      return `<span class="meld${m.kind === 'pong' ? '' : ' kong'}" title="${title}">${tiles}</span>`;
    })
    .join('');
  return `<div class="seat-melds">${groups}</div>`;
}

function shantenText(n) {
  if (n === -1) return '已经能和';
  if (n === 0) return '听牌了';
  return `还差 ${n} 次换牌`;
}

export class UI {
  constructor(handlers) {
    this.h = handlers;
    const $ = (id) => document.getElementById(id);
    this.el = {
      statWall: $('statWall'),
      statHand: $('statHand'),
      statTotal: $('statTotal'),
      seats: [null, $('seat1'), $('seat2'), $('seat3')],
      seat0: $('seat0'),
      meHead: $('meHead'),
      hand: $('hand'),
      handWrap: $('handWrap'),
      handDrawn: $('handDrawn'),
      rivers: [$('river0'), $('river1'), $('river2'), $('river3')],
      hub: $('hub'),
      hubPhase: $('hubPhase'),
      hubHint: $('hubHint'),
      hubActions: $('hubActions'),
      countdown: $('countdown'),
      countdownBar: $('countdownBar'),
      panel: $('panel'),
      panelBody: $('panelBody'),
      table: $('table'),
      modal: $('modal'),
      modalTitle: $('modalTitle'),
      modalReason: $('modalReason'),
      modalBody: $('modalBody'),
      modalActions: $('modalActions'),
      toast: $('toast'),
      btnNew: $('btnNew'),
      btnRules: $('btnRules'),
      btnPanel: $('btnPanel'),
      btnPanelClose: $('btnPanelClose'),
    };
    this.view = null;
    this.cdTimer = null;
    this.cdTimeout = null;
    this.cdDeadline = 0;
    this.toastTimer = null;
    this.bind();
  }

  /* ---------- 事件（只绑一次） ---------- */
  bind() {
    const clickTile = (e) => {
      const t = e.target.closest('.tile');
      if (!t || t.classList.contains('tile-back')) return;
      this.h.onTile(Number(t.dataset.idx));
    };
    this.el.hand.addEventListener('click', clickTile);
    this.el.handDrawn.addEventListener('click', clickTile);

    this.el.hub.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-act]');
      if (!b || b.disabled) return;
      this.h.onAction(this.actionOf(b));
    });

    // 点桌面空白 = 打出已选中的那张
    this.el.table.addEventListener('click', (e) => {
      if (e.target.closest('.tile, button, .seat, .hub, .panel, .modal')) return;
      this.h.onBlank();
    });

    this.el.btnNew.addEventListener('click', () => this.h.onNew());
    this.el.btnRules.addEventListener('click', () => this.h.onRules());
    this.el.btnPanel.addEventListener('click', () => this.togglePanel());
    this.el.btnPanelClose.addEventListener('click', () => this.setPanelOpen(false));

    this.el.modal.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-modal]');
      if (b) {
        if (b.dataset.modal === 'replay') this.h.onReplay();
        else this.hideResult();
        return;
      }
      if (e.target === this.el.modal) this.hideResult();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!this.el.modal.hidden) {
        this.hideResult();
        return;
      }
      this.setPanelOpen(false);
    });
  }

  actionOf(btn) {
    const d = btn.dataset;
    if (d.act === 'discard-selected') return { kind: 'discard-selected' };
    return {
      kind: d.act,
      tile: d.tile === undefined ? -1 : Number(d.tile),
      suit: d.suit || '',
    };
  }

  /* ---------- 总渲染 ---------- */
  render(view) {
    this.view = view;
    const g = view.game;
    this.renderTopbar(view);
    for (const i of [1, 2, 3]) this.renderSeat(i, view);
    this.renderRivers(g);
    this.renderMe(view);
    this.renderHub(view);
    this.renderPanel(view);
  }

  renderTopbar(view) {
    const g = view.game;
    const me = g.human;
    this.el.statWall.textContent = String(g.wall.length);
    this.el.statHand.textContent = String(view.handNo);
    const total = view.totals[me];
    this.el.statTotal.textContent = signed(total);
    this.el.statTotal.className = scoreClass(total);
  }

  renderSeat(i, view) {
    const g = view.game;
    const p = g.players[i];
    const el = this.el.seats[i];
    if (!el) return;
    const isTurn = !g.over && g.turn === i && p.active;
    el.classList.toggle('turn', isTurn);
    el.classList.toggle('hu', p.hu);

    const tags = [];
    if (p.void) tags.push(`<span class="tag void">缺${SUIT_CN[p.void]}</span>`);
    if (p.hu) tags.push('<span class="tag hu">已和</span>');
    if (isTurn) tags.push('<span class="tag turn">出牌中</span>');

    const backs = new Array(Math.min(p.handCount, 8)).fill(0).map(() => backHTML()).join('');

    let head;
    if (p.hu && p.huInfo) {
      head = `${p.huInfo.how} · ${p.huInfo.types.join('/')} ×${p.huInfo.fan}`;
    } else {
      head = `${p.handCount} 张`;
    }

    el.innerHTML = `
      <div class="seat-head">
        <span class="name">${SEAT_NAMES[i]}</span>
        ${tags.join('')}
        <span class="spacer"></span>
        <span class="seat-score ${scoreClass(p.score)}">${signed(p.score)}</span>
      </div>
      ${meldsHTML(p)}
      <div class="seat-hand">
        <div class="backs">${backs}</div>
        <span class="hand-count">${head}</span>
      </div>`;
  }

  renderRivers(g) {
    const pendingFrom = g.pending ? g.pending.from : -1;
    for (let i = 0; i < 4; i++) {
      const el = this.el.rivers[i];
      if (!el) continue;
      const discards = g.players[i].discards;
      el.parentElement.dataset.empty = discards.length ? 'false' : 'true';
      el.innerHTML = discards
        .map((t, k) => {
          const isPending = i === pendingFrom && k === discards.length - 1;
          return tileHTML(t, isPending ? 'is-last' : '');
        })
        .join('');
      // 河越满越要看得到最新那张
      el.scrollTop = el.scrollHeight;
    }
  }

  renderMe(view) {
    const g = view.game;
    const p = g.players[g.human];
    const legal = new Set(view.canAct ? view.legalDiscards : []);

    // 头
    const tags = ['<span class="tag you">我</span>'];
    if (p.void) tags.push(`<span class="tag void">缺${SUIT_CN[p.void]}</span>`);
    if (p.hu && p.huInfo) {
      tags.push(`<span class="tag hu">${p.huInfo.how} · ${p.huInfo.types.join('/')} ×${p.huInfo.fan}</span>`);
    }
    let note = '';
    if (p.void) {
      let left = 0;
      for (let i = 0; i < p.hand.length; i++) if (p.hand[i] && suitOf(i) === p.void) left += p.hand[i];
      if (left) note = `还有 ${left} 张${SUIT_CN[p.void]}要打完，才能和牌`;
    }
    if (!note && view.canAct) note = '点一张牌选中，再点「打出」或桌面空白';

    this.el.meHead.innerHTML = `
      ${tags.join('')}
      <span class="spacer"></span>
      ${note ? `<span class="me-note">${note}</span>` : ''}
      <span class="seat-score ${scoreClass(p.score)}">${signed(p.score)}</span>`;

    // 手牌：刚摸的那张单独放右边
    const tiles = p.handTiles();
    const drawn = g.drawnTile();
    let hand = tiles;
    if (drawn !== null) {
      const k = hand.lastIndexOf(drawn);
      if (k >= 0) hand = hand.slice(0, k).concat(hand.slice(k + 1));
    }

    const clsFor = (idx) => {
      const cls = [];
      if (view.canAct) cls.push(legal.has(idx) ? 'playable' : 'disabled');
      if (view.selected === idx) cls.push('selected');
      if (view.bestIdx.has(idx)) cls.push('best');
      if (p.void && suitOf(idx) === p.void) cls.push('void-suit');
      return cls.join(' ');
    };

    this.el.hand.innerHTML = hand.map((t) => tileHTML(t, clsFor(t))).join('');
    this.el.handDrawn.innerHTML =
      drawn === null
        ? ''
        : `<span class="drawn-hint">刚摸</span>${tileHTML(drawn, clsFor(drawn))}`;

    // 手机上牌多要能滑到最后一张
    const wrap = this.el.handWrap;
    if (wrap.scrollWidth > wrap.clientWidth + 4) wrap.scrollLeft = wrap.scrollWidth;
  }

  renderHub(view) {
    const [phase, hint] = this.hubText(view);
    this.el.hubPhase.textContent = phase;
    this.el.hubHint.innerHTML = hint;
    this.el.hubActions.innerHTML = this.hubButtons(view).join('');
  }

  hubText(view) {
    const g = view.game;
    const waiting = g.waiting;
    if (g.over) return ['本局结束', g.result ? g.result.reason : ''];
    if (!waiting) return ['结算中', ''];

    const [who, idx] = waiting;
    if (who === 'void') {
      return idx === g.human
        ? ['定缺', '选一门手里最少、不打算要的牌']
        : ['定缺中', `${SEAT_NAMES[idx]} 正在定缺`];
    }
    if (who === 'react') {
      return idx === g.human
        ? ['等你决定', '可以碰 / 杠 / 和，超时自动过']
        : ['等他家决定', `${SEAT_NAMES[idx]} 考虑中`];
    }
    if (idx === g.human) {
      const sel = view.selected;
      return [
        '轮到你',
        sel === null
          ? '点一张手牌选中，再点桌面空白打出'
          : `已选 <b>${nameOf(sel)}</b>，点「打出」或桌面空白`,
      ];
    }
    if (g.players[g.human].hu) return ['等他们打完', '你已和牌，其余家血战到底'];
    return ['他家回合', `${SEAT_NAMES[idx]} 摸打中`];
  }

  hubButtons(view) {
    const g = view.game;
    if (g.over) {
      return ['<button type="button" class="btn primary" data-act="noop" disabled>本局结束</button>'];
    }
    const out = [];
    if (view.needVoid) {
      for (const s of ['m', 's', 'p']) {
        out.push(
          `<button type="button" class="btn" data-act="void" data-suit="${s}">缺${SUIT_CN[s]}</button>`,
        );
      }
      return out;
    }

    const p = g.players[g.human];
    const opts = view.options;

    if (view.canReact) {
      const hu = opts.find((a) => a.kind === 'hu');
      if (hu) out.push('<button type="button" class="btn hu" data-act="hu" data-tile="-1">和</button>');
      for (const a of opts.filter((x) => x.kind === 'kong')) {
        out.push(
          `<button type="button" class="btn kong" data-act="kong" data-tile="${a.tile}">杠 ${nameOf(a.tile)}</button>`,
        );
      }
      for (const a of opts.filter((x) => x.kind === 'pong')) {
        out.push(
          `<button type="button" class="btn pong" data-act="pong" data-tile="${a.tile}">碰 ${nameOf(a.tile)}</button>`,
        );
      }
      out.push('<button type="button" class="btn ghost" data-act="pass">过</button>');
      return out;
    }

    if (view.canAct) {
      if (opts.some((a) => a.kind === 'hu')) {
        out.push('<button type="button" class="btn hu" data-act="hu" data-tile="-1">自摸和牌</button>');
      }
      for (const a of opts.filter((x) => x.kind === 'kong')) {
        const isBukong = p.melds.some((m) => m.kind === 'pong' && m.tile === a.tile);
        out.push(
          `<button type="button" class="btn kong" data-act="kong" data-tile="${a.tile}">${
            isBukong ? '补杠' : '暗杠'
          } ${nameOf(a.tile)}</button>`,
        );
      }
      if (view.selected !== null) {
        out.push(
          `<button type="button" class="btn primary" data-act="discard-selected">打出 ${nameOf(
            view.selected,
          )}</button>`,
        );
      } else {
        out.push('<button type="button" class="btn ghost" data-act="noop" disabled>选一张牌</button>');
      }
      return out;
    }

    return ['<button type="button" class="btn ghost" data-act="noop" disabled>等待</button>'];
  }

  /* ---------- 分析面板 ---------- */
  renderPanel(view) {
    const body = this.el.panelBody;
    const keepScroll = body.scrollTop;
    body.innerHTML = this.panelHTML(view);
    body.scrollTop = keepScroll;
  }

  panelHTML(view) {
    const g = view.game;
    const p = g.players[g.human];
    const adv = view.advice;
    const canDiscard = view.canAct;
    const top = adv.discards.length ? adv.discards[0] : null;
    const bestIdx = view.bestIdx;
    const ukeireDetail = canDiscard && top ? top.ukeire_detail : adv.ukeire_detail;
    const ukeireTotal = canDiscard && top ? top.ukeire : adv.ukeire;
    const ukeireFrom = canDiscard
      ? top
        ? `打${nameOf(top.idx)}之后`
        : ''
      : '接下来摸到';

    const parts = [];

    /* 指标 */
    const shantenCls = adv.shanten <= 0 ? 'accent' : '';
    parts.push(`
      <div class="metric-row">
        <div class="metric">
          <span class="metric-label">向听</span>
          <b class="metric-value ${shantenCls}">${adv.shanten === -1 ? '和' : adv.shanten}</b>
          <span class="metric-note">${shantenText(adv.shanten)}</span>
        </div>
        <div class="metric">
          <span class="metric-label">有效进张</span>
          <b class="metric-value">${ukeireTotal}</b>
          <span class="metric-note">张 · ${ukeireFrom || '当前手牌'}</span>
        </div>
      </div>`);

    /* 进张明细 */
    const ukeireTiles = ukeireDetail.length
      ? ukeireDetail
          .map(
            (d) =>
              `<span class="ukeire-item" title="${nameOf(d.idx)} 进${d.shanten}向听">${tileHTML(
                d.idx,
              )}<i>×${d.count}</i></span>`,
          )
          .join('')
      : `<span class="empty">${
          adv.shanten === -1 ? '已经能和，不需要再进张' : '暂时没有能推进向听的牌'
        }</span>`;
    parts.push(`
      <div class="sec">
        <h3>能推进向听的牌 <em>${ukeireTotal} 张</em>
          ${ukeireFrom ? `<span class="hint">${ukeireFrom}</span>` : ''}
        </h3>
        <div class="ukeire">${ukeireTiles}</div>
      </div>`);

    /* 推荐打哪张 */
    if (canDiscard && top) {
      const best = adv.discards.filter((r) => bestIdx.has(r.idx));
      const names = best.map((r) => nameOf(r.idx)).join(' / ');
      parts.push(`
        <div class="rec">
          ${best.slice(0, 2).map((r) => tileHTML(r.idx)).join('')}
          <div class="rec-text">
            <b>打 ${names}</b>
            <small>打后 ${top.shanten} 向听 · 进张 ${top.ukeire} 张${
              best.length > 1 ? ' · 并列，打哪张都一样' : ''
            }</small>
          </div>
        </div>`);
    }

    /* 每张对比 */
    if (canDiscard && adv.discards.length) {
      const bestShanten = top.shanten;
      const maxUkeire = Math.max(...adv.discards.map((r) => r.ukeire));
      const rows = adv.discards
        .map((r) => {
          const isBest = bestIdx.has(r.idx);
          const stCls = r.shanten === bestShanten ? 'good' : r.shanten < 0 ? 'good' : '';
          const ukCls = r.ukeire === maxUkeire && r.ukeire > 0 ? 'good' : r.ukeire === 0 ? 'bad' : '';
          return `<tr class="${isBest ? 'top' : ''}">
            <td>${tileHTML(r.idx)}</td>
            <td class="num ${stCls}">${r.shanten}</td>
            <td class="num ${ukCls}">${r.ukeire}</td>
          </tr>`;
        })
        .join('');
      parts.push(`
        <div class="sec">
          <h3>每张可打牌的对比</h3>
          <table class="cmp">
            <thead><tr><th>打这张</th><th>向听</th><th>进张</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>`);
    } else if (!canDiscard && !p.hu) {
      parts.push(
        `<div class="note">现在等别家出牌，上面的向听和进张按你的 13 张实时算；轮到你摸牌后会给出每张牌的对比。</div>`,
      );
    }

    /* 口径 + 定缺提示 */
    let voidNote = '';
    if (p.void) {
      let left = 0;
      for (let i = 0; i < p.hand.length; i++) if (p.hand[i] && suitOf(i) === p.void) left += p.hand[i];
      voidNote = left
        ? `<br />手里还有 <b>${left}</b> 张${SUIT_CN[p.void]}，必须先打完才能打别门、也才能和牌。`
        : `<br />缺门（${SUIT_CN[p.void]}）已经打完。`;
    }
    parts.push(`
      <div class="note">
        进张口径：<b>4 − 河里明牌 − 亮出的面子 − 自己手里</b>；别家手里不扣（那是未知信息）。
        ${voidNote}
      </div>`);

    /* 最近动作 */
    const log = g
      .recentLog(6)
      .slice()
      .reverse()
      .map(
        (e) =>
          `<div class="log-line k-${e.kind}"><b>${
            e.player < 0 ? '系统' : SEAT_NAMES[e.player]
          }</b><span>${e.action}</span></div>`,
      )
      .join('');
    parts.push(`<div class="sec"><h3>最近动作</h3><div class="log">${log}</div></div>`);

    return parts.join('');
  }

  /* ---------- 倒计时 ---------- */
  startCountdown(seconds, onTimeout) {
    this.stopCountdown();
    const bar = this.el.countdownBar;
    this.el.countdown.hidden = false;
    bar.style.transition = 'none';
    bar.style.transform = 'scaleX(1)';
    bar.getBoundingClientRect(); // 强制回流，让下面的过渡真的从 1 开始
    bar.style.transition = `transform ${seconds}s linear`;
    bar.style.transform = 'scaleX(0)';

    this.cdDeadline = Date.now() + seconds * 1000;
    this.cdTimer = setInterval(() => {
      const left = Math.max(0, Math.ceil((this.cdDeadline - Date.now()) / 1000));
      const t = document.getElementById('cdText');
      if (t) t.textContent = String(left);
    }, 200);
    this.cdTimeout = setTimeout(() => {
      this.stopCountdown();
      onTimeout();
    }, seconds * 1000);
  }

  stopCountdown() {
    if (this.cdTimer) {
      clearInterval(this.cdTimer);
      this.cdTimer = null;
    }
    if (this.cdTimeout) {
      clearTimeout(this.cdTimeout);
      this.cdTimeout = null;
    }
    if (this.el.countdown) {
      this.el.countdown.hidden = true;
      this.el.countdownBar.style.transition = 'none';
      this.el.countdownBar.style.transform = 'scaleX(1)';
    }
  }

  /* ---------- 提示 / 弹窗 ---------- */
  toast(msg, ms = 2200) {
    const el = this.el.toast;
    el.textContent = msg;
    el.hidden = false;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      el.hidden = true;
      this.toastTimer = null;
    }, ms);
  }

  setPanelOpen(open) {
    this.el.panel.classList.toggle('open', open);
    this.el.btnPanel.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  togglePanel() {
    this.setPanelOpen(!this.el.panel.classList.contains('open'));
  }

  showResult({ game, handNo, totals }) {
    const g = game;
    this.el.modalTitle.textContent = `第 ${handNo} 局 · ${g.result ? g.result.reason : '结束'}`;
    this.el.modalReason.textContent = '本局得分与累计（血战到底：已和的家照赔）';

    const rows = g.players
      .map((p) => {
        const info = p.huInfo;
        const detail = p.hu
          ? `<b>${info.how}</b><div class="types">${info.types.join(' / ')} ×${info.fan}</div>`
          : '<span class="types">未和</span>';
        return `<tr class="${p.hu ? 'win' : ''} ${p.idx === g.human ? 'me' : ''}">
          <td>${p.idx === g.human ? '我' : SEAT_NAMES[p.idx]}</td>
          <td>${detail}</td>
          <td class="score ${scoreClass(p.score)}">${signed(p.score)}</td>
          <td class="score ${scoreClass(totals[p.idx])}">${signed(totals[p.idx])}</td>
        </tr>`;
      })
      .join('');

    const winners = g.players.filter((p) => p.hu);
    const hands = winners.length
      ? `<div class="sec" style="margin-top:14px">
          <h3>和牌手牌</h3>
          ${winners
            .map(
              (p) => `<div class="win-hand-row">
                <b class="win-hand-name">${p.idx === g.human ? '我' : SEAT_NAMES[p.idx]}</b>
                <span class="win-hand-tiles">
                  ${p.handTiles().map((t) => tileHTML(t)).join('')}
                  ${p.melds
                    .map(
                      (m) =>
                        `<span class="meld">${new Array(m.kind === 'pong' ? 3 : 4)
                          .fill(0)
                          .map(() => tileHTML(m.tile))
                          .join('')}</span>`,
                    )
                    .join('')}
                </span>
              </div>`,
            )
            .join('')}
        </div>`
      : '';

    this.el.modalBody.innerHTML = `
      <table class="result-table">
        <thead><tr><th>座位</th><th>和牌情况</th><th style="text-align:right">本局</th><th style="text-align:right">累计</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      ${hands}`;

    this.el.modalActions.innerHTML = `
      <button type="button" class="btn primary" data-modal="replay">再来一局</button>
      <button type="button" class="btn ghost" data-modal="close">看看牌桌</button>`;

    this.el.modal.hidden = false;
  }

  hideResult() {
    this.el.modal.hidden = true;
  }

  showRules() {
    this.el.modalTitle.textContent = '规则（v1）';
    this.el.modalReason.textContent = '四川麻将 · 血战到底 · 缺一门';
    this.el.modalBody.innerHTML = `
      <ul class="rules-list">
        <li><b>108 张</b>：万/条/筒 各 1–9，每种 4 张，没有字牌。</li>
        <li><b>定缺</b>：开局每人定一门，缺门牌必须先打完才能打别门；和牌时手里不能有缺门牌。</li>
        <li><b>不能吃</b>，只有碰、杠、和。杠完补一张。</li>
        <li><b>血战到底</b>：有人和牌后其余家继续打，直到只剩一家没和，或牌墙摸完。</li>
        <li><b>番型</b>取最大的那个做倍数：平胡 1 / 对对胡 2 / 金钩钓 2 / 七对 4 / 清一色 4 / 龙七对 8；自摸 ×2。</li>
        <li><b>结算</b>：自摸三家各赔；点炮只由放炮那家赔。</li>
        <li><b>操作</b>：点手牌选中 → 点「打出」或桌面空白出牌；能碰/杠/和时中间会出现按钮，超时自动过。</li>
      </ul>`;
    this.el.modalActions.innerHTML = `<button type="button" class="btn ghost" data-modal="close">知道了</button>`;
    this.el.modal.hidden = false;
  }
}

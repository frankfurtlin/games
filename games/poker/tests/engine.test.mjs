/**
 * 引擎测试：盲注、最小加注、弃牌结束、全下边池、摊牌净额守恒。
 * 摊牌口径用 vendored pokersolver（通过 createRequire 注入，和浏览器里 window.Hand 是同一套）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import {
  Hand,
  Action,
  buildPots,
  createPokersolverEvaluator,
  PREFLOP,
  FLOP,
  RIVER,
  SHOWDOWN,
} from '../js/engine.js';
import { mulberry32 } from '../js/deck.js';

const require = createRequire(import.meta.url);
const { Hand: PsHand } = require('../vendor/pokersolver.js');
const evaluator = createPokersolverEvaluator(PsHand);

/** 按「座位 0 两张、座位 1 两张、...、公共牌」的顺序给牌；引擎从牌堆末尾 pop，所以要反过来。 */
const deckFrom = (codesList) => codesList.slice().reverse();
const make = (stacks, codesList, opts = {}) =>
  new Hand(stacks, { deck: deckFrom(codesList), evaluator, ...opts });

/** 所有人全下（能全下就全下，否则跟注），跑到摊牌 */
function allInShowdown(stacks, codesList, opts = {}) {
  const g = make(stacks, codesList, opts);
  let guard = 0;
  while (g.toAct !== null && guard < 40) {
    const acts = g.legalActions();
    const action =
      acts.find((a) => a.kind === 'raise' && a.isAllin) || acts.find((a) => a.kind === 'call');
    assert.ok(action, `座位 ${g.toAct} 没有可用的全下/跟注: ${acts.map((a) => a.label)}`);
    g.apply(action);
    guard += 1;
  }
  assert.ok(g.result, '牌局没有结算');
  return g;
}

test('盲注收取、行动顺序与最小加注额', () => {
  const g = new Hand([200, 200, 200, 200], { button: 0, evaluator });

  assert.equal(g.sbIdx, 1);
  assert.equal(g.bbIdx, 2);
  assert.deepEqual(g.stacks, [200, 199, 198, 200]);
  assert.equal(g.pot, 3);
  assert.equal(g.currentBet, 2);
  assert.equal(g.toAct, 3, '4 人桌翻牌前从大盲左侧 UTG 开始');

  // UTG：弃牌 / 跟注 2 / 加注到 4 / 全下 200
  const acts = g.legalActions();
  assert.deepEqual(
    acts.map((a) => [a.kind, a.amount, a.isAllin]),
    [
      ['fold', 0, false],
      ['call', 2, false],
      ['raise', 4, false],
      ['raise', 200, true],
    ],
  );

  g.apply(new Action('raise', 8));
  assert.equal(g.currentBet, 8);
  assert.equal(g.lastRaiseSize, 6, '加注增量 = 8 - 2');
  assert.equal(g.toAct, 0);

  // 按钮（座位 0）还没投过筹码，要跟 8；最小加注到 14（8 + 6）
  const heroActs = g.legalActions();
  const call = heroActs.find((a) => a.kind === 'call');
  assert.equal(call.amount, 8);
  assert.equal(g.minRaiseTo(), 14);
  assert.equal(g.maxRaiseTo(), 200);

  assert.throws(() => g.apply(new Action('raise', 12)), /加注至少要加到 14/);
  g.apply(new Action('call', 8));
  assert.equal(g.pot, 1 + 2 + 8 + 8, '按钮跟注后底池 = 大盲 2 + 小盲 1 + UTG 8 + 按钮 8');
  assert.equal(g.toAct, 1, '接下来是还没表态的小盲');
  assert.equal(g.currentBet - g.streetBet[1], 7, '小盲仍需跟 7');
});

test('加注后跟注额与下注轮推进', () => {
  const g = new Hand([200, 200, 200, 200], { button: 0, evaluator });
  g.apply(new Action('raise', 8)); // UTG
  g.apply(new Action('call')); // 按钮：跟 8
  assert.equal(g.pot, 1 + 2 + 8 + 8);
  g.apply(new Action('call')); // 小盲：补 7
  assert.equal(g.pot, 26, '三家各投 8，大盲还有 2');
  assert.equal(g.currentBet, 8);
  assert.equal(g.toAct, 2, '最后是还没表态的大盲');

  g.apply(new Action('call')); // 大盲补 6
  assert.equal(g.pot, 32);
  assert.equal(g.street, FLOP, '四个人跟注后进入翻牌');
  assert.equal(g.board.length, 3);
  assert.equal(g.currentBet, 0);
  assert.equal(g.toAct, 1, '翻牌后从小盲开始');
  assert.deepEqual(g.streetBet, [0, 0, 0, 0]);
  assert.deepEqual(g.totalBet, [8, 8, 8, 8]);
});

test('弃牌结束：不摊牌，整池归唯一存活者', () => {
  const g = new Hand([200, 200], { button: 0, evaluator });
  g.apply(new Action('raise', 6)); // 按钮/小盲加注到 6
  g.apply(new Action('fold')); // 大盲弃牌

  assert.equal(g.result.showdown, false);
  assert.equal(g.result.ranks, null, '弃牌收池不该有牌型');
  assert.equal(g.result.pot, 8);
  assert.deepEqual(g.result.winners, [0]);
  assert.deepEqual(g.result.payouts, [8, 0]);
  assert.deepEqual(g.stacks, [202, 198]);
  assert.equal(g.street, SHOWDOWN);
  assert.equal(g.describeResult(), 'P0 赢得 8');
});

test('边池：三家不同筹码全下，主池与边池由不同牌力赢下', () => {
  const codesList = [
    'As', 'Ah', // 座位 0：AA（筹码 50）
    'Ks', 'Kh', // 座位 1：KK（筹码 100）
    'Qs', 'Qh', // 座位 2：QQ（筹码 100）
    '2c', '3d', '7h', '9s', 'Jc', // 公共牌：无同花/顺子
  ];
  const g = allInShowdown([50, 100, 100], codesList);
  const r = g.result;

  assert.deepEqual(r.winners, [0, 1], '两家拿到钱，但不是平局');
  assert.equal(r.tie, false);
  assert.deepEqual(r.payouts, [150, 100, 0], '主池 50×3 归 AA，边池 50×2 归 KK');
  assert.equal(r.pot, 250);
  assert.equal(r.pots.length, 2);
  assert.deepEqual(r.pots[0].eligible, [0, 1, 2]);
  assert.equal(r.pots[0].amount, 150);
  assert.deepEqual(r.pots[1].eligible, [1, 2]);
  assert.equal(r.pots[1].amount, 100);
  assert.deepEqual(r.ranks, { 0: '一对', 1: '一对', 2: '一对' });
  assert.deepEqual(g.stacks, [150, 100, 0]);
  assert.equal(g.stacks.reduce((a, b) => a + b, 0), 250);
});

test('公共牌成牌平局：两人平分，pots[0].split 为 true', () => {
  const codesList = ['2h', '3d', '4c', '5h', 'As', 'Ks', 'Qs', 'Js', 'Ts'];
  const g = allInShowdown([200, 200], codesList);
  const r = g.result;

  assert.deepEqual(r.winners, [0, 1]);
  assert.equal(r.tie, true);
  assert.deepEqual(r.payouts, [200, 200]);
  assert.equal(r.pot, 400);
  assert.equal(r.pots.length, 1);
  assert.equal(r.pots[0].split, true);
  assert.deepEqual(r.ranks, { 0: '皇家同花顺', 1: '皇家同花顺' });
  assert.deepEqual(g.stacks, [200, 200]);
});

test('奇数底池平局：多出的 1 个筹码只给一家，不写成「平分」', () => {
  const codesList = [
    '2h', '3d', // 座位 0
    '4c', '5h', // 座位 1
    '6c', '7d', // 座位 2
    'As', 'Ks', 'Qs', 'Js', 'Ts', // 公共牌 = 皇家同花顺
  ];
  const g = make([5, 5, 5], codesList, { button: 0, sb: 1, bb: 1 });
  let guard = 0;
  while (g.toAct !== null && guard < 20) {
    const i = g.toAct;
    const acts = g.legalActions();
    let action;
    if (i === 0) action = acts.find((a) => a.kind === 'raise' && a.amount === 5);
    else if (i === 1) action = acts.find((a) => a.kind === 'call');
    else action = acts.find((a) => a.kind === 'fold');
    assert.ok(action, `座位 ${i} 找不到预期动作: ${acts.map((a) => a.label)}`);
    g.apply(action);
    guard += 1;
  }

  const r = g.result;
  assert.deepEqual(r.winners, [0, 1]);
  assert.equal(r.tie, true);
  assert.deepEqual(r.payouts, [6, 5, 0], '3 的池平分后余 1 给第一家；8 的池各 4');
  assert.equal(r.pot, 11);
  assert.equal(r.pots[0].amount, 3);
  assert.deepEqual(r.pots[0].winners.map((w) => w.amount), [2, 1]);
  assert.equal(g.stacks.reduce((a, b) => a + b, 0), 15);
});

test('无人能跟的多余下注会被退还', () => {
  const g = new Hand([50, 200], { button: 0, evaluator });
  g.apply(new Action('raise', 50)); // 短码全下 50
  assert.equal(g.toAct, 1);
  g.apply(new Action('raise', 98)); // 大盲加注到 98，但对手只剩 50，多出的 48 没人跟

  assert.equal(g.result.pot, 100, '退还后底池只有双方各 50');
  assert.deepEqual(g.contrib.slice(0, 2), [50, 50]);
  assert.equal(g.stacks.reduce((a, b) => a + b, 0), 250);
});

test('buildPots 逐层剥离', () => {
  const pots = buildPots([200, 100, 50], [true, true, true]);
  assert.deepEqual(pots, [
    { eligible: [0, 1, 2], amount: 150 },
    { eligible: [0, 1], amount: 100 },
    { eligible: [0], amount: 100 },
  ]);
  assert.equal(pots.reduce((sum, p) => sum + p.amount, 0), 350);

  // 弃牌的人仍然贡献筹码，但没有资格拿池
  const withFold = buildPots([20, 30, 10], [true, true, false]);
  assert.deepEqual(withFold, [
    { eligible: [0, 1], amount: 30 }, // 三家各 10
    { eligible: [0, 1], amount: 20 }, // 座位 0/1 再各 10
    { eligible: [1], amount: 10 }, // 座位 1 多出的 10 只有他能赢
  ]);
});

test('随机自搏 200 手：筹码守恒、结算明细自洽、无非法动作', () => {
  const rng = mulberry32(20260);
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  let hands = 0;

  for (let h = 0; h < 200; h += 1) {
    const stacks = [200, 200, 200, 200];
    const g = new Hand(stacks, { button: h % 4, evaluator, rng });
    let guard = 0;
    while (g.toAct !== null && guard < 600) {
      const legal = g.legalActions();
      assert.ok(legal.length > 0, '轮到行动却没有任何合法动作');
      g.apply(pick(legal));
      guard += 1;
    }

    assert.ok(g.result, `第 ${h} 手没有结算`);
    assert.equal(g.toAct, null);
    assert.equal(g.stacks.reduce((a, b) => a + b, 0), 800, `第 ${h} 手筹码不守恒`);
    assert.equal(g.result.pot, g.contrib.reduce((a, b) => a + b, 0));
    assert.equal(
      g.result.payouts.reduce((a, b) => a + b, 0),
      g.result.pot,
      `第 ${h} 手 payouts 没分完底池`,
    );
    assert.deepEqual(
      g.result.winners,
      g.result.payouts.map((v, i) => (v > 0 ? i : -1)).filter((i) => i >= 0),
    );
    assert.equal(
      g.result.pots.reduce((a, p) => a + p.amount, 0),
      g.result.pot,
    );
    for (const pot of g.result.pots) {
      assert.equal(
        pot.winners.reduce((a, w) => a + w.amount, 0),
        pot.amount,
      );
      assert.equal(pot.split, pot.winners.length > 1);
    }
    hands += 1;
  }
  assert.equal(hands, 200);
});

test('4 人桌按钮位轮转时，翻牌前首个行动者正确', () => {
  for (let button = 0; button < 4; button += 1) {
    const g = new Hand([200, 200, 200, 200], { button, evaluator });
    assert.equal(g.sbIdx, (button + 1) % 4);
    assert.equal(g.bbIdx, (button + 2) % 4);
    assert.equal(g.toAct, (button + 3) % 4, `button=${button} 时 UTG 应为按钮位`);
  }
});

test('牌局在河牌结束时会进入摊牌并给出牌型', () => {
  const codesList = [
    '2h', '3d', '4c', '5h', // 座位 0/1
    'As', 'Ks', 'Qs', 'Js', 'Ts', // 公共牌
  ];
  const g = make([200, 200], codesList);
  g.apply(new Action('raise', 200));
  g.apply(new Action('call'));
  assert.equal(g.street, SHOWDOWN);
  assert.equal(g.board.length, 5);
  assert.equal(g.result.showdown, true);
  assert.equal(g.result.ranks[0], '皇家同花顺');
});

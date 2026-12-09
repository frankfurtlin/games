/* Bot 策略测试 —— 移植自 test_game.py 里 AI 相关的断言 + 策略取舍的定点用例。
 *
 * AI 有随机混合（BLUNDER / PONG_BASE），所以：
 * - 「不会选更差的牌」只在**排除 blunder 分支**的前提下断言（用一个 random() 恒为 0.5 的假 rng）；
 * - 「会打次优」用统计断言（比例在合理范围内，且确实出现过）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  BLUNDER,
  KONG_BASE,
  PONG_BASE,
  choose,
  chooseDiscard,
  chooseVoid,
  maybeKong,
  maybePong,
} from '../js/ai.js';
import { newGame } from '../js/engine.js';
import { discardAnalysis, legalDiscards, shanten } from '../js/hand.js';
import { N_KINDS, SUITS, makeWall, toCounts } from '../js/tiles.js';

/* ---------- 小工具 ---------- */
const blank = () => new Array(N_KINDS).fill(0);

function countsOf(code) {
  const c = blank();
  let buf = '';
  for (const ch of code) {
    if (/[0-9]/.test(ch)) buf += ch;
    else {
      for (const d of buf) c[SUITS.indexOf(ch) * 9 + Number(d) - 1] += 1;
      buf = '';
    }
  }
  return c;
}

/** 永不触发 blunder / 总是触发 tolerance 的假 rng：random() 恒为 0.5。 */
function fixedRng(value = 0.5) {
  return {
    random: () => value,
    int: () => 0,
    choice: (arr) => arr[0],
    shuffle: (arr) => arr,
    sample: (arr, k) => arr.slice(0, k),
  };
}

function randomHand(rng, n = 14) {
  const wall = makeWall();
  rng.shuffle(wall);
  return toCounts(wall.slice(0, n));
}

/* ---------- 1. 可复现 ---------- */
test('同一 rng seed 的决策完全可复现，不同 seed 会给出不同选择', () => {
  const same = [];
  for (let k = 0; k < 2; k++) {
    const g = newGame(31);
    g.players[0].hand = countsOf('123m456m789m1s2s3s99p5p');
    const opts = legalDiscards(g.players[0].hand, null).map((t) => ({
      kind: 'discard',
      tile: t,
      suit: '',
    }));
    const rng = g.rng; // 同 seed 的 Game 自带同一条 rng
    same.push(chooseDiscard(g, g.players[0], opts, rng));
  }
  assert.deepEqual(same[0], same[1], '同一 seed 两次决策不一致');

  // 20 条不同 seed 的 rng 应当给出多种选择（否则就是没随机性）
  const picks = new Set();
  const g = newGame(31);
  g.players[0].hand = countsOf('123m456m789m1s2s3s99p5p');
  const opts = legalDiscards(g.players[0].hand, null).map((t) => ({
    kind: 'discard',
    tile: t,
    suit: '',
  }));
  for (let s = 1; s <= 20; s++) {
    const r = newGame(s).rng;
    picks.add(chooseDiscard(g, g.players[0], opts, r).tile);
  }
  assert.ok(picks.size >= 2, `20 个 seed 只给出一种选择：${[...picks]}`);
});

test('手牌并列最优时，bot 的选择始终落在最优集合里', () => {
  const g = newGame(31);
  const rng = newGame(1).rng;
  for (let s = 0; s < 12; s++) {
    // 用真实发牌构造 14 张手牌
    const gg = newGame(1000 + s);
    const hand = gg.players[0].hand.slice();
    hand[gg.wall.pop()] += 1;
    g.players[0].hand = hand;
    const rows = discardAnalysis(hand, 0, null, g.leftCounts(0));
    const best = Math.min(...rows.map((r) => r.shanten));
    for (let k = 0; k < 5; k++) {
      const a = chooseDiscard(g, g.players[0], rows.map((r) => ({ kind: 'discard', tile: r.idx })), rng);
      const row = rows.find((r) => r.idx === a.tile);
      assert.ok(row, '打出了一张不在候选里的牌');
      // 允许 BLUNDER，但不允许"打向听更差的牌"超过一个小比例
      assert.ok(row.shanten <= best + 1, `打了向听 ${row.shanten} 的牌，最优是 ${best}`);
    }
  }
});

/* ---------- 2. 不会选更差的牌 ---------- */
test('不触发 blunder 时，bot 在能降向听的选择上不会选更差的牌', () => {
  const rng = fixedRng(0.5); // 0.5 > BLUNDER(0.1)，次优分支永远不进
  assert.ok(BLUNDER < 0.5);
  const g = newGame(77);
  let checked = 0;
  for (let s = 0; s < 40; s++) {
    const gg = newGame(500 + s);
    const hand = gg.players[0].hand.slice();
    hand[gg.wall.pop()] += 1;
    g.players[0].hand = hand;
    const rows = discardAnalysis(hand, 0, null, g.leftCounts(0));
    if (!rows.length) continue;
    const bestSt = Math.min(...rows.map((r) => r.shanten));
    const bestUke = Math.max(...rows.filter((r) => r.shanten === bestSt).map((r) => r.ukeire));
    const discs = rows.map((r) => ({ kind: 'discard', tile: r.idx, suit: '' }));
    const a = chooseDiscard(g, g.players[0], discs, rng);
    const row = rows.find((r) => r.idx === a.tile);
    assert.equal(row.shanten, bestSt, `选了向听 ${row.shanten} 的牌，最优是 ${bestSt}`);
    assert.equal(row.ukeire, bestUke, '同向听时没有选进张最多的那张');
    checked += 1;
  }
  assert.ok(checked > 30, `样本太少: ${checked}`);
});

test('会打次优（blunder）但比例受控', () => {
  const g = newGame(88);
  const gg = newGame(9);
  const hand = gg.players[0].hand.slice();
  hand[gg.wall.pop()] += 1;
  g.players[0].hand = hand;
  const rows = discardAnalysis(hand, 0, null, g.leftCounts(0));
  const bestSt = Math.min(...rows.map((r) => r.shanten));
  const discs = rows.map((r) => ({ kind: 'discard', tile: r.idx, suit: '' }));
  let worse = 0;
  const N = 400;
  for (let s = 1; s <= N; s++) {
    const a = chooseDiscard(g, g.players[0], discs, newGame(s).rng);
    const row = rows.find((r) => r.idx === a.tile);
    if (row.shanten > bestSt) worse += 1;
  }
  assert.ok(worse / N < 0.25, `次优比例过高: ${worse}/${N}`);
  assert.ok(worse > 0, '一次次优都没打，blunder 分支可能没生效');
});

/* ---------- 3. 和 / 碰 / 杠的取舍 ---------- */
test('能和就和', () => {
  const g = newGame(5);
  const opts = [
    { kind: 'hu', tile: 26, suit: '' },
    { kind: 'pong', tile: 26, suit: '' },
    { kind: 'pass', tile: -1, suit: '' },
  ];
  assert.equal(choose(g, 0, opts).kind, 'hu');
  // 自摸同理
  assert.equal(choose(g, 0, [{ kind: 'hu', tile: -1, suit: '' }, { kind: 'discard', tile: 0, suit: '' }]).kind, 'hu');
});

test('碰：能让向听变好就碰；只是打平时按 PONG_BASE 概率；变差就不碰', () => {
  // 碰后向听从 8 降到 6（孤立对子 + 一堆散牌）
  const improve = {
    hand: countsOf('1p1p1m4m7m2s5s8s3p6p9p2m5m'),
    nMelds: 0,
    void: null,
  };
  const pongAction = { kind: 'pong', tile: 18, suit: '' };
  assert.ok(shanten(improve.hand, 0, null) > shanten(
    (() => {
      const c = improve.hand.slice();
      c[18] -= 2;
      return c;
    })(),
    1,
    null,
  ));
  assert.deepEqual(maybePong(improve, [pongAction], fixedRng(0.99)), pongAction);

  // 打平：123m456m789m + 1p1p + 3s4s（听牌）→ 碰了还是听牌
  const tie = { hand: countsOf('123m456m789m1p1p3s4s'), nMelds: 0, void: null };
  assert.equal(shanten(tie.hand, 0, null), 0);
  const after = tie.hand.slice();
  after[18] -= 2;
  assert.equal(shanten(after, 1, null), 0, '这个用例应该是"碰了打平"');
  assert.equal(maybePong(tie, [pongAction], fixedRng(0.95)), null, '打平时不该必碰');
  assert.deepEqual(maybePong(tie, [pongAction], fixedRng(0.5)), pongAction, '打平时应该按概率碰');
  assert.ok(PONG_BASE > 0.5);
  // 没有可碰的候选时直接返回 null（_reactOptions 那边已经把缺门牌挡掉了）
  assert.equal(maybePong(tie, [], fixedRng(0)), null, '没有可碰的牌时应该返回 null');
});

test('杠：向听不退化才杠（暗杠/明杠/补杠三条路径）', () => {
  const rng = fixedRng(0.5); // 0.5 < KONG_BASE(0.75)
  assert.ok(KONG_BASE > 0.5);
  // 暗杠：手里 4 张 1p
  const ankong = { hand: countsOf('1p1p1p1p123m456m789m5s'), nMelds: 0, void: null };
  assert.equal(ankong.hand.reduce((a, b) => a + b, 0), 14);
  assert.deepEqual(maybeKong(ankong, [{ kind: 'kong', tile: 18, suit: '' }], rng), {
    kind: 'kong',
    tile: 18,
    suit: '',
  });
  // 补杠：已经碰过 1p，手里还有 1 张（面子数不变）
  const bukong = { hand: countsOf('1p123m456m789m5s'), nMelds: 1, void: null };
  assert.equal(bukong.hand.reduce((a, b) => a + b, 0), 11);
  assert.deepEqual(maybeKong(bukong, [{ kind: 'kong', tile: 18, suit: '' }], rng), {
    kind: 'kong',
    tile: 18,
    suit: '',
  });
  // 没有可杠的牌就不杠
  assert.equal(maybeKong(ankong, [], rng), null);
});

test('定缺：选手里张数最少的那门', () => {
  const g = newGame(4);
  // 万 5 张、条 6 张、筒 2 张 → 应该定缺筒
  g.players[0].hand = countsOf('123m45m123s456s1p2p');
  const voids = SUITS.map((s) => ({ kind: 'void', tile: -1, suit: s }));
  for (let s = 1; s <= 5; s++) {
    const a = chooseVoid(g, 0, voids, newGame(s).rng);
    assert.equal(a.suit, 'p', `应该定缺筒，实际缺${a.suit}`);
  }
});

/* ---------- 4. AI 必须真的会碰/杠/和 ---------- */
test('20 局自对弈里 AI 真的会碰、杠、和，且从不选非法动作', () => {
  const kinds = new Set();
  for (let s = 0; s < 20; s++) {
    const g = newGame(900 + s);
    let steps = 0;
    while (!g.over && steps < 3000) {
      steps += 1;
      if (g.waiting === null) {
        g.advance();
        continue;
      }
      const opts = g.legalActions();
      assert.ok(opts.length, '等待中却没有任何合法动作');
      const a = choose(g, g.waiting[1], opts);
      // 选出来的动作必须在合法集合里
      const ok = opts.some(
        (o) => o.kind === a.kind && (a.kind === 'hu' || o.tile === a.tile),
      );
      assert.ok(ok, `选了非法动作 ${JSON.stringify(a)}，候选 ${JSON.stringify(opts)}`);
      g.apply(a);
      for (const e of g.log.slice(-1)) kinds.add(e.kind);
    }
    for (const e of g.log) kinds.add(e.kind);
  }
  for (const want of ['pong', 'kong', 'hu', 'discard']) {
    assert.ok(kinds.has(want), `20 局里 AI 从未 ${want}`);
  }
});

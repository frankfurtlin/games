/* 对局状态机测试 —— 移植自 test_game.py，另加结算与碰/杠的定点用例。
 *
 * 重点是**不变量**而不是具体胜负（AI 有随机混合，胜负会浮动）：
 * - **牌数守恒**：牌墙 + 各家手牌 + 亮出的面子 + 河里 = 108 张。状态机最容易在这里出错
 *   （碰/杠/和搬牌时漏减或重复计数），而且一旦错就会越滚越离谱。
 * - **分数守恒**：零和（自摸三家赔、点炮一家赔）。
 * - **和牌合法性**：每个和了的玩家，手牌用独立判定必须真的成立。
 * - **定缺**：定缺后必须先打完缺门牌。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PHASE_OVER,
  PHASE_PLAY,
  PHASE_VOID,
  newGame,
  playGame,
  totalTiles,
} from '../js/engine.js';
import { isWin, winTypes } from '../js/hand.js';
import { N_KINDS, SUITS, suitOf } from '../js/tiles.js';
import { choose } from '../js/ai.js';

/* ---------- 独立和牌判定（与 hand.js 的公式不同路径：枚举将 + 递归拆面子） ---------- */
function canMeldAll(c9) {
  let i = 0;
  while (i < 9 && c9[i] === 0) i += 1;
  if (i >= 9) return true;
  if (c9[i] >= 3) {
    c9[i] -= 3;
    const ok = canMeldAll(c9);
    c9[i] += 3;
    if (ok) return true;
  }
  if (i + 2 < 9 && c9[i + 1] && c9[i + 2]) {
    c9[i] -= 1; c9[i + 1] -= 1; c9[i + 2] -= 1;
    const ok = canMeldAll(c9);
    c9[i] += 1; c9[i + 1] += 1; c9[i + 2] += 1;
    if (ok) return true;
  }
  return false;
}

function independentWin(counts, openMelds = 0, voidSuit = null) {
  if (voidSuit !== null) {
    for (let i = 0; i < N_KINDS; i++) if (counts[i] && suitOf(i) === voidSuit) return false;
  }
  const total = counts.reduce((a, b) => a + b, 0);
  if (total + 3 * openMelds !== 14) return false;
  if (openMelds === 0) {
    let pairs = 0;
    for (let i = 0; i < N_KINDS; i++) pairs += counts[i] >> 1;
    if (pairs === 7) return true;
  }
  const need = 4 - openMelds;
  if (need < 0) return false;
  for (let p = 0; p < N_KINDS; p++) {
    if (counts[p] < 2) continue;
    const c = counts.slice();
    c[p] -= 2;
    if (c.reduce((a, b) => a + b, 0) !== 3 * need) continue;
    let ok = true;
    for (let k = 0; k < 3; k++) {
      if (!canMeldAll(c.slice(k * 9, k * 9 + 9))) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

/* ---------- 小工具 ---------- */
const blank = () => new Array(N_KINDS).fill(0);

/** "123m456m789m123s99p" → 27 长度计数数组（测试里的手牌构造都走它）。 */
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

/**
 * 把对局摆到"轮到 0 号位打牌"的状态，方便定点测某个动作。
 *
 * crafted 用例一律用 `_applyInternal()` 落地单个动作（它不推进），
 * 否则 `apply()` 会顺手把后面所有 AI 回合跑完，断言看到的就不是"碰完之后"的状态了。
 */
function craft({ hands, discards = [], melds = [] }) {
  const g = newGame(1);
  g.phase = PHASE_PLAY;
  g.turn = 0;
  g.lastDraw = null;
  g.pending = null;
  for (const p of g.players) {
    p.hand = blank();
    p.discards = [];
    p.melds = [];
    p.void = null;
    p.hu = false;
    p.huInfo = null;
    p.score = 0;
  }
  hands.forEach((h, i) => {
    if (h) g.players[i].hand = h.slice();
  });
  for (const [who, t] of discards) g.players[who].discards.push(t);
  for (const [who, kind, t, from] of melds) {
    g.players[who].melds.push({ kind, tile: t, fromPlayer: from });
  }
  g.waiting = ['act', 0];
  return g;
}

/* ---------- 1. 发牌 / 牌张守恒 ---------- */
test('发牌：每家 13 张、牌墙 56 张、合计 108 张', () => {
  const g = newGame(2026);
  assert.equal(g.players.length, 4);
  for (const p of g.players) assert.equal(p.handCount, 13, `P${p.idx} 起手不是 13 张`);
  assert.equal(g.wall.length, 108 - 52);
  assert.equal(totalTiles(g), 108);
  assert.equal(g.phase, PHASE_VOID);
  assert.deepEqual(g.waiting, ['void', 0]);
  // 108 张里每个牌种正好 4 张
  const all = blank();
  for (const p of g.players) for (let i = 0; i < N_KINDS; i++) all[i] += p.hand[i];
  for (const t of g.wall) all[t] += 1;
  assert.ok(all.every((n) => n === 4), '起手牌堆里每个牌种应该是 4 张');
  // 定缺是三个选项
  assert.deepEqual(
    g.legalActions().map((a) => a.suit).sort(),
    [...SUITS].sort(),
    '定缺应给三门选项',
  );
});

test('40 局自对弈：牌数守恒 108、分数零和、和牌全部合法', () => {
  let wins = 0;
  for (let s = 0; s < 40; s++) {
    const { game: g, steps } = playGame(s);
    assert.ok(g.over, `seed=${s} 跑了 ${steps} 步还没结束（可能死循环）`);
    assert.equal(g.phase, PHASE_OVER);
    assert.equal(totalTiles(g), 108, `seed=${s} 牌数不再守恒: ${totalTiles(g)} != 108`);
    const sum = g.players.reduce((a, p) => a + p.score, 0);
    assert.equal(sum, 0, `seed=${s} 分数不是零和: ${g.players.map((p) => p.score)}`);
    assert.equal(g.result.winners.length, g.players.filter((p) => p.hu).length);
    for (const p of g.players) {
      if (!p.hu) continue;
      wins += 1;
      // 和牌玩家手牌必须真的成立（两条独立路径都要说和）
      assert.ok(isWin(p.hand, p.nMelds, p.void), `seed=${s} P${p.idx} 和牌不合法`);
      assert.ok(independentWin(p.hand, p.nMelds, p.void), `seed=${s} P${p.idx} 独立实现说不和`);
      assert.equal(p.handCount + 3 * p.nMelds, 14, `seed=${s} P${p.idx} 和牌张数不对`);
      assert.ok(p.huInfo && p.huInfo.types.length > 0, `seed=${s} P${p.idx} 没有番型`);
      assert.ok(p.huInfo.fan >= 1, `seed=${s} P${p.idx} 番数不合法`);
    }
  }
  assert.ok(wins > 20, `40 局只和了 ${wins} 次，样本可疑`);
});

/* ---------- 2. 定缺 ---------- */
test('定缺后手里还有缺门牌时只能打缺门牌', () => {
  let checked = 0;
  for (let s = 0; s < 12; s++) {
    const g = newGame(s);
    let steps = 0;
    while (!g.over && steps < 1500) {
      steps += 1;
      if (g.waiting === null) {
        g.advance();
        continue;
      }
      const [who, idx] = g.waiting;
      if (who === 'act') {
        const p = g.players[idx];
        const voidLeft = [];
        for (let i = 0; i < N_KINDS; i++) {
          if (p.hand[i] > 0 && suitOf(i) === p.void) voidLeft.push(i);
        }
        if (voidLeft.length) {
          const discs = g.legalActions().filter((a) => a.kind === 'discard');
          assert.ok(discs.length, `P${idx} 有缺门牌却无牌可打`);
          assert.ok(
            discs.every((a) => suitOf(a.tile) === p.void),
            `P${idx} 手里还有缺门牌，却允许打别门`,
          );
          checked += 1;
        }
      }
      const opts = g.legalActions();
      if (!opts.length || g.waiting === null) break;
      g.apply(choose(g, g.waiting[1], opts));
    }
  }
  assert.ok(checked > 0, '没有覆盖到「手里有缺门牌」的情况');
});

/* ---------- 3. 血战到底 ---------- */
test('血战到底：有人和牌后其余家继续', () => {
  let multi = 0;
  for (let s = 0; s < 40; s++) {
    const { game } = playGame(s);
    if (game.result.winners.length >= 2) multi += 1;
  }
  assert.ok(multi > 0, '40 局里没有一局出现多家和，血战到底没生效');
});

test('血战到底结束条件：只剩一家没和，或牌墙摸完', () => {
  let reasonWall = 0;
  for (let s = 0; s < 40; s++) {
    const { game } = playGame(s);
    const alive = game.players.filter((p) => !p.hu).length;
    assert.ok(
      game.wall.length === 0 || alive <= 1,
      `seed=${s} 结束得太早：牌墙还剩 ${game.wall.length}，没和的还有 ${alive} 家`,
    );
    if (game.wall.length === 0) reasonWall += 1;
    assert.match(game.result.reason, /血战结束|流局/);
  }
  assert.ok(reasonWall > 0, '40 局里没有一局摸完牌墙，流局分支没被覆盖');
});

test('只剩一家没和时立即收局（3 家已和 → 第 4 家和牌即终局）', () => {
  const g = craft({ hands: [null, blank(), blank(), blank()] });
  g.players[0].hand = countsOf('123m456m789m123s99p');
  assert.equal(g.players[0].handCount, 14);
  assert.ok(isWin(g.players[0].hand, 0, null));
  for (const i of [1, 2, 3]) {
    g.players[i].hu = true;
    g.players[i].huInfo = { how: '点炮', types: ['平胡'], fan: 1, from: 0 };
  }
  g.turn = 0;
  g.lastDraw = 26;
  g._applyInternal({ kind: 'hu', tile: -1, suit: '' });
  assert.ok(g.over, '三家已和，最后一家和牌后应该收局');
  assert.equal(g.result.reason, '血战结束');
  assert.equal(g.result.winners.length, 4);
});

/* ---------- 4. 碰 / 杠 ---------- */
test('碰：手牌 -2、面子 +1、被碰的牌从对方河里消失', () => {
  const hands = [blank(), blank(), blank(), blank()];
  hands[0] = countsOf('5s5s1m1m1m1m2m2m2m2m3m3m3m'); // 2 + 11 = 13 张
  const g = craft({ hands, discards: [[1, 13]] });
  assert.equal(g.players[0].handCount, 13);
  g.pending = { tile: 13, from: 1, remaining: new Set([0]), actor: 0 };
  g.waiting = ['react', 0];
  const options = g.legalActions();
  assert.ok(options.some((a) => a.kind === 'pong'), '两张 5s 应该可以碰');
  g._applyInternal({ kind: 'pong', tile: 13, suit: '' });
  const p = g.players[0];
  assert.equal(p.handCount, 11, '碰后手牌应该少 2 张');
  assert.equal(p.hand[13], 0, '那张牌应该被碰走');
  assert.equal(p.melds.length, 1);
  assert.equal(p.melds[0].kind, 'pong');
  assert.equal(p.melds[0].tile, 13);
  assert.equal(g.players[1].discards.length, 0, '被碰的牌应该从河里拿走');
  assert.deepEqual(g.waiting, ['act', 0], '碰完应该轮到碰的人打牌');
  assert.equal(p.handCount + 3 * p.nMelds, 14, '打牌前手牌应为 14 - 3×面子');
  // 碰完必须打一张
  assert.ok(g.legalActions().some((a) => a.kind === 'discard'));
});

test('暗杠：手牌 -4 +补 1、面子 +1、牌墙 -1', () => {
  const hands = [blank(), blank(), blank(), blank()];
  hands[0] = countsOf('5s5s5s5s1m1m1m2m2m2m3m3m3m4m'); // 4 + 10 = 14 张
  const g = craft({ hands });
  g.lastDraw = 13;
  const wallBefore = g.wall.length;
  g._applyInternal({ kind: 'kong', tile: 13, suit: '' });
  const p = g.players[0];
  assert.equal(p.melds.length, 1);
  assert.equal(p.melds[0].kind, 'ankong');
  assert.equal(p.hand[13], 0);
  assert.equal(p.handCount, 14 - 4 + 1, '杠完应该补一张');
  assert.equal(g.wall.length, wallBefore - 1);
  assert.notEqual(g.lastDraw, null);
  assert.equal(p.handCount + 3 * p.nMelds, 14);
});

test('补杠：碰过的牌摸到第 4 张 → 面子数不变、补一张', () => {
  const hands = [blank(), blank(), blank(), blank()];
  hands[0] = countsOf('5s1m1m1m1m2m2m2m3m3m3m'); // 1 + 10 = 11 张 = 14 - 3
  const g = craft({ hands, melds: [[0, 'pong', 13, 2]] });
  assert.equal(g.players[0].handCount + 3 * g.players[0].nMelds, 14);
  const wallBefore = g.wall.length;
  assert.ok(
    g.legalActions().some((a) => a.kind === 'kong' && a.tile === 13),
    '碰过又摸到第 4 张，应该能补杠',
  );
  g._applyInternal({ kind: 'kong', tile: 13, suit: '' });
  const p = g.players[0];
  assert.equal(p.melds.length, 1);
  assert.equal(p.melds[0].kind, 'bukong', '原来的碰应该升级成补杠');
  assert.equal(p.handCount, 11 - 1 + 1);
  assert.equal(g.wall.length, wallBefore - 1);
});

test('明杠：杠别人打出的牌，河里那张被拿走', () => {
  const hands = [blank(), blank(), blank(), blank()];
  hands[0] = countsOf('5s5s5s1m1m1m1m2m2m2m3m3m3m'); // 3 + 10 = 13 张
  const g = craft({ hands, discards: [[2, 1], [2, 13]] });
  g.pending = { tile: 13, from: 2, remaining: new Set([0]), actor: 0 };
  g.waiting = ['react', 0];
  assert.ok(g.legalActions().some((a) => a.kind === 'kong'), '三张 5s 应该能明杠');
  const wallBefore = g.wall.length;
  g._applyInternal({ kind: 'kong', tile: 13, suit: '' });
  const p = g.players[0];
  assert.equal(p.melds[0].kind, 'kong');
  assert.equal(p.melds[0].fromPlayer, 2);
  assert.equal(p.hand[13], 0);
  assert.equal(g.players[2].discards.length, 1, '只该拿走被杠的那张 5s');
  assert.equal(g.players[2].discards[0], 1);
  assert.equal(p.handCount, 13 - 3 + 1, '杠完补一张');
  assert.equal(g.wall.length, wallBefore - 1);
});

/* ---------- 5. 和牌与结算 ---------- */
test('自摸：三家各赔，分数零和；番数 ×2', () => {
  const g = craft({ hands: [blank(), blank(), blank(), blank()] });
  g.players[0].hand = countsOf('123m456m789m123s99p');
  g.lastDraw = 26;
  assert.ok(isWin(g.players[0].hand, 0, null));
  g._applyInternal({ kind: 'hu', tile: -1, suit: '' });
  const p = g.players[0];
  assert.ok(p.hu);
  assert.equal(p.huInfo.how, '自摸');
  assert.deepEqual(p.huInfo.types, ['平胡']);
  assert.equal(p.huInfo.fan, 2, '平胡 1 番自摸应该 ×2');
  assert.deepEqual(g.players.map((q) => q.score), [6, -2, -2, -2], '自摸应该三家各赔 2 分');
  assert.equal(g.players.reduce((a, q) => a + q.score, 0), 0);
  assert.equal(p.handCount + 3 * p.nMelds, 14);
});

test('点炮：只有放炮那家赔', () => {
  const hands = [blank(), blank(), blank(), blank()];
  hands[0] = countsOf('123m456m789m123s9p'); // 13 张，听 9p
  const g = craft({ hands, discards: [[1, 26]] });
  g.pending = { tile: 26, from: 1, remaining: new Set([0, 2, 3]), actor: 0 };
  g.waiting = ['react', 0];
  const options = g.legalActions();
  assert.ok(options.some((a) => a.kind === 'hu'), '听 9p 应该能和点炮');
  assert.ok(options.some((a) => a.kind === 'pass'), '永远有"过"');
  g._applyInternal({ kind: 'hu', tile: 26, suit: '' });
  const p = g.players[0];
  assert.ok(p.hu);
  assert.equal(p.huInfo.how, '点炮');
  assert.equal(p.huInfo.from, 1);
  assert.equal(p.huInfo.fan, 1, '平胡点炮不加倍');
  assert.deepEqual(g.players.map((q) => q.score), [1, -1, 0, 0], '点炮只由放炮那家赔');
  assert.equal(p.handCount + 3 * p.nMelds, 14);
  assert.equal(g.players[1].discards.length, 0, '被和走的牌从河里拿走');
});

test('番型：清一色与牌型番叠加，取最大倍数', () => {
  const cases = [
    ['123m456m789m123s99p', '平胡'],
    ['111m222m333m444m55m', '对对胡'],
    ['11m22m33m44m55m66m77m', '七对'],
    ['1111m22m33m44m55m66m', '龙七对'],
    ['123m456m789m123s99s', '平胡'],
  ];
  for (const [code, type] of cases) {
    const c = countsOf(code);
    assert.ok(isWin(c, 0, null), `${code} 应该能和`);
    const types = winTypes(c, 0, null, []);
    assert.ok(types.includes(type), `${code} 番型应含 ${type}，实际 ${types}`);
  }
  // 金钩钓：4 个面子全亮出，手里只剩将
  assert.ok(winTypes(countsOf('99p'), 4, null, []).includes('金钩钓'));
  // 清一色是叠加项
  assert.deepEqual(winTypes(countsOf('111m222m333m444m55m'), 0, null, []), ['清一色', '对对胡']);
});

/* ---------- 6. 快照 / 手牌张数 / 复现 ---------- */
test('快照结构：定缺三门选项 + 决策辅助字段齐全', () => {
  const g = newGame(3);
  let snap = g.snapshot();
  assert.equal(snap.need_void, true, '开局应该等玩家定缺');
  assert.equal(snap.phase, 'void');
  assert.deepEqual([...new Set(snap.legal.map((a) => a.suit))].sort(), ['m', 'p', 's']);
  assert.equal(snap.players.length, 4);
  assert.equal(snap.players[0].hand.length, 13);
  // 定缺后进入摸打，决策辅助必须有向听和进张
  g.chooseVoid(0, 's');
  g.advance();
  snap = g.snapshot();
  const adv = snap.advice;
  for (const k of ['shanten', 'ukeire', 'ukeire_detail', 'best_discards', 'discards']) {
    assert.ok(k in adv, `决策辅助缺字段 ${k}`);
  }
  assert.ok(adv.shanten >= 0);
  assert.ok(Array.isArray(adv.best_discards));
  assert.equal(snap.players[0].void, 's');
  assert.equal(snap.wall_left, g.wall.length);
  assert.ok(snap.players.slice(1).every((p) => p.hand === null), '别家手牌不该出现在快照里');
  // 人类视角的三门进张里不该出现缺门牌
  assert.ok(adv.ukeire_detail.every((d) => suitOf(d.idx) !== 's'), '缺门牌不该算进张');
});

test('「轮到你打牌」时手牌必须是 14 - 3×面子', () => {
  let checked = 0;
  for (let s = 0; s < 8; s++) {
    const g = newGame(s);
    let steps = 0;
    while (!g.over && steps < 1500) {
      steps += 1;
      if (g.waiting === null) {
        g.advance();
        continue;
      }
      const [who, idx] = g.waiting;
      if (who === 'act') {
        const p = g.players[idx];
        assert.equal(
          p.handCount,
          14 - 3 * p.nMelds,
          `seed=${s} 步${steps} P${idx} 该打牌时手牌 ${p.handCount} 张（面子 ${p.nMelds}）`,
        );
        checked += 1;
      }
      const opts = g.legalActions();
      if (!opts.length) break;
      g.apply(choose(g, idx, opts));
    }
  }
  assert.ok(checked > 0, '没覆盖到「该打牌」的时刻');
});

test('四个座位都能和', () => {
  const won = [0, 0, 0, 0];
  for (let s = 0; s < 60; s++) {
    const { game } = playGame(s);
    for (const p of game.players) if (p.hu) won[p.idx] += 1;
  }
  assert.ok(won.every((v) => v > 0), `有座位整批牌局里一次没和过：${won}`);
});

test('同一 seed 可复现：和牌、比分、步数完全一致', () => {
  const a = playGame(7);
  const b = playGame(7);
  assert.deepEqual(
    a.game.players.map((p) => [p.hu, p.score, p.handCount]),
    b.game.players.map((p) => [p.hu, p.score, p.handCount]),
    '同一 seed 不可复现',
  );
  assert.deepEqual(a.game.result, b.game.result);
  assert.equal(a.steps, b.steps);
  // 不同 seed 应该不是同一局
  const c = playGame(8);
  assert.notDeepEqual(a.game.result, c.game.result);
});

/* 手牌算法测试 —— 向听数 / 进张 / 和牌判定。
 *
 * 用例逐条移植自 test_hand.py，断言值一模一样。重点仍然是**对拍**：
 * hand.js 走的是"按门枚举 + 跨门合并"的快速公式，这里另写一份直白的递归拆解
 * `refIsWin` 当参考实现，两条互不相干的代码路径互相验证。只测"自己等于自己"的测试会一起错。
 *
 * 川麻特征也要覆盖：定缺（缺门牌必须优先打、和牌时手里不能有缺门牌）、龙七对。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  chiitoiPairs,
  discardAnalysis,
  isWin,
  legalDiscards,
  shanten,
  ukeire,
  winTypes,
} from '../js/hand.js';
import {
  CN_NUMBERS,
  N_KINDS,
  SUIT_NAMES,
  makeWall,
  parse,
  parseMany,
  rankOf,
  suitOf,
  tileAt,
  toCounts,
} from '../js/tiles.js';
import { makeRng } from '../js/engine.js';

/* ---------- 独立参考实现（慢，但直白） ---------- */
/** 递归把牌拆成 need 个面子 + 1 个将。 */
function refWinShape(c, i, melds, pair, need) {
  while (i < N_KINDS && c[i] === 0) i += 1;
  if (i >= N_KINDS) return melds === need && pair;
  if (c[i] >= 3) {
    // 刻子
    c[i] -= 3;
    const ok = refWinShape(c, i, melds + 1, pair, need);
    c[i] += 3;
    if (ok) return true;
  }
  if (rankOf(i) <= 7 && c[i + 1] && c[i + 2]) {
    // 顺子（同门连续）
    c[i] -= 1; c[i + 1] -= 1; c[i + 2] -= 1;
    const ok = refWinShape(c, i, melds + 1, pair, need);
    c[i] += 1; c[i + 1] += 1; c[i + 2] += 1;
    if (ok) return true;
  }
  if (c[i] >= 2 && !pair) {
    // 将
    c[i] -= 2;
    const ok = refWinShape(c, i, melds, true, need);
    c[i] += 2;
    if (ok) return true;
  }
  c[i] -= 1; // 这张不参与组成
  const ok = refWinShape(c, i, melds, pair, need);
  c[i] += 1;
  return ok;
}

function refIsWin(counts, openMelds = 0, voidSuit = null) {
  if (voidSuit !== null) {
    for (let i = 0; i < N_KINDS; i++) if (counts[i] && suitOf(i) === voidSuit) return false;
  }
  if (counts.reduce((a, b) => a + b, 0) + 3 * openMelds !== 14) return false;
  if (openMelds <= 4 && refWinShape(counts.slice(), 0, 0, false, 4 - openMelds)) return true;
  return openMelds === 0 && chiitoiPairs(counts) === 7;
}

function randomCounts(n, rng) {
  const wall = makeWall();
  rng.shuffle(wall);
  return toCounts(wall.slice(0, n));
}

/** **构造**一个必和的手牌（4 面子 + 1 将，每张 ≤4）。
 * 不能靠随机抽 14 张去碰和牌 —— 概率太低，断言会静默地什么都不测。
 */
function makeWinCounts(rng) {
  for (;;) {
    const c = new Array(N_KINDS).fill(0);
    for (let k = 0; k < 4; k++) {
      if (rng.random() < 0.5) {
        // 刻子
        c[rng.int(N_KINDS)] += 3;
      } else {
        // 顺子
        const base = rng.int(3) * 9 + rng.int(7);
        c[base] += 1;
        c[base + 1] += 1;
        c[base + 2] += 1;
      }
    }
    c[rng.int(N_KINDS)] += 2; // 将
    if (c.every((n) => n <= 4)) return c;
  }
}

/** 构造七对手牌（7 个不同牌种各 2 张）。 */
function makeChiitoiCounts(rng) {
  const kinds = rng.sample(Array.from({ length: N_KINDS }, (_, i) => i), 7);
  const c = new Array(N_KINDS).fill(0);
  for (const i of kinds) c[i] = 2;
  return c;
}

/* ---------- 1. 已知牌例 ---------- */
test('已知牌例：10 个手牌的向听数', () => {
  const cases = [
    ['123m456m789m123s99p', 14, -1, '4 面子 + 1 将，已和'],
    ['123m456m789m123s9p', 13, 0, '4 面子 + 单张，听 9p'],
    ['123m456m789m12s99p', 13, 0, '3 面子 + 搭子 + 将，听 3s'],
    ['123m456m789m12s95p', 13, 1, '3 面子 + 搭子，无将'],
    ['123m456m789m1s4s7s9p', 13, 2, '3 面子 + 4 张全孤张'],
    ['1112345678999m', 13, 0, '九莲宝灯：单色 13 张听全 9 面'],
    ['1122334455667m', 13, 0, '六对 + 单张，七对听牌（也是 4 面子型）'],
    ['1111m22m33m44m55m66m', 14, -1, '龙七对：4 张同牌算 2 对'],
    ['11m22m33m44m55m66m77m', 14, -1, '普通七对'],
    ['111m222m333m444m55m', 14, -1, '对对胡（单色）'],
  ];
  for (const [code, n, want, why] of cases) {
    const counts = toCounts(parseMany(code));
    assert.equal(counts.reduce((a, b) => a + b, 0), n, `${code}: 张数算错`);
    const got = shanten(counts);
    assert.equal(got, want, `${code}（${why}）向听 ${got} != ${want}`);
  }
});

test('番型判定：平胡/清一色/对对胡/七对/龙七对/金钩钓', () => {
  const cases = [
    ['123m456m789m123s99p', 0, ['平胡']],
    ['111m222m333m444m55m', 0, ['清一色', '对对胡']],
    // 全是一门，所以"清一色"和牌型番是叠加的（川麻没有"役"门槛）
    ['11m22m33m44m55m66m77m', 0, ['清一色', '七对']],
    ['1111m22m33m44m55m66m', 0, ['清一色', '龙七对']],
    ['123m456m789m123s99s', 0, ['平胡']],
  ];
  for (const [code, om, want] of cases) {
    const got = winTypes(toCounts(parseMany(code)), om);
    assert.deepEqual(got, want, `${code}: 番型 ${got} != ${want}`);
  }
  // 金钩钓：4 个面子全亮出，手里只剩将
  const got = winTypes(toCounts(parseMany('99p')), 4);
  assert.ok(got.includes('金钩钓'), `金钩钓漏判: ${got}`);
});

/* ---------- 2. 与独立参考实现对拍 ---------- */
test('550 个随机手牌：和牌判定与独立参考实现一致', () => {
  const rng = makeRng(20261006);
  for (let k = 0; k < 400; k++) {
    const n = rng.choice([13, 14]);
    const counts = randomCounts(n, rng);
    assert.equal(isWin(counts), refIsWin(counts), `和牌判定不一致: ${counts}`);
    // 带定缺也对拍一次
    const v = rng.choice(['m', 's', 'p']);
    assert.equal(isWin(counts, 0, v), refIsWin(counts, 0, v), `定缺(${v})和牌判定不一致`);
  }
  // 副露（碰/杠）也对拍
  for (let k = 0; k < 150; k++) {
    const om = rng.between(1, 3);
    const counts = randomCounts(14 - 3 * om, rng);
    assert.equal(isWin(counts, om), refIsWin(counts, om), `副露 ${om} 个和牌判定不一致`);
  }
});

test('听牌的定义就是"摸到某张就能和"：220 个随机 13 张手牌', () => {
  const rng = makeRng(31415);
  let checked = 0;
  for (let k = 0; k < 220; k++) {
    const counts = randomCounts(13, rng);
    const st = shanten(counts);
    let hasWinningDraw = false;
    for (let i = 0; i < N_KINDS; i++) {
      if (counts[i] >= 4) continue;
      const c = counts.slice();
      c[i] += 1;
      if (refIsWin(c)) {
        hasWinningDraw = true;
        break;
      }
    }
    assert.equal(
      st === 0,
      hasWinningDraw,
      `向听=${st} 与「是否存在和牌张」=${hasWinningDraw} 矛盾`,
    );
    checked += 1;
  }
  assert.ok(checked >= 220);
});

test('向听数边界：13 张 ≥0；和的牌去掉任一张 ≤0', () => {
  const rng = makeRng(2718);
  for (let k = 0; k < 300; k++) {
    const counts = randomCounts(13, rng);
    const st = shanten(counts);
    assert.ok(st >= 0 && st <= 8, `13 张手牌向听越界: ${st} ${counts}`);
  }

  // 和牌手牌用**构造**的，保证真的覆盖到
  let checked = 0;
  for (let k = 0; k < 400; k++) {
    const counts = rng.random() < 0.7 ? makeWinCounts(rng) : makeChiitoiCounts(rng);
    assert.ok(refIsWin(counts), `构造出来的手牌竟然不和: ${counts}`);
    assert.equal(shanten(counts), -1, `已和的手牌向听不是 -1`);
    for (let i = 0; i < N_KINDS; i++) {
      if (counts[i] === 0) continue;
      const c = counts.slice();
      c[i] -= 1;
      const st = shanten(c);
      assert.ok(st <= 0, `从和牌手牌去掉 ${tileAt(i).code} 后向听 ${st} > 0`);
      checked += 1;
    }
  }
  assert.ok(checked > 3000, `去掉的张数太少，覆盖不够: ${checked}`);
});

/* ---------- 3. 定缺 ---------- */
test('定缺：缺门牌必须优先打、不参与进张、手里有缺门牌时不能和', () => {
  const counts = toCounts(parseMany('123m456m789m99p 123s'));
  assert.equal(counts.reduce((a, b) => a + b, 0), 14);
  assert.equal(isWin(counts), true, '无缺门时应该能和');
  // 定缺条子：手里有 123s 就不能和
  assert.equal(isWin(counts, 0, 's'), false, '手里还有缺门牌时不能和');
  // 缺门牌必须优先打（只列手里真有的那几张缺门牌）
  const voidIdx = [];
  for (let i = 0; i < N_KINDS; i++) if (suitOf(i) === 's' && counts[i] > 0) voidIdx.push(i);
  assert.deepEqual(legalDiscards(counts, 's'), voidIdx, '定缺后应该只能打缺门牌');
  // 打完缺门牌后恢复自由：手里没有缺门牌时不该再只推荐缺门
  const clean = toCounts(parseMany('123m456m789m99p'));
  assert.ok(
    legalDiscards(clean, 's').every((i) => suitOf(i) !== 's'),
    '手里没有缺门牌时不该推荐打缺门',
  );
  assert.equal(legalDiscards(clean, 's').length, 10, '1-9m + 9p 共 10 个牌种可打');
  // 缺门牌不参与进张
  const [, detail] = ukeire(toCounts(parseMany('123m456m789m12s95p')), 0, 'p');
  assert.ok(detail.every((d) => suitOf(d.idx) !== 'p'), '缺门的牌不该算进张');
});

/* ---------- 4. 进张与"打哪张" ---------- */
test('进张枚数正确、打哪张排序单调且取最小向听', () => {
  // 听牌：123m456m789m12s99p 听 3s（剩余 4 张）
  const counts = toCounts(parseMany('123m456m789m12s99p'));
  assert.equal(shanten(counts), 0);
  const [n, detail] = ukeire(counts);
  assert.equal(n, 4, `应该听 4 张 3s，实际 ${n}`);
  assert.deepEqual(detail.map((d) => d.tile), ['3s']);

  // 打哪张：孤张应该被排在最前
  const c2 = toCounts(parseMany('123m456m789m12s9p5p'));
  const rows = discardAnalysis(c2);
  assert.equal(rows[0].shanten, 1, `最优打法应向听 1，实际 ${JSON.stringify(rows[0])}`);
  assert.ok(['5p', '9p'].includes(rows[0].discard), `应该打孤张，实际 ${rows[0].discard}`);
  // 排序单调：向听不增、同向听进张不减
  for (let k = 0; k + 1 < rows.length; k++) {
    const a = rows[k];
    const b = rows[k + 1];
    assert.ok(
      a.shanten < b.shanten || (a.shanten === b.shanten && a.ukeire >= b.ukeire),
      `排序不对: ${JSON.stringify(a)} ${JSON.stringify(b)}`,
    );
  }

  // 随机手牌：最优打的向听必须等于所有打法里的最小值
  const rng = makeRng(99);
  for (let k = 0; k < 60; k++) {
    const c = randomCounts(14, rng);
    const rows2 = discardAnalysis(c);
    if (!rows2.length) continue;
    assert.equal(rows2[0].shanten, Math.min(...rows2.map((r) => r.shanten)), '没取到最小向听');
  }
});

/* ---------- 5. 牌的读数必须是汉字 ---------- */
test('牌面读数必须是汉字（3m → 三万）', () => {
  assert.equal(tileAt(0).code, '1m');
  assert.equal(tileAt(0).name, '一万');
  assert.equal(tileAt(8).code, '9m');
  assert.equal(tileAt(8).name, '九万');
  assert.equal(tileAt(9).name, '一条');
  assert.equal(tileAt(17).name, '九条');
  assert.equal(tileAt(18).name, '一筒');
  assert.equal(tileAt(26).name, '九筒');
  for (let i = 0; i < N_KINDS; i++) {
    const t = tileAt(i);
    assert.equal(t.name, CN_NUMBERS[t.rank] + SUIT_NAMES[t.suit]);
    assert.ok('一二三四五六七八九'.includes(t.name[0]), t.name);
    assert.ok('万条筒'.includes(t.name[t.name.length - 1]), t.name);
    assert.equal(parse(t.code), t.idx, `${t.code} 无法往返解析`);
    // 读数里不该再出现阿拉伯数字或拉丁编码
    assert.ok(
      ![...t.name].some((ch) => /[0-9a-z]/i.test(ch)),
      t.name,
    );
  }
});

/* ---------- 额外：基准耗时（面板要用，不能慢） ---------- */
test('advise 单次耗时可接受（<400ms）', () => {
  const rng = makeRng(5);
  const counts = randomCounts(14, rng);
  const t0 = performance.now();
  const { discardAnalysis: fn } = { discardAnalysis };
  fn(counts);
  const dt = performance.now() - t0;
  assert.ok(dt < 400, `discardAnalysis 太慢: ${dt.toFixed(1)}ms`);
});

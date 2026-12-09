/**
 * evaluator 测试：牌型分类、大小顺序、7 选 5 正确性。
 * 断言口径以 vendored pokersolver 为准（引擎摊牌也用它），
 * 同时校验 equity.js 里内置的快速评估器与 pokersolver 同序。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { createPokersolverEvaluator } from '../js/engine.js';
import { evaluateCards, categoryNameOfScore } from '../js/equity.js';
import { makeDeck, mulberry32, shuffle } from '../js/deck.js';

const require = createRequire(import.meta.url);
const { Hand: PsHand } = require('../vendor/pokersolver.js');
const evaluator = createPokersolverEvaluator(PsHand);

const codes = (s) => s.split(' ');
const vendorRank = (s) => evaluator.evaluate(codes(s));
const vendorName = (s) => evaluator.category(vendorRank(s));

function combos5(cards) {
  const out = [];
  for (let a = 0; a < cards.length - 4; a += 1) {
    for (let b = a + 1; b < cards.length - 3; b += 1) {
      for (let c = b + 1; c < cards.length - 2; c += 1) {
        for (let d = c + 1; d < cards.length - 1; d += 1) {
          for (let e = d + 1; e < cards.length; e += 1) {
            out.push([cards[a], cards[b], cards[c], cards[d], cards[e]]);
          }
        }
      }
    }
  }
  return out;
}

const CATEGORY_CASES = [
  ['As Ks Qs Js Ts 2h 3d', '皇家同花顺'],
  ['As 2s 3s 4s 5s 9h 9d', '同花顺'],
  ['9s 9h 9d 9c 2s 3d 4h', '四条'],
  ['9s 9h 9d 2c 2s 3d 4h', '葫芦'],
  ['As Ks Qs Js 9s 2h 3d', '同花'],
  ['9s 8h 7d 6c 5s 2h 3d', '顺子'],
  ['9s 9h 9d 2c 5s 3d 4h', '三条'],
  ['9s 9h 2d 2c 5s 3d 4h', '两对'],
  ['9s 9h 8d 2c 5s 3d 4h', '一对'],
  ['9s 8h 7d 2c 5s 3d 4h', '高牌'],
];

test('9 种牌型的中文名映射正确（含皇家同花顺）', () => {
  for (const [hand, want] of CATEGORY_CASES) {
    assert.equal(vendorName(hand), want, `${hand} 应为 ${want}`);
  }
  // 快速评估器不区分「皇家」，统一报同花顺，但分类编号必须与 pokersolver 同档
  assert.equal(categoryNameOfScore(evaluateCards(codes('As Ks Qs Js Ts 2h 3d'))), '同花顺');
});

test('牌型大小顺序：同花顺 > 四条 > 葫芦 > 同花 > 顺子 > 三条 > 两对 > 一对 > 高牌', () => {
  const ascending = [
    '9s 8h 7d 2c 5s 3d 4h', // 高牌
    '9s 9h 8d 2c 5s 3d 4h', // 一对
    '9s 9h 2d 2c 5s 3d 4h', // 两对
    '9s 9h 9d 2c 5s 3d 4h', // 三条
    '9s 8h 7d 6c 5s 2h 3d', // 顺子
    'As Ks Qs Js 9s 2h 3d', // 同花
    '9s 9h 9d 2c 2s 3d 4h', // 葫芦
    '9s 9h 9d 9c 2s 3d 4h', // 四条
    'As 2s 3s 4s 5s 9h 9d', // 同花顺
  ];
  for (let i = 1; i < ascending.length; i += 1) {
    const weak = ascending[i - 1];
    const strong = ascending[i];
    assert.ok(
      evaluateCards(codes(strong)) > evaluateCards(codes(weak)),
      `快速评估器：${strong} 应大于 ${weak}`,
    );
    assert.equal(evaluator.compare(vendorRank(strong), vendorRank(weak)), 1, `${strong} 应大于 ${weak}`);
    assert.equal(evaluator.compare(vendorRank(weak), vendorRank(strong)), -1, `${weak} 应小于 ${strong}`);
  }
});

test('踢脚与轮子：A-2-3-4-5 顺子小于 6 高顺子，踢脚正确比较', () => {
  assert.ok(
    evaluateCards(codes('2s 3h 4d 5c 6s Kd Qh')) >
    evaluateCards(codes('As 2h 3d 4c 5s Kd Qh')),
  );
  assert.equal(
    evaluator.compare(
      vendorRank('Ks Kh Ad 7c 5s 3d 2h'),
      vendorRank('Ks Kh Qd 7c 5s 3d 2h'),
    ),
    1,
  );
  // 完全同牌力（同点不同花色）= 平局
  assert.equal(
    evaluator.compare(
      vendorRank('As Kh 9d 7c 5s 3d 2h'),
      vendorRank('Ah Kd 9s 7d 5h 3c 2s'),
    ),
    0,
  );
  // 轮子同花顺也小于 6 高同花顺
  assert.equal(
    evaluator.compare(
      vendorRank('As 2s 3s 4s 5s 9h 9d'),
      vendorRank('2s 3s 4s 5s 6s 9h 9d'),
    ),
    -1,
  );
});

test('7 选 5：与 pokersolver 对 7 张的整体评估一致', () => {
  const rng = mulberry32(20261210);
  const deck = makeDeck();
  for (let t = 0; t < 300; t += 1) {
    shuffle(deck, rng);
    const seven = deck.slice(0, 7);

    let bestScore = -1;
    let bestCombo = null;
    for (const combo of combos5(seven)) {
      const score = evaluateCards(combo);
      if (score > bestScore) {
        bestScore = score;
        bestCombo = combo;
      }
    }

    // 快速评估器：7 张整体分数 = 最优 5 张子集分数
    assert.equal(evaluateCards(seven), bestScore, `7 张整体应等于最优 5 张: ${seven.join(' ')}`);

    // pokersolver：7 张整体与「我们挑出的最优 5 张」同牌力
    const vendorFull = PsHand.solve(seven);
    const vendorBest = PsHand.solve(bestCombo);
    assert.equal(
      vendorFull.compare(vendorBest),
      0,
      `pokersolver 的 7 张结果应与最优 5 张一致: ${seven.join(' ')} / ${bestCombo.join(' ')}`,
    );
  }
});

test('快速评估器与 pokersolver 同序（随机对拍）', () => {
  const rng = mulberry32(7);
  const deck = makeDeck();
  for (let t = 0; t < 400; t += 1) {
    shuffle(deck, rng);
    const a = deck.slice(0, 7);
    const b = deck.slice(7, 14);
    const fast = Math.sign(evaluateCards(a) - evaluateCards(b));
    const vendor = Math.sign(evaluator.compare(PsHand.solve(a), PsHand.solve(b)));
    assert.equal(fast, vendor, `${a.join(' ')} vs ${b.join(' ')} 的比较方向不一致`);
  }
});

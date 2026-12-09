/**
 * AI 测试：固定 seed 可复现、GTO 在胜率明显高于底池赔率时不弃牌、
 * 每个风格都有混合动作、决策永远是合法动作。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { Hand, Action, createPokersolverEvaluator, PREFLOP } from '../js/engine.js';
import { decide, advise, holeStrength, potOddsNeeded, assignStyles, STYLE_KEYS } from '../js/ai.js';
import { mulberry32 } from '../js/deck.js';

const require = createRequire(import.meta.url);
const { Hand: PsHand } = require('../vendor/pokersolver.js');
const evaluator = createPokersolverEvaluator(PsHand);

/** 不许弃牌、只能跟/加的 stub 胜率函数 */
const stubEquity = (value) => () => ({ equity: value });

/** 造一个翻牌后、座位 0 需要跟注 toCall 的局面（pot 由 totalBet 决定） */
function flopState({ pot = 40, toCall = 10 } = {}) {
  const g = new Hand([200, 200], { button: 0, evaluator });
  let guard = 0;
  while (g.street === PREFLOP && g.toAct !== null && guard < 20) {
    const acts = g.legalActions();
    g.apply(acts.find((a) => a.kind === 'call') || acts.find((a) => a.kind === 'check'));
    guard += 1;
  }
  assert.equal(g.toAct, 0, '翻牌后应轮到座位 0');
  g.totalBet = [Math.floor(pot / 2), pot - Math.floor(pot / 2)];
  g.currentBet = g.streetBet[0] + toCall;
  return g;
}

function distribution(style, value, rngSeed = 4321, n = 400) {
  const g = flopState();
  const rng = mulberry32(rngSeed);
  const out = {};
  for (let i = 0; i < n; i += 1) {
    const a = decide(g, 0, stubEquity(value), { style, rng, mix: true, nOpponents: 1 });
    out[a.kind] = (out[a.kind] || 0) + 1;
  }
  return out;
}

test('同一 seed 决策可复现', () => {
  for (const style of STYLE_KEYS) {
    const g = flopState({ pot: 40, toCall: 10 });
    const a = decide(g, 0, stubEquity(0.5), { style, rng: mulberry32(99), nOpponents: 1 });
    const b = decide(g, 0, stubEquity(0.5), { style, rng: mulberry32(99), nOpponents: 1 });
    assert.deepEqual(
      { kind: a.kind, amount: a.amount },
      { kind: b.kind, amount: b.amount },
      `${style} 同 seed 应给出同一决策`,
    );
  }
});

test('GTO 风格：equity 明显高于底池赔率时绝不弃牌', () => {
  const g = flopState({ pot: 40, toCall: 10 }); // 需要 20% 胜率
  assert.ok(Math.abs(potOddsNeeded(10, 40) - 0.2) < 1e-12);
  const rng = mulberry32(20261210);
  for (let i = 0; i < 300; i += 1) {
    const a = decide(g, 0, stubEquity(0.75), { style: 'gto_approx', rng, nOpponents: 1 });
    assert.notEqual(a.kind, 'fold', `第 ${i} 次在 75% 胜率下弃牌（赔率只要 20%）`);
  }
  // 确定性模式（mix=false）同样不弃
  const deterministic = decide(g, 0, stubEquity(0.75), {
    style: 'gto_approx',
    mix: false,
    nOpponents: 1,
  });
  assert.notEqual(deterministic.kind, 'fold');
});

test('三种风格在每个牌力档位都有混合动作（读不死）', () => {
  for (const style of STYLE_KEYS) {
    const weak = distribution(style, 0.1);
    const mid = distribution(style, 0.5);
    const strong = distribution(style, 0.95);
    assert.ok((weak.raise || 0) > 0, `${style} 弱牌从不诈唬: ${JSON.stringify(weak)}`);
    assert.ok((strong.call || 0) > 0, `${style} 强牌从不慢打: ${JSON.stringify(strong)}`);
    for (const [name, dist] of [['弱', weak], ['中', mid], ['强', strong]]) {
      assert.ok(
        Object.keys(dist).length >= 2,
        `${style} ${name}牌只有单一动作: ${JSON.stringify(dist)}`,
      );
    }
  }
});

test('决策永远是合法动作（含翻牌前/翻牌后、全下夹紧）', () => {
  const states = [
    new Hand([200, 200, 200, 200], { button: 0, evaluator }),
    new Hand([12, 200, 80, 3], { button: 2, evaluator }),
    new Hand([200, 200], { button: 0, evaluator }),
  ];
  const rng = mulberry32(1234);
  for (const g of states) {
    let guard = 0;
    while (g.toAct !== null && guard < 80) {
      const idx = g.toAct;
      const legal = g.legalActions();
      const aliveOpponents = Math.max(
        1,
        g.inHand.filter((v, j) => v && j !== idx).length,
      );
      const style = STYLE_KEYS[guard % 3];
      const a = decide(g, idx, stubEquity(0.5), { style, rng, nOpponents: aliveOpponents });
      const ok = legal.some(
        (x) => x.kind === a.kind && (a.kind !== 'raise' || x.amount === a.amount),
      );
      assert.ok(ok, `非法动作 ${a.label}（合法：${legal.map((x) => x.label).join(' / ')}）`);
      g.apply(a);
      guard += 1;
    }
    assert.ok(g.result, '自搏应能结算');
  }
});

test('holeStrength：大对子最高、72o 最低', () => {
  assert.equal(holeStrength(['As', 'Ad']), 1.0);
  assert.equal(holeStrength(['Ks', 'Kd']), 1.0);
  assert.ok(Math.abs(holeStrength(['7s', '2d']) - 0.2) < 1e-12);
  assert.ok(holeStrength(['As', 'Ks']) > holeStrength(['As', 'Kd']), '同花 AK 强于杂色 AK');
  assert.ok(holeStrength(['2s', '2d']) > holeStrength(['7s', '2d']));
});

test('数学建议：高于赔率跟/加，明显低于赔率弃牌', () => {
  const g = flopState({ pot: 40, toCall: 10 }); // 需要 20%
  const good = advise(g, 0, 0.5);
  assert.notEqual(good.action, 'fold');
  assert.ok(['call', 'raise'].includes(good.action));

  const bad = advise(g, 0, 0.05);
  assert.equal(bad.action, 'fold');

  const monster = advise(g, 0, 0.95);
  assert.equal(monster.action, 'raise');

  // 无人下注时不会建议「跟注/弃牌」
  const noBet = flopState({ pot: 40, toCall: 0 });
  const checked = advise(noBet, 0, 0.4);
  assert.ok(['check', 'raise'].includes(checked.action));
});

test('每手风格分配是三种风格的随机排列', () => {
  const seen = new Set();
  for (let i = 0; i < 20; i += 1) {
    const styles = assignStyles(mulberry32(1000 + i));
    assert.equal(styles.length, 3);
    assert.deepEqual(styles.slice().sort(), STYLE_KEYS.slice().sort());
    seen.add(styles.join(','));
  }
  assert.ok(seen.size > 1, '每次分配应真的打乱');
});

test('翻牌前 AA 面对下注从不弃牌（GTO 近似）', () => {
  // 固定牌堆：座位 0 拿 AA（牌堆从末尾发牌，所以倒序给）
  const codesList = [
    'As', 'Ad', '2c', '3c', '2d', '3d', '4c', '4d',
    '5c', '6c', '7c', '8c', '9c',
  ];
  const g = new Hand([200, 200, 200, 200], {
    button: 0,
    evaluator,
    deck: codesList.slice().reverse(),
  });
  // 让 UTG（座位 3）加注，轮到按钮（座位 0）
  g.apply(new Action('raise', 8));
  assert.equal(g.toAct, 0);
  const rng = mulberry32(31);
  for (let i = 0; i < 100; i += 1) {
    const a = decide(g, 0, stubEquity(0), { style: 'gto_approx', rng, nOpponents: 3 });
    assert.notEqual(a.kind, 'fold');
  }
});

/**
 * equity 测试：蒙特卡洛口径、固定 seed 可复现、缓存、底池赔率/EV。
 * 期望值来自 Python 原实现（equity_vs_hand / equity_vs_random 跑 2 万次的结果）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  equity,
  cachedEquity,
  clearEquityCache,
  equityCacheSize,
  potOdds,
  evCall,
  EQUITY_BASE_ITERS,
  EQUITY_MAX_ITERS,
} from '../js/equity.js';
import { mulberry32 } from '../js/deck.js';

const heroBoard = (hero, board, opts) => equity(hero, board, { adaptive: false, ...opts });

test('AA vs KK 翻牌前约 82%', () => {
  const r = heroBoard(['As', 'Ad'], [], {
    villainHole: ['Ks', 'Kd'],
    iters: 5000,
    rng: mulberry32(2026),
  });
  assert.ok(r.iters === 5000, '应恰好跑 5000 次');
  assert.ok(Math.abs(r.equity - 0.82) <= 0.04, `AA vs KK 胜率应约 82%，实得 ${(r.equity * 100).toFixed(2)}%`);
  assert.ok(r.win > 0.75 && r.lose > 0.1 && r.lose < 0.25, `win/lose 分布异常: ${JSON.stringify(r)}`);
});

test('同花听牌翻牌约 35%（对已成对的手牌）', () => {
  // 7s8s 在 2s5sTh 上只有同花听牌（没有对子、没有高张），对 9h9d 约 35~39%
  const r = heroBoard(['7s', '8s'], ['2s', '5s', 'Th'], {
    villainHole: ['9h', '9d'],
    iters: 5000,
    rng: mulberry32(11),
  });
  assert.ok(
    Math.abs(r.equity - 0.35) <= 0.05,
    `同花听牌翻牌胜率应约 35%，实得 ${(r.equity * 100).toFixed(2)}%`,
  );
});

test('固定 seed 可复现：两次结果完全一致', () => {
  const run = () =>
    equity(['As', 'Ks'], ['9s', '4s', '2h'], {
      villainHole: ['Qd', 'Qh'],
      iters: 2000,
      rng: mulberry32(777),
      adaptive: false,
    });
  const a = run();
  const b = run();
  assert.deepEqual(a, b);
});

test('多路平局：公共牌成牌时每人 1/4 份额', () => {
  const r = equity(['2h', '3d'], ['As', 'Ks', 'Qs', 'Js', 'Ts'], {
    nOpponents: 3,
    iters: 50,
    rng: mulberry32(5),
    adaptive: false,
  });
  assert.equal(r.equity, 0.25, '三家对手都只能打公共牌，四家平分');
  assert.equal(r.tie, 1);
  assert.equal(r.win, 0);
  assert.equal(r.lose, 0);
});

test('随机对手数量最多受剩余牌限制，非法输入报错', () => {
  assert.throws(() => equity(['As'], [], { iters: 10 }), /两张底牌/);
  assert.throws(
    () => equity(['As', 'Kd'], ['2s', '3s', '4s', '5s', '6s', '7s'], { iters: 10 }),
    /公共牌最多 5 张/,
  );
  assert.throws(() => equity(['As', 'Ad'], [], { iters: 10, nOpponents: 0 }), /对手数量至少 1/);
});

test('缓存：同一底牌/公共牌/对手数命中，clear 后清空', () => {
  clearEquityCache();
  assert.equal(equityCacheSize(), 0);
  const a = cachedEquity(['As', 'Ad'], ['Kh', '7c', '2d'], { nOpponents: 2 });
  assert.equal(equityCacheSize(), 1);
  const b = cachedEquity(['As', 'Ad'], ['Kh', '7c', '2d'], { nOpponents: 2 });
  assert.equal(a, b, '第二次应直接返回缓存对象');
  // 对手数不同 -> 不同缓存条目
  cachedEquity(['As', 'Ad'], ['Kh', '7c', '2d'], { nOpponents: 3 });
  assert.equal(equityCacheSize(), 2);
  clearEquityCache();
  assert.equal(equityCacheSize(), 0);
});

test('自适应抽样：次数在 2000~8000 之间且是基础块的整数倍', () => {
  const r = cachedEquity(['As', 'Ks'], [], { nOpponents: 1 });
  assert.ok(r.iters >= EQUITY_BASE_ITERS && r.iters <= EQUITY_MAX_ITERS, `iters=${r.iters}`);
  assert.equal(r.iters % EQUITY_BASE_ITERS, 0);
  assert.ok(r.equity > 0.4 && r.equity < 0.7, `AKs 对随机手牌应约 67%，实得 ${r.equity}`);
});

test('底池赔率与跟注 EV', () => {
  assert.equal(potOdds(0, 40), 0);
  assert.equal(potOdds(10, 40), 10 / 50);
  assert.ok(Math.abs(potOdds(2, 8) - 0.2) < 1e-12);
  // EV 口径：eq*(pot+call) - (1-eq)*call
  assert.ok(Math.abs(evCall(0.3, 40, 10) - (0.3 * 50 - 0.7 * 10)) < 1e-12);
  assert.ok(evCall(0.5, 40, 10) > 0);
  assert.ok(evCall(0.1, 40, 10) < 0);
});

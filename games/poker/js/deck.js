/**
 * 牌的表示与洗牌。
 *
 * 牌码 = 点数 + 花色，例如 'As'（黑桃 A）、'Td'（方块 10）、'9c'（梅花 9）。
 * 点数顺序 2..9 T J Q K A（A 记 14）；花色 s 黑桃 / h 红桃 / d 方块 / c 梅花。
 * 与 Python 原实现 cards.py 完全一致：牌堆按「点数优先、花色次之」生成，
 * 洗牌是原地 Fisher-Yates，发牌从牌堆末尾 pop（测试里构造固定牌堆时按此约定倒序给牌）。
 *
 * 随机源统一是「返回 [0,1) 的函数」，可以用 mulberry32(seed) 造一个可复现的。
 */

export const RANKS = '23456789TJQKA';
export const SUITS = 'shdc';

export const SUIT_SYMBOLS = { s: '♠', h: '♥', d: '♦', c: '♣' };
export const SUIT_NAMES = { s: '黑桃', h: '红桃', d: '方块', c: '梅花' };
export const RANK_LABELS = { T: '10', J: 'J', Q: 'Q', K: 'K', A: 'A' };

const RV = new Map([...RANKS].map((r, i) => [r, i + 2]));

/** 牌码 -> 点数（2..14） */
export function rankValue(code) {
  const v = RV.get(code[0]);
  if (v === undefined) throw new Error(`无效牌码: ${code}`);
  return v;
}

/** 牌码 -> 花色字母 */
export function suitOf(code) {
  return code[1];
}

/** 红色花色（红桃/方块） */
export function isRed(code) {
  const s = code[1];
  return s === 'h' || s === 'd';
}

/** 展示用：{ rank:'A', suit:'♠', red:false, text:'黑桃A' } */
export function cardLabel(code) {
  const rank = RANK_LABELS[code[0]] || code[0];
  return {
    code,
    rank,
    suit: SUIT_SYMBOLS[code[1]] || '',
    suitName: SUIT_NAMES[code[1]] || '',
    red: isRed(code),
    text: `${SUIT_NAMES[code[1]] || ''}${rank}`,
  };
}

/** 52 张牌，顺序与 Python 的 make_deck() 相同（2s 2h 2d 2c 3s ...） */
export function makeDeck() {
  const deck = [];
  for (const r of RANKS) for (const s of SUITS) deck.push(r + s);
  return deck;
}

/**
 * mulberry32：小而稳定的可播种随机源，返回 () => [0,1)。
 * 用来让「同一 seed 的牌局 / AI 决策可复现」。
 */
export function mulberry32(seed) {
  let a = (seed >>> 0) || 0x9e3779b9;
  return function random() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 把 seed / 随机函数 / {random} 统一成 () => [0,1) */
export function toRng(seedOrRng) {
  if (typeof seedOrRng === 'function') return seedOrRng;
  if (typeof seedOrRng === 'number') return mulberry32(seedOrRng);
  if (seedOrRng && typeof seedOrRng.random === 'function') return () => seedOrRng.random();
  return Math.random;
}

/** 原地洗牌，返回同一个数组。rng 可传 seed 数字。 */
export function shuffle(deck, seedOrRng) {
  const rng = toRng(seedOrRng);
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  return deck;
}

/**
 * 发牌：先洗牌，再按座位依次发 cardsEach 张（从牌堆末尾取），最后发公共牌。
 * 返回 { hands, board, deck }，deck 为剩余牌堆（末尾是下一张）。
 */
export function deal(nPlayers, cardsEach, community, seedOrRng) {
  const rng = toRng(seedOrRng);
  const deck = shuffle(makeDeck(), rng);
  const hands = [];
  for (let i = 0; i < nPlayers; i += 1) {
    const hole = [];
    for (let k = 0; k < cardsEach; k += 1) hole.push(deck.pop());
    hands.push(hole);
  }
  const board = [];
  for (let i = 0; i < community; i += 1) board.push(deck.pop());
  return { hands, board, deck };
}

/** 从一副牌里去掉已知牌，返回新数组（保持顺序）。 */
export function remainingDeck(known) {
  const used = new Set(known);
  return makeDeck().filter((c) => !used.has(c));
}

/** 牌码转扑克司公认的文本，如 'Ts' -> '10s'（调试用） */
export function codeToText(code) {
  return code === null || code === undefined ? '?' : `${code[0] === 'T' ? '10' : code[0]}${code[1]}`;
}

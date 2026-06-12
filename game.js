// Texas Hold'em Game Engine - v2
// 完整德州扑克逻辑：牌堆、洗牌、比牌、边池计算

const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const RANK_VALUES = { '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14 };

function createDeck() {
  const deck = [];
  for (const s of SUITS) for (const r of RANKS) deck.push({ suit: s, rank: r, value: RANK_VALUES[r] });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// ===== 牌型评估 =====
// rank: 9=同花顺, 8=四条, 7=葫芦, 6=同花, 5=顺子, 4=三条, 3=两对, 2=一对, 1=高牌
function evalHand(cards) {
  const combos = combinations(cards, 5);
  let best = { rank: 0, tiebreak: [] };
  for (const c of combos) {
    const h = eval5(c);
    if (h.rank > best.rank || (h.rank === best.rank && compareTiebreak(h.tiebreak, best.tiebreak) > 0)) {
      best = h;
    }
  }
  return best;
}

function combinations(arr, k) {
  const res = [];
  const helper = (start, combo) => {
    if (combo.length === k) { res.push([...combo]); return; }
    for (let i = start; i < arr.length; i++) {
      combo.push(arr[i]); helper(i + 1, combo); combo.pop();
    }
  };
  helper(0, []);
  return res;
}

function eval5(cards) {
  const vals = cards.map(c => c.value).sort((a, b) => b - a);
  const suits = cards.map(c => c.suit);
  const counts = {};
  vals.forEach(v => counts[v] = (counts[v] || 0) + 1);
  const groups = Object.entries(counts).map(([v, c]) => ({ v: +v, c })).sort((a, b) => b.c - a.c || b.v - a.v);

  const isFlush = suits.every(s => s === suits[0]);
  const uniq = [...new Set(vals)].sort((a, b) => b - a);
  let straightHigh = 0;
  if (uniq.length === 5) {
    if (uniq[0] - uniq[4] === 4) straightHigh = uniq[0];
    else if (uniq[0] === 14 && uniq[1] === 5 && uniq[2] === 4 && uniq[3] === 3 && uniq[4] === 2) straightHigh = 5;
  }

  if (isFlush && straightHigh) return { rank: 9, tiebreak: [straightHigh] };
  if (groups[0].c === 4) return { rank: 8, tiebreak: [groups[0].v, groups[1].v] };
  if (groups[0].c === 3 && groups[1].c === 2) return { rank: 7, tiebreak: [groups[0].v, groups[1].v] };
  if (isFlush) return { rank: 6, tiebreak: vals };
  if (straightHigh) return { rank: 5, tiebreak: [straightHigh] };
  if (groups[0].c === 3) return { rank: 4, tiebreak: [groups[0].v, groups[1].v, groups[2].v] };
  if (groups[0].c === 2 && groups[1].c === 2) return { rank: 3, tiebreak: [groups[0].v, groups[1].v, groups[2].v] };
  if (groups[0].c === 2) return { rank: 2, tiebreak: [groups[0].v, groups[1].v, groups[2].v, groups[3].v] };
  return { rank: 1, tiebreak: vals };
}

function compareTiebreak(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const av = a[i] || 0, bv = b[i] || 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}

const HAND_NAMES = {
  1: '高牌', 2: '一对', 3: '两对', 4: '三条', 5: '顺子',
  6: '同花', 7: '葫芦', 8: '四条', 9: '同花顺'
};

// ===== 边池计算 =====
// contributions: Map<seatIdx, totalBet>
// foldedSet: Set<seatIdx>
// hands: Map<seatIdx, handEval>
// returns: [{ winners: [...], amount: number }]
function computeSidePots(contributions, foldedSet, hands) {
  // Get all unique bet levels (including 0 and max)
  const betAmounts = [...new Set([0, ...contributions.values()])].sort((a, b) => a - b);
  const pots = [];
  // for each level, compute marginal pot
  for (let i = 0; i < betAmounts.length - 1; i++) {
    const level = betAmounts[i];
    const nextLevel = betAmounts[i + 1];
    const diff = nextLevel - level;
    if (diff <= 0) continue;
    // all players who contributed at least nextLevel pay 'diff' into this pot
    let eligible = [];
    let total = 0;
    for (const [seatIdx, amt] of contributions.entries()) {
      if (amt >= nextLevel) {
        total += diff;
        if (!foldedSet.has(seatIdx)) eligible.push(seatIdx);
      }
    }
    if (total > 0) {
      pots.push({ amount: total, eligible });
    }
  }
  // Now determine winners for each pot
  const results = [];
  for (const pot of pots) {
    if (pot.eligible.length === 0) continue;
    // find best hand among eligible
    let bestRank = -1, bestTb = [], winners = [];
    for (const s of pot.eligible) {
      const h = hands[s];
      if (!h) continue;
      if (h.rank > bestRank || (h.rank === bestRank && compareTiebreak(h.tiebreak, bestTb) > 0)) {
        bestRank = h.rank; bestTb = h.tiebreak; winners = [s];
      } else if (h.rank === bestRank && compareTiebreak(h.tiebreak, bestTb) === 0) {
        winners.push(s);
      }
    }
    if (winners.length > 0) {
      const share = Math.floor(pot.amount / winners.length);
      const remainder = pot.amount - share * winners.length;
      results.push({ winners, share, remainder, amount: pot.amount });
    }
  }
  return results;
}

module.exports = { createDeck, evalHand, HAND_NAMES, computeSidePots, RANK_VALUES };

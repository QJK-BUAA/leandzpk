// Texas Hold'em Game Engine — Pure logic, no I/O
// Handles: deck, betting rounds, pot management, hand evaluation

const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const RANK_VALUES = { '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14 };

function createDeck() {
  const deck = [];
  for (const s of SUITS) for (const r of RANKS) deck.push({ suit: s, rank: r, value: RANK_VALUES[r] });
  // Fisher-Yates
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// ===== Hand evaluation =====
// Returns { rank: 0..9, tiebreak: [...] } where higher wins.
// rank: 9=Straight Flush, 8=Quads, 7=Full House, 6=Flush, 5=Straight,
//       4=Three of a kind, 3=Two pair, 2=One pair, 1=High card

function evalHand(cards) {
  // cards: array of 5..7 {value, suit}
  const best = { rank: 0, tiebreak: [] };
  const combos = combinations(cards, 5);
  for (const c of combos) {
    const h = eval5(c);
    if (h.rank > best.rank || (h.rank === best.rank && compareTiebreak(h.tiebreak, best.tiebreak) > 0)) {
      best.rank = h.rank; best.tiebreak = h.tiebreak;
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

  // Straight check
  const uniq = [...new Set(vals)].sort((a, b) => b - a);
  let straightHigh = 0;
  if (uniq.length === 5) {
    if (uniq[0] - uniq[4] === 4) straightHigh = uniq[0];
    else if (uniq[0] === 14 && uniq[1] === 5 && uniq[2] === 4 && uniq[3] === 3 && uniq[4] === 2) straightHigh = 5; // wheel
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

const HAND_NAMES = ['', '高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺'];

module.exports = { createDeck, evalHand, HAND_NAMES };

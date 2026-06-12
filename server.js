// Texas Hold'em Server — Express + Socket.io
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const { createDeck, evalHand, HAND_NAMES } = require('./game');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

// ===== Global Room State =====
// Single table lobby (simple): up to 10 players. First player becomes host.
const MAX_SEATS = 10;
const room = {
  seats: new Array(MAX_SEATS).fill(null), // {id, name, chips, hand:[], folded, allIn, bet, totalBet, isHost, disconnected}
  settings: {
    smallBlind: 10,
    bigBlind: 20,
    startingChips: 1000,
    turnTime: 30, // seconds
    name: '德州扑克房间',
  },
  phase: 'lobby', // lobby | preflop | flop | turn | river | showdown | handEnd
  deck: null,
  community: [],
  pot: 0,
  currentBet: 0,
  dealerIdx: -1,
  currentIdx: -1,
  lastAggressorIdx: -1,
  handsPlayed: 0,
  minRaise: 0,
  log: [],
  showdownHands: {}, // seatIdx -> hand (for reveal at showdown)
  winners: [],       // last hand winners
  handTimer: null,
};

function activeSeats() {
  return room.seats.map((s, i) => ({ s, i })).filter(x => x.s && !x.s.disconnected);
}
function playersInHand() {
  return room.seats.map((s, i) => ({ s, i })).filter(x => x.s && !x.s.folded && x.s.chips + x.s.bet > 0);
}
function seatedPlayers() {
  return room.seats.map((s, i) => ({ s, i })).filter(x => x.s !== null);
}
function findSeatById(id) {
  for (let i = 0; i < MAX_SEATS; i++) {
    if (room.seats[i] && room.seats[i].id === id) return i;
  }
  return -1;
}
function isHost(id) {
  const seat = room.seats.find(s => s && s.id === id);
  return seat && seat.isHost;
}
function pickHost() {
  // assign first real player as host
  const first = room.seats.findIndex(s => s && !s.disconnected);
  if (first >= 0) room.seats[first].isHost = true;
}

function broadcastState() {
  io.emit('state', publicState());
}
function publicState(privateForId) {
  const seatsPub = room.seats.map((s, i) => {
    if (!s) return null;
    const isMe = privateForId && s.id === privateForId;
    const showHand = (room.phase === 'showdown' && !s.folded) || (isMe && s.hand && s.hand.length > 0);
    return {
      seat: i,
      name: s.name,
      chips: s.chips,
      bet: s.bet,
      totalBet: s.totalBet || 0,
      folded: s.folded,
      allIn: s.allIn,
      isHost: s.isHost,
      disconnected: s.disconnected,
      hand: showHand ? s.hand : (s.hand && s.hand.length ? [{ hidden: true }, { hidden: true }] : []),
      handName: (room.phase === 'showdown' && !s.folded && s.handName) || '',
    };
  });
  return {
    seats: seatsPub,
    settings: room.settings,
    phase: room.phase,
    community: room.community,
    pot: room.pot,
    currentBet: room.currentBet,
    currentIdx: room.currentIdx,
    dealerIdx: room.dealerIdx,
    handsPlayed: room.handsPlayed,
    log: room.log.slice(-50),
    winners: room.winners,
    minRaise: room.minRaise,
    turnTimeLeft: room.turnTimeLeft || 0,
    maxSeats: MAX_SEATS,
  };
}

function addLog(msg) {
  const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  room.log.push(`[${time}] ${msg}`);
  if (room.log.length > 200) room.log.shift();
}

// ===== Connection =====
io.on('connection', (socket) => {
  socket.on('join', (payload, ack) => {
    const name = (payload && payload.name || '').toString().slice(0, 12) || `玩家${Math.floor(Math.random() * 9000 + 1000)}`;
    const seatIdx = findEmptySeat();
    if (seatIdx < 0) {
      ack && ack({ ok: false, error: '桌子已满（最多10人）' });
      return;
    }
    const isFirst = seatedPlayers().length === 0;
    room.seats[seatIdx] = {
      id: socket.id,
      name,
      chips: room.settings.startingChips,
      hand: [],
      folded: false,
      allIn: false,
      bet: 0,
      totalBet: 0,
      isHost: isFirst,
      disconnected: false,
    };
    socket.join('table');
    socket.data.seatIdx = seatIdx;
    addLog(`${name} 坐到了座位 ${seatIdx + 1}`);
    ack && ack({ ok: true, seatIdx, isHost: isFirst });
    broadcastState();
  });

  socket.on('sit', (payload, ack) => {
    // re-seat at a specific empty seat from lobby
    const seatIdx = +payload.seatIdx;
    if (seatIdx < 0 || seatIdx >= MAX_SEATS || room.seats[seatIdx]) {
      ack && ack({ ok: false, error: '座位无效或已被占用' });
      return;
    }
    const currentSeat = findSeatById(socket.id);
    if (currentSeat >= 0) {
      ack && ack({ ok: false, error: '你已经在桌上了' });
      return;
    }
    // Must have joined before (we use socket.id matching via 'join') — simplified: same as join
    const name = (payload && payload.name || '').toString().slice(0, 12) || `玩家${Math.floor(Math.random() * 9000 + 1000)}`;
    const isFirst = seatedPlayers().length === 0;
    room.seats[seatIdx] = {
      id: socket.id,
      name,
      chips: room.settings.startingChips,
      hand: [],
      folded: false,
      allIn: false,
      bet: 0,
      totalBet: 0,
      isHost: isFirst,
      disconnected: false,
    };
    socket.data.seatIdx = seatIdx;
    addLog(`${name} 坐到了座位 ${seatIdx + 1}`);
    ack && ack({ ok: true, seatIdx });
    broadcastState();
  });

  socket.on('leave', () => {
    const seatIdx = findSeatById(socket.id);
    if (seatIdx < 0) return;
    const s = room.seats[seatIdx];
    addLog(`${s.name} 离开了桌子`);
    room.seats[seatIdx] = null;
    if (s.isHost) pickHost();
    broadcastState();
  });

  socket.on('updateSettings', (settings) => {
    if (!isHost(socket.id)) return;
    if (room.phase !== 'lobby' && room.phase !== 'handEnd') {
      // Only allow between hands
      if (room.phase !== 'lobby') return;
    }
    const sb = Math.max(1, +settings.smallBlind || 10);
    const bb = Math.max(sb * 2, +settings.bigBlind || sb * 2);
    const sc = Math.max(bb * 10, +settings.startingChips || 1000);
    const tt = Math.max(10, Math.min(120, +settings.turnTime || 30));
    const name = (settings.name || '德州扑克房间').toString().slice(0, 20);
    room.settings = { smallBlind: sb, bigBlind: bb, startingChips: sc, turnTime: tt, name };
    // update chip count for unseated? leave seated as is; reset seated players' chips only when explicitly requested
    addLog(`房主更新设置：小盲 ${sb} / 大盲 ${bb}，起始筹码 ${sc}，思考时间 ${tt}秒`);
    broadcastState();
  });

  socket.on('startHand', () => {
    if (!isHost(socket.id)) return;
    startHand();
  });

  socket.on('action', (action) => {
    const seatIdx = findSeatById(socket.id);
    if (seatIdx < 0 || seatIdx !== room.currentIdx) return;
    handleAction(seatIdx, action);
  });

  socket.on('chat', (msg) => {
    const seatIdx = findSeatById(socket.id);
    if (seatIdx < 0) return;
    const s = room.seats[seatIdx];
    io.emit('chat', { name: s.name, msg: (msg || '').toString().slice(0, 140), time: Date.now() });
  });

  socket.on('sitBack', () => {
    const seatIdx = findSeatById(socket.id);
    if (seatIdx >= 0) {
      room.seats[seatIdx].disconnected = false;
      broadcastState();
    }
  });

  socket.on('getState', () => {
    socket.emit('state', publicState(socket.id));
  });

  socket.on('disconnect', () => {
    const seatIdx = findSeatById(socket.id);
    if (seatIdx < 0) return;
    const s = room.seats[seatIdx];
    // During a hand, mark disconnected but keep chips (auto-fold later)
    if (room.phase === 'lobby' || room.phase === 'handEnd') {
      addLog(`${s.name} 离开了桌子`);
      room.seats[seatIdx] = null;
      if (s.isHost) pickHost();
    } else {
      s.disconnected = true;
      s.folded = true;
      addLog(`${s.name} 掉线，被视为弃牌`);
      if (seatIdx === room.currentIdx) {
        advanceToNextActive();
      }
    }
    broadcastState();
  });
});

function findEmptySeat() {
  for (let i = 0; i < MAX_SEATS; i++) {
    if (!room.seats[i]) return i;
  }
  return -1;
}

// ===== Hand Logic =====
function startHand() {
  const live = seatedPlayers().filter(x => x.s.chips > 0);
  if (live.length < 2) {
    addLog('至少需要 2 个有筹码的玩家才能开始。');
    broadcastState();
    return;
  }
  // reset per-hand state
  room.seats.forEach(s => {
    if (s) {
      s.hand = []; s.folded = s.chips <= 0; s.allIn = false; s.bet = 0; s.totalBet = 0; s.handName = '';
    }
  });
  room.deck = createDeck();
  room.community = [];
  room.pot = 0;
  room.currentBet = 0;
  room.minRaise = room.settings.bigBlind;
  room.winners = [];
  room.showdownHands = {};
  room.phase = 'preflop';
  room.handsPlayed++;

  // Advance dealer
  if (room.dealerIdx < 0 || !room.seats[room.dealerIdx] || room.seats[room.dealerIdx].chips <= 0) {
    room.dealerIdx = live[0].i;
  } else {
    let next = nextLivePlayer(room.dealerIdx);
    room.dealerIdx = next;
  }

  // Blinds: SB = player after dealer, BB = player after SB. Heads-up handled.
  const sbIdx = nextLivePlayer(room.dealerIdx);
  const bbIdx = nextLivePlayer(sbIdx);
  placeBet(sbIdx, room.settings.smallBlind, 'small blind');
  placeBet(bbIdx, room.settings.bigBlind, 'big blind');
  room.currentBet = room.settings.bigBlind;

  // Deal hole cards (2 each, to live players, starting after dealer)
  for (let round = 0; round < 2; round++) {
    let idx = nextLivePlayer(room.dealerIdx);
    const visited = new Set();
    while (idx !== room.dealerIdx && !visited.has(idx)) {
      visited.add(idx);
      if (room.seats[idx] && room.seats[idx].chips > 0) room.seats[idx].hand.push(room.deck.pop());
      idx = nextLivePlayer(idx);
    }
    // dealer last
    if (room.seats[room.dealerIdx].chips > 0) room.seats[room.dealerIdx].hand.push(room.deck.pop());
    if (visited.size === 0) break;
  }

  // First to act preflop = after BB
  room.currentIdx = nextActivePlayer(bbIdx);
  room.lastAggressorIdx = bbIdx;

  addLog(`—— 第 ${room.handsPlayed} 手牌开始 ——`);
  addLog(`${room.seats[sbIdx].name} 下小盲 ${room.settings.smallBlind}，${room.seats[bbIdx].name} 下大盲 ${room.settings.bigBlind}`);
  startTurnTimer();
  broadcastState();
  // emit private hands
  for (let i = 0; i < MAX_SEATS; i++) {
    if (room.seats[i] && room.seats[i].hand.length) {
      io.to(room.seats[i].id).emit('yourHand', { seat: i, hand: room.seats[i].hand });
    }
  }
}

function nextLivePlayer(fromIdx) {
  // find next seat with chips > 0, not null
  for (let step = 1; step <= MAX_SEATS; step++) {
    const idx = (fromIdx + step) % MAX_SEATS;
    if (room.seats[idx] && room.seats[idx].chips > 0) return idx;
  }
  return fromIdx;
}
function nextActivePlayer(fromIdx) {
  // not folded, still has chips or bet > 0 (can act)
  for (let step = 1; step <= MAX_SEATS; step++) {
    const idx = (fromIdx + step) % MAX_SEATS;
    const s = room.seats[idx];
    if (s && !s.folded && (s.chips > 0 || s.bet > 0)) return idx;
  }
  return fromIdx;
}

function placeBet(seatIdx, amount, label) {
  const s = room.seats[seatIdx];
  if (!s) return 0;
  const actual = Math.min(amount, s.chips);
  s.chips -= actual;
  s.bet += actual;
  s.totalBet = (s.totalBet || 0) + actual;
  room.pot += actual;
  if (s.chips === 0 && actual > 0) s.allIn = true;
  if (label) addLog(`${s.name} ${label} ${actual}`);
  return actual;
}

function handleAction(seatIdx, action) {
  const s = room.seats[seatIdx];
  if (!s || s.folded) return;
  const toCall = room.currentBet - s.bet;

  if (action.type === 'fold') {
    s.folded = true;
    addLog(`${s.name} 弃牌`);
    if (onlyOneLeft()) { finishHand(); return; }
    advanceToNextActive();
  } else if (action.type === 'check') {
    if (toCall > 0) { // cannot check, treat as call of zero? ignore
      return;
    }
    addLog(`${s.name} 过牌`);
    advanceToNextActive();
  } else if (action.type === 'call') {
    const paid = Math.min(toCall, s.chips);
    placeBet(seatIdx, paid, '跟注');
    if (onlyOneLeft()) { finishHand(); return; }
    advanceToNextActive();
  } else if (action.type === 'raise') {
    const target = Math.max(room.currentBet + room.minRaise, +action.amount || 0);
    const total = Math.min(target, s.bet + s.chips);
    const addAmount = total - s.bet;
    if (addAmount <= 0 || total < room.currentBet + room.minRaise) {
      // treat as call if not enough for raise
      const paid = Math.min(toCall, s.chips);
      placeBet(seatIdx, paid, '跟注');
      advanceToNextActive();
      return;
    }
    const raiseBy = total - room.currentBet;
    room.minRaise = Math.max(room.minRaise, raiseBy);
    room.currentBet = total;
    placeBet(seatIdx, addAmount, `加注到 ${total}`);
    room.lastAggressorIdx = seatIdx;
    if (onlyOneLeft()) { finishHand(); return; }
    advanceToNextActive();
  } else if (action.type === 'allin') {
    const total = s.bet + s.chips;
    const addAmount = total - s.bet;
    if (total > room.currentBet) {
      const raiseBy = total - room.currentBet;
      room.minRaise = Math.max(room.minRaise, raiseBy);
      room.currentBet = total;
      placeBet(seatIdx, addAmount, `全下 ${total}`);
      room.lastAggressorIdx = seatIdx;
    } else {
      placeBet(seatIdx, addAmount, `全下 ${total}`);
    }
    if (onlyOneLeft()) { finishHand(); return; }
    advanceToNextActive();
  } else {
    return;
  }
  broadcastState();
}

function onlyOneLeft() {
  const remaining = room.seats.filter(s => s && !s.folded);
  return remaining.length <= 1;
}

function advanceToNextActive() {
  if (onlyOneLeft()) { finishHand(); return; }
  // If we've come back to last aggressor and everyone else has matched bet, end round.
  const next = nextActivePlayer(room.currentIdx);
  // Check if all active players have bet equal to currentBet or are all-in
  const active = room.seats.map((s, i) => ({ s, i })).filter(x => x.s && !x.s.folded);
  const allMatched = active.every(x => x.s.bet === room.currentBet || x.s.chips === 0);
  const roundComplete = allMatched && (next === room.lastAggressorIdx || active.length === 1 || active.every(x => x.s.bet === room.currentBet || x.s.chips === 0));

  if (roundComplete && room.currentIdx >= 0 && isRoundCompleteAfter(room.currentIdx)) {
    nextBettingRound();
  } else {
    room.currentIdx = next;
    startTurnTimer();
    broadcastState();
  }
}

function isRoundCompleteAfter(justActedIdx) {
  // A round is complete when all active non-folded players who are not all-in
  // have either matched currentBet or folded, AND we've cycled back to the last aggressor.
  const active = room.seats.map((s, i) => ({ s, i })).filter(x => x.s && !x.s.folded && x.s.chips > 0);
  if (active.length <= 1) return true;
  const allMatched = active.every(x => x.s.bet === room.currentBet);
  // Returning to last aggressor
  return allMatched && justActedIdx === room.lastAggressorIdx;
}

function nextBettingRound() {
  // collect bets into side pots (simplified: single pot for now, works fine when no all-ins; we'll do proper side pot below)
  // reset per-round bet tracking but keep totalBet. Use simple side pots.
  collectBetsIntoPot();
  room.currentBet = 0;
  room.minRaise = room.settings.bigBlind;
  room.seats.forEach(s => { if (s) s.bet = 0; });

  if (room.phase === 'preflop') {
    room.phase = 'flop';
    room.community.push(room.deck.pop(), room.deck.pop(), room.deck.pop());
    addLog(`翻牌：${cardsToString(room.community)}`);
  } else if (room.phase === 'flop') {
    room.phase = 'turn';
    room.community.push(room.deck.pop());
    addLog(`转牌：${cardsToString(room.community)}`);
  } else if (room.phase === 'turn') {
    room.phase = 'river';
    room.community.push(room.deck.pop());
    addLog(`河牌：${cardsToString(room.community)}`);
  } else if (room.phase === 'river') {
    finishHand();
    return;
  }

  // first to act = first active after dealer
  room.currentIdx = nextActivePlayer(room.dealerIdx);
  room.lastAggressorIdx = room.currentIdx;

  // If only one player can still act (others all-in or folded), auto-deal rest
  const canAct = room.seats.filter(s => s && !s.folded && s.chips > 0);
  if (canAct.length < 2) {
    // deal remaining community cards one at a time
    setTimeout(() => nextBettingRound(), 1500);
    broadcastState();
    return;
  }
  startTurnTimer();
  broadcastState();
}

function collectBetsIntoPot() {
  // Side-pot logic: group by ascending totalBet. For simplicity we'll build pots array.
  // Compute: sort active (including all-in) by totalBet ascending, build contribution levels.
  const contribs = [];
  for (let i = 0; i < MAX_SEATS; i++) {
    const s = room.seats[i];
    if (s && s.totalBet > 0 && !s.folded) contribs.push({ i, amt: s.totalBet });
    if (s && s.totalBet > 0 && s.folded) {
      // folded money goes to main pot too — handled by including all contributions
    }
  }
  // All folded bets go to main pot; simplest: compute pots properly.
  // Actually let's defer side pots and instead compute winner payouts properly below.
}

function cardsToString(cards) {
  return cards.map(c => `${c.rank}${c.suit}`).join(' ');
}

// ===== Showdown & payouts with side pots =====
function finishHand() {
  clearTurnTimer();
  room.phase = 'showdown';

  // Evaluate each non-folded player
  const contenders = [];
  for (let i = 0; i < MAX_SEATS; i++) {
    const s = room.seats[i];
    if (s && !s.folded && s.hand.length === 2) {
      const h = evalHand([...s.hand, ...room.community]);
      s.handName = HAND_NAMES[h.rank];
      contenders.push({ i, rank: h.rank, tiebreak: h.tiebreak, totalBet: s.totalBet, name: s.name });
    }
  }

  // Determine winners per side pot
  const pots = buildSidePots();
  const winnings = {};
  const winnersList = [];
  for (const pot of pots) {
    // eligible = contenders among pot.eligibles
    const eligible = contenders.filter(c => pot.eligibles.has(c.i));
    if (eligible.length === 0) continue;
    const bestRank = Math.max(...eligible.map(c => c.rank));
    let top = eligible.filter(c => c.rank === bestRank);
    // tiebreak
    if (top.length > 1) {
      const bestTb = top[0].tiebreak;
      const maxLen = Math.max(...top.map(t => t.tiebreak.length));
      for (let k = 0; k < maxLen; k++) {
        const maxv = Math.max(...top.map(t => t.tiebreak[k] || 0));
        top = top.filter(t => (t.tiebreak[k] || 0) === maxv);
        if (top.length === 1) break;
      }
    }
    const share = Math.floor(pot.amount / top.length);
    const remainder = pot.amount - share * top.length;
    top.forEach((t, idx) => {
      const gain = share + (idx < remainder ? 1 : 0);
      winnings[t.i] = (winnings[t.i] || 0) + gain;
      if (!winnersList.find(w => w.i === t.i)) winnersList.push({ i: t.i, name: t.name, handName: (room.seats[t.i]?.handName) || '' });
    });
  }

  // Distribute
  for (const [i, amt] of Object.entries(winnings)) {
    const seat = room.seats[+i];
    if (seat) {
      seat.chips += amt;
      addLog(`${seat.name} 赢得 ${amt}`);
    }
  }

  // Rebuild winnersList with final amounts
  room.winners = winnersList.map(w => ({ seat: w.i, name: w.name, handName: w.handName, amount: winnings[w.i] || 0 }));

  room.phase = 'showdown';
  broadcastState();

  // After showdown pause, go to handEnd
  setTimeout(() => {
    room.phase = 'handEnd';
    // players who lost all chips are moved to folded state with 0 chips — allowed to stay as observer but unable to continue unless rebuy
    room.seats.forEach(s => {
      if (s) {
        s.folded = false; s.allIn = false; s.bet = 0; s.totalBet = 0; s.hand = []; s.handName = '';
      }
    });
    room.community = [];
    room.pot = 0;
    broadcastState();
  }, 5000);
}

function buildSidePots() {
  // Collect contributions from all players (including folded, their money goes to pots)
  const contribs = [];
  for (let i = 0; i < MAX_SEATS; i++) {
    const s = room.seats[i];
    if (s && s.totalBet > 0) contribs.push({ i, amt: s.totalBet, folded: s.folded });
  }
  const levels = [...new Set(contribs.map(c => c.amt))].sort((a, b) => a - b);
  const pots = [];
  let prev = 0;
  for (const level of levels) {
    const diff = level - prev;
    if (diff <= 0) continue;
    const eligibles = new Set();
    let amount = 0;
    for (const c of contribs) {
      if (c.amt >= level) {
        // they paid at least `level` total; their contribution to this level is diff if c.amt >= level
        // Actually each player contributes `diff` for each level they reached
      }
    }
    // simpler: each player contributes `diff` for every level <= their amt
    for (const c of contribs) {
      if (c.amt >= level) {
        amount += diff;
        if (!c.folded) eligibles.add(c.i);
      }
    }
    pots.push({ amount, eligibles });
    prev = level;
  }
  // If no pots (shouldn't happen), return one pot = 0
  return pots.length ? pots : [{ amount: 0, eligibles: new Set() }];
}

// ===== Turn Timer =====
let turnInterval = null;
function startTurnTimer() {
  clearTurnTimer();
  room.turnTimeLeft = room.settings.turnTime;
  turnInterval = setInterval(() => {
    room.turnTimeLeft--;
    if (room.turnTimeLeft <= 0) {
      clearTurnTimer();
      const seatIdx = room.currentIdx;
      if (seatIdx < 0) return;
      const s = room.seats[seatIdx];
      if (!s) return;
      // timeout: if toCall>0 fold (or all-in if zero chips), else check
      const toCall = room.currentBet - s.bet;
      if (toCall > 0) {
        handleAction(seatIdx, { type: 'fold' });
      } else {
        handleAction(seatIdx, { type: 'check' });
      }
    } else {
      io.emit('tick', { left: room.turnTimeLeft });
    }
  }, 1000);
}
function clearTurnTimer() {
  if (turnInterval) { clearInterval(turnInterval); turnInterval = null; }
  room.turnTimeLeft = 0;
}

// ===== API =====
app.get('/api/health', (req, res) => res.json({ ok: true, players: seatedPlayers().length }));

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🎰 Texas Hold'em server running on http://localhost:${PORT}`);
});

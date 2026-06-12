// ===========================================================
// Texas Hold'em Poker Server v3 (WePoker 风格)
// ===========================================================
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { createDeck, evalHand, HAND_NAMES } = require('./game');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ============ 用户数据 ============
const DATA_FILE = path.join(__dirname, 'users.json');
function loadUsers() {
  try {
    if (fs.existsSync(DATA_FILE)) return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (e) {}
  return {};
}
function saveUsers(u) {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(u, null, 2)); } catch (e) {}
}
let users = loadUsers();
function hashPass(p) {
  return crypto.createHash('sha256').update(p + '_salt_texas2024_v3').digest('hex');
}

// ============ HTTP 接口 ============
app.post('/api/register', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.json({ ok: false, error: '用户名密码必填' });
  const uname = String(username).trim();
  if (uname.length < 2 || uname.length > 12) return res.json({ ok: false, error: '用户名 2-12 字' });
  if (String(password).length < 4) return res.json({ ok: false, error: '密码至少 4 位' });
  if (users[uname]) return res.json({ ok: false, error: '用户名已存在' });
  users[uname] = { password: hashPass(password), registeredAt: Date.now(), stats: { hands: 0, wins: 0 } };
  saveUsers(users);
  res.json({ ok: true });
});
app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!users[username] || users[username].password !== hashPass(password))
    return res.json({ ok: false, error: '用户名或密码错误' });
  res.json({ ok: true });
});
app.get('/api/health', (req, res) => res.json({ ok: true, online: usernameToSocket.size }));

// ============ 在线玩家 ============
const usernameToSocket = new Map();

// ============ 房间状态 ============
const room = {
  settings: {
    smallBlind: 10,
    bigBlind: 20,
    startingChips: 1500,
    turnTime: 30,
    maxPlayers: 9,
    ante: 0,
    hostUsername: null,
  },
  phase: 'lobby',             // lobby | preflop | flop | turn | river | showdown | handEnd
  seats: [],                  // {username, chips, hand:[], folded, allIn, bet, totalBet, sitOut, handName, handEval}
  deck: null,
  community: [],
  pot: 0,
  currentBet: 0,              // 当前赌注（本轮到该玩家需跟注到的值）
  minRaise: 0,                // 最小加注额（相对 currentBet）
  dealerIdx: -1,
  currentIdx: -1,
  handsPlayed: 0,
  log: [],
  winnersInfo: [],
  turnTimer: null,
  turnTimeout: null,
  lastActionUsername: null,
};

function addLog(msg) {
  const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const entry = `[${time}] ${msg}`;
  room.log.push(entry);
  if (room.log.length > 150) room.log.shift();
  io.emit('log', { msg: entry });
}

function getPublicState() {
  const seats = [];
  const max = room.settings.maxPlayers;
  for (let i = 0; i < max; i++) {
    const s = room.seats[i];
    if (!s) { seats.push(null); continue; }
    seats.push({
      seat: i,
      username: s.username,
      chips: s.chips,
      bet: s.bet,
      totalBet: s.totalBet,
      folded: s.folded,
      allIn: s.allIn,
      sitOut: s.sitOut,
      handName: s.handName || '',
    });
  }
  return {
    phase: room.phase,
    seats,
    settings: room.settings,
    community: room.community,
    pot: room.pot,
    currentBet: room.currentBet,
    minRaise: room.minRaise,
    currentIdx: room.currentIdx,
    dealerIdx: room.dealerIdx,
    handsPlayed: room.handsPlayed,
    winnersInfo: room.winnersInfo,
    log: room.log.slice(-50),
    lastActionUsername: room.lastActionUsername,
  };
}
function broadcast() { io.emit('state', getPublicState()); }

// ============ Socket 连接 ============
io.on('connection', (socket) => {
  let username = null;

  socket.on('auth', (data, ack) => {
    const uname = data && data.username;
    const pass = data && data.password;
    if (!users[uname] || users[uname].password !== hashPass(pass)) {
      ack && ack({ ok: false, error: '用户名或密码错误' });
      return;
    }
    // 踢掉同名旧连接
    if (usernameToSocket.has(uname)) {
      try { usernameToSocket.get(uname).disconnect(true); } catch (e) {}
    }
    username = uname;
    usernameToSocket.set(username, socket);
    ack && ack({ ok: true, username });
    addLog(`${username} 进入牌桌`);
    broadcast();
  });

  socket.on('sit', (seatIdx, ack) => {
    if (!username) return;
    if (room.phase !== 'lobby' && room.phase !== 'handEnd') {
      ack && ack({ ok: false, error: '游戏进行中，请稍等' });
      return;
    }
    const max = room.settings.maxPlayers;
    // 已坐下则返回现有位置
    let curIdx = room.seats.findIndex((s) => s && s.username === username);
    if (curIdx >= 0) { ack && ack({ ok: true, seat: curIdx }); return; }

    let target = seatIdx;
    if (target == null || target < 0 || target >= max || room.seats[target]) {
      target = -1;
      for (let i = 0; i < max; i++) {
        if (!room.seats[i]) { target = i; break; }
      }
      if (target < 0) { ack && ack({ ok: false, error: '座位已满' }); return; }
    }
    if (!room.settings.hostUsername) room.settings.hostUsername = username;
    room.seats[target] = {
      username,
      chips: room.settings.startingChips,
      hand: [],
      folded: false, allIn: false, sitOut: false,
      bet: 0, totalBet: 0,
      handName: '', handEval: null,
    };
    addLog(`${username} 坐到座位 ${target + 1}`);
    ack && ack({ ok: true, seat: target });
    broadcast();
  });

  socket.on('stand', () => {
    if (!username) return;
    if (room.phase !== 'lobby' && room.phase !== 'handEnd') return;
    const idx = room.seats.findIndex((s) => s && s.username === username);
    if (idx < 0) return;
    const wasHost = room.settings.hostUsername === username;
    room.seats[idx] = null;
    if (wasHost) {
      const next = room.seats.findIndex((s) => s);
      room.settings.hostUsername = next >= 0 ? room.seats[next].username : null;
      if (room.settings.hostUsername) addLog(`${room.settings.hostUsername} 接任房主`);
    }
    addLog(`${username} 离开座位`);
    broadcast();
  });

  socket.on('kick', (seatIdx) => {
    if (!username || username !== room.settings.hostUsername) return;
    if (room.phase !== 'lobby' && room.phase !== 'handEnd') return;
    const idx = +seatIdx;
    const t = room.seats[idx];
    if (!t) return;
    addLog(`房主踢出了 ${t.username}`);
    room.seats[idx] = null;
    // 如果踢的是房主，自动转让
    if (room.settings.hostUsername === t.username) {
      const next = room.seats.findIndex((s) => s);
      room.settings.hostUsername = next >= 0 ? room.seats[next].username : null;
    }
    broadcast();
  });

  socket.on('toggleSitOut', () => {
    if (!username) return;
    const idx = room.seats.findIndex((s) => s && s.username === username);
    if (idx < 0) return;
    room.seats[idx].sitOut = !room.seats[idx].sitOut;
    addLog(`${username} ${room.seats[idx].sitOut ? '进入观战' : '恢复出战'}`);
    broadcast();
  });

  socket.on('updateSettings', (s) => {
    if (!username || username !== room.settings.hostUsername) return;
    if (room.phase !== 'lobby' && room.phase !== 'handEnd') return;
    const sb = Math.max(1, +s.smallBlind || 10);
    const bb = Math.max(sb * 2, +s.bigBlind || sb * 2);
    const chips = Math.max(bb * 10, +s.startingChips || 1000);
    const tt = Math.max(10, Math.min(120, +s.turnTime || 30));
    const maxP = Math.max(2, Math.min(10, +s.maxPlayers || 9));
    const ante = Math.max(0, +s.ante || 0);
    room.settings.smallBlind = sb;
    room.settings.bigBlind = bb;
    room.settings.startingChips = chips;
    room.settings.turnTime = tt;
    room.settings.maxPlayers = maxP;
    room.settings.ante = ante;
    // 同步调整 seats 数组长度（不覆盖已有）
    while (room.seats.length < maxP) room.seats.push(null);
    if (room.seats.length > maxP) room.seats.length = maxP;
    // 更新未开始玩家筹码为新起始值
    room.seats.forEach((seat) => {
      if (seat) seat.chips = chips;
    });
    addLog(`房主更新设置：小盲${sb}/大盲${bb}/起始筹码${chips}/思考${tt}秒/上限${maxP}人/前注${ante}`);
    broadcast();
  });

  socket.on('startHand', () => {
    if (!username || username !== room.settings.hostUsername) return;
    if (room.phase !== 'lobby' && room.phase !== 'handEnd') return;
    startHand();
  });

  socket.on('action', (action) => {
    if (!username) return;
    const idx = room.seats.findIndex((s) => s && s.username === username);
    if (idx < 0 || idx !== room.currentIdx) return;
    const inGame = ['preflop', 'flop', 'turn', 'river'].includes(room.phase);
    if (!inGame) return;
    handleAction(idx, action);
  });

  socket.on('chat', (msg) => {
    if (!username || !msg) return;
    io.emit('chat', { username, msg: String(msg).slice(0, 200), time: Date.now() });
  });

  socket.on('disconnect', () => {
    if (!username) return;
    usernameToSocket.delete(username);
    const idx = room.seats.findIndex((s) => s && s.username === username);
    if (idx >= 0 && room.phase !== 'lobby' && room.phase !== 'handEnd') {
      room.seats[idx].folded = true;
      addLog(`${username} 掉线，自动弃牌`);
      if (idx === room.currentIdx) advanceTurn();
      else broadcast();
    }
  });
});

// ============ 发手牌 ============
function startHand() {
  // 至少 2 位活跃（非观战 + 有筹码 + 未全下=0）
  const actives = room.seats
    .map((s, i) => ({ s, i }))
    .filter((x) => x.s && !x.s.sitOut && x.s.chips > 0);
  if (actives.length < 2) {
    addLog('至少需要 2 位有筹码且出战的玩家才能开始');
    broadcast();
    return;
  }

  room.phase = 'preflop';
  room.handsPlayed++;
  room.deck = createDeck();
  room.community = [];
  room.pot = 0;
  room.currentBet = 0;
  room.minRaise = room.settings.bigBlind;
  room.winnersInfo = [];
  room.lastActionUsername = null;

  room.seats.forEach((s) => {
    if (s) {
      s.hand = [];
      s.folded = s.sitOut || s.chips <= 0;
      s.allIn = false;
      s.bet = 0; s.totalBet = 0;
      s.handName = ''; s.handEval = null;
    }
  });

  // 庄家位置
  if (room.dealerIdx < 0 || !room.seats[room.dealerIdx] || room.seats[room.dealerIdx].sitOut) {
    room.dealerIdx = findNextSeat(-1, (s) => !s.sitOut && s.chips > 0);
  } else {
    let next = findNextSeat(room.dealerIdx, (s) => !s.sitOut && s.chips > 0);
    if (next < 0) next = findNextSeat(-1, (s) => !s.sitOut && s.chips > 0);
    room.dealerIdx = next;
  }

  const sbIdx = findNextSeat(room.dealerIdx, (s) => !s.sitOut && s.chips > 0);
  const bbIdx = findNextSeat(sbIdx, (s) => !s.sitOut && s.chips > 0);

  // 前注
  if (room.settings.ante > 0) {
    for (let i = 0; i < room.seats.length; i++) {
      const s = room.seats[i];
      if (s && !s.sitOut && s.chips > 0) {
        const paid = Math.min(room.settings.ante, s.chips);
        s.chips -= paid; s.bet += paid; s.totalBet += paid; room.pot += paid;
      }
    }
  }

  // 小盲
  if (sbIdx >= 0) {
    const s = room.seats[sbIdx];
    const paid = Math.min(room.settings.smallBlind, s.chips);
    s.chips -= paid; s.bet += paid; s.totalBet += paid; room.pot += paid;
    if (s.chips === 0) s.allIn = true;
  }
  // 大盲
  if (bbIdx >= 0) {
    const s = room.seats[bbIdx];
    const paid = Math.min(room.settings.bigBlind, s.chips);
    s.chips -= paid; s.bet += paid; s.totalBet += paid; room.pot += paid;
    if (s.chips === 0) s.allIn = true;
    room.currentBet = room.settings.bigBlind;
    room.minRaise = room.settings.bigBlind;
  }

  // 发 2 张手牌
  const activesForDeal = [];
  for (let i = 0; i < room.seats.length; i++) {
    const s = room.seats[i];
    if (s && !s.sitOut && s.chips > 0) activesForDeal.push(i);
  }
  for (let r = 0; r < 2; r++) {
    for (const idx of activesForDeal) {
      if (room.deck.length > 0) room.seats[idx].hand.push(room.deck.pop());
    }
  }

  // 单独发送玩家自己的手牌
  for (const idx of activesForDeal) {
    const s = room.seats[idx];
    const skt = usernameToSocket.get(s.username);
    if (skt) skt.emit('yourHand', { seat: idx, hand: s.hand });
  }

  // 第一个行动：大盲之后第一个非弃牌非全下玩家
  room.currentIdx = findNextSeat(bbIdx, (s) => !s.folded && !s.allIn);
  // 只有 2 人时，小盲位置的玩家先行动（preflop 特殊）
  if (activesForDeal.length === 2) {
    room.currentIdx = sbIdx;
    if (room.seats[sbIdx].folded || room.seats[sbIdx].allIn) {
      room.currentIdx = findNextSeat(bbIdx, (s) => !s.folded && !s.allIn);
    }
  }
  room.lastActionUsername = null;

  addLog(`—— 第 ${room.handsPlayed} 手开始（庄家:${room.seats[room.dealerIdx]?.username || '-'}, 小盲:${room.seats[sbIdx]?.username || '-'}, 大盲:${room.seats[bbIdx]?.username || '-'}）`);

  if (remainingActive() <= 1) { finishHand(); return; }

  startTurnTimer();
  broadcast();
}

function findNextSeat(fromIdx, filterFn) {
  const max = room.seats.length;
  for (let step = 1; step <= max; step++) {
    const idx = (fromIdx + step) % max;
    if (room.seats[idx] && filterFn(room.seats[idx], idx)) return idx;
  }
  return -1;
}
function remainingActive() {
  let c = 0;
  for (let i = 0; i < room.seats.length; i++)
    if (room.seats[i] && !room.seats[i].folded) c++;
  return c;
}
function remainingCanAct() {
  let c = 0;
  for (let i = 0; i < room.seats.length; i++) {
    const s = room.seats[i];
    if (s && !s.folded && !s.allIn) c++;
  }
  return c;
}

// ============ 玩家操作 ============
function handleAction(idx, action) {
  const s = room.seats[idx];
  if (!s || s.folded || s.allIn) return;
  const toCall = room.currentBet - s.bet;
  const type = action && action.type;
  clearTurnTimer();

  if (type === 'fold') {
    s.folded = true;
    addLog(`${s.username} 弃牌`);
  } else if (type === 'check') {
    if (toCall > 0) { startTurnTimer(); return; }
    addLog(`${s.username} 过牌`);
  } else if (type === 'call') {
    const paid = Math.min(toCall, s.chips);
    s.chips -= paid; s.bet += paid; s.totalBet += paid; room.pot += paid;
    if (s.chips === 0) s.allIn = true;
    addLog(`${s.username} 跟注 ${paid}${s.allIn ? '（全下）' : ''}`);
  } else if (type === 'raise') {
    let target = +action.amount;
    if (isNaN(target) || target <= 0) { startTurnTimer(); return; }
    // 合法的最小加注目标 = currentBet + minRaise；不超过自己总支付能力（bet + chips）
    const minTarget = room.currentBet + room.minRaise;
    const maxTarget = s.bet + s.chips;
    if (maxTarget <= room.currentBet) { startTurnTimer(); return; } // 不够加注
    target = Math.max(target, room.currentBet + 1);
    target = Math.min(target, maxTarget);
    // 如果小于 minTarget，且玩家支付能力 < minTarget，则允许全下
    if (target < minTarget && target < maxTarget) {
      startTurnTimer();
      return;
    }
    target = Math.min(target, maxTarget);
    // 更新 minRaise：本次加注的实际增量
    const raiseAmount = target - room.currentBet;
    room.minRaise = Math.max(room.minRaise, raiseAmount);

    const addAmount = target - s.bet;
    room.currentBet = target;
    s.chips -= addAmount; s.bet += addAmount; s.totalBet += addAmount; room.pot += addAmount;
    if (s.chips === 0) s.allIn = true;
    addLog(`${s.username} 加注到 ${target}${s.allIn ? '（全下）' : ''}`);
  } else if (type === 'allin') {
    const total = s.bet + s.chips;
    if (total <= room.currentBet) {
      // 视为跟注（或弃牌）
      const paid = Math.min(toCall, s.chips);
      s.chips -= paid; s.bet += paid; s.totalBet += paid; room.pot += paid;
      s.allIn = true;
      addLog(`${s.username} 跟注 ${paid}（全下）`);
    } else {
      const raiseAmount = total - room.currentBet;
      room.minRaise = Math.max(room.minRaise, raiseAmount);
      const addAmount = total - s.bet;
      room.currentBet = total;
      s.chips -= addAmount; s.bet += addAmount; s.totalBet += addAmount; room.pot += addAmount;
      s.allIn = true;
      addLog(`${s.username} 全下 ${total}`);
    }
  } else {
    startTurnTimer(); return;
  }

  room.lastActionUsername = s.username;
  if (remainingActive() <= 1) { finishHand(); return; }
  advanceTurn();
}

function advanceTurn() {
  // 判断本轮是否结束：所有未弃牌玩家要么已匹配 currentBet，要么全下
  const actives = [];
  for (let i = 0; i < room.seats.length; i++) {
    const s = room.seats[i];
    if (s && !s.folded) actives.push({ s, i });
  }
  const everyoneMatched = actives.every((x) => x.s.allIn || x.s.bet >= room.currentBet);
  // 是否还有人可以行动（非全下 + 未弃牌）
  const canAct = actives.filter((x) => !x.s.allIn);

  if (everyoneMatched && (canAct.length === 0 || room.lastActionUsername != null)) {
    // 检查：如果能行动的玩家都已匹配 currentBet，并且有玩家做过 "加注/跟注" 动作
    if (canAct.length === 0 || room.lastActionUsername) {
      nextBettingRound();
      return;
    }
  }
  // 找下一个能行动的玩家（非弃牌 + 非全下 + 还没跟注完）
  const next = findNextSeat(room.currentIdx, (s) => !s.folded && !s.allIn && (s.bet < room.currentBet || room.currentBet === 0));
  if (next < 0) {
    // 没人需要行动了（都已匹配或全下）
    nextBettingRound();
    return;
  }
  room.currentIdx = next;
  startTurnTimer();
  broadcast();
}

function nextBettingRound() {
  clearTurnTimer();
  const active = room.seats.filter((s) => s && !s.folded);
  if (active.length <= 1) { finishHand(); return; }

  // 重置本轮 bet，currentBet，minRaise
  room.currentBet = 0;
  room.minRaise = room.settings.bigBlind;
  room.lastActionUsername = null;
  room.seats.forEach((s) => { if (s) s.bet = 0; });

  if (room.phase === 'preflop') {
    room.phase = 'flop';
    if (room.deck && room.deck.length >= 3)
      room.community.push(room.deck.pop(), room.deck.pop(), room.deck.pop());
    addLog(`翻牌：${room.community.map((c) => c.rank + c.suit).join(' ')}`);
  } else if (room.phase === 'flop') {
    room.phase = 'turn';
    if (room.deck && room.deck.length >= 1) room.community.push(room.deck.pop());
    addLog(`转牌：${room.community.map((c) => c.rank + c.suit).join(' ')}`);
  } else if (room.phase === 'turn') {
    room.phase = 'river';
    if (room.deck && room.deck.length >= 1) room.community.push(room.deck.pop());
    addLog(`河牌：${room.community.map((c) => c.rank + c.suit).join(' ')}`);
  } else if (room.phase === 'river') {
    finishHand(); return;
  }

  // 如果没人能行动（都全下），自动开牌
  const nonAllIn = room.seats.filter((s) => s && !s.folded && !s.allIn);
  if (nonAllIn.length < 2) {
    room.currentIdx = -1;
    broadcast();
    setTimeout(() => nextBettingRound(), 1500);
    return;
  }

  room.currentIdx = findNextSeat(room.dealerIdx, (s) => !s.folded && !s.allIn);
  if (room.currentIdx < 0) { finishHand(); return; }
  startTurnTimer();
  broadcast();
}

// ============ 结算手牌 ============
function finishHand() {
  clearTurnTimer();
  room.phase = 'showdown';

  const activeNonFolded = [];
  for (let i = 0; i < room.seats.length; i++) {
    if (room.seats[i] && !room.seats[i].folded) activeNonFolded.push(i);
  }

  // 计算每位玩家牌力
  const handEvals = {};
  const showHands = {}; // seatIdx -> hand 摊牌展示
  for (const i of activeNonFolded) {
    const s = room.seats[i];
    if (s.hand && s.hand.length === 2 && room.community.length >= 3) {
      s.handEval = evalHand([...s.hand, ...room.community]);
      s.handName = HAND_NAMES[s.handEval.rank] || '';
      showHands[i] = s.hand;
    } else {
      s.handEval = { rank: 0, tiebreak: [] };
      s.handName = '';
    }
    handEvals[i] = s.handEval;
  }

  // 构建投注 map（总投入）
  const contributions = new Map();
  for (let i = 0; i < room.seats.length; i++) {
    if (room.seats[i] && room.seats[i].totalBet > 0) contributions.set(i, room.seats[i].totalBet);
  }
  const foldedSet = new Set();
  for (let i = 0; i < room.seats.length; i++) {
    if (room.seats[i] && room.seats[i].folded) foldedSet.add(i);
  }

  // 分配边池并更新 winnersInfo
  const winnersInfo = distributeSidePots(contributions, foldedSet, handEvals);
  room.winnersInfo = winnersInfo;

  // 单独发送赢家手牌给前端（用于摊牌展示）
  io.emit('showdown', { winnersInfo, hands: showHands });

  // 日志
  for (const w of winnersInfo) {
    const handTxt = w.handName ? `（${w.handName}）` : '';
    addLog(`🏆 ${w.username}${handTxt} 赢得 ${w.amount}`);
  }
  // 更新统计
  for (const w of winnersInfo) {
    const idx = room.seats.findIndex((s) => s && s.username === w.username);
    if (idx >= 0 && users[w.username] && users[w.username].stats) users[w.username].stats.wins++;
  }
  for (const i of activeNonFolded) {
    if (users[room.seats[i].username] && users[room.seats[i].username].stats)
      users[room.seats[i].username].stats.hands++;
  }
  saveUsers(users);

  broadcast();

  // 3 秒后进入手牌结束阶段（房主可再次开始）
  setTimeout(() => {
    room.phase = 'handEnd';
    room.community = [];
    room.pot = 0;
    room.currentIdx = -1;
    room.seats.forEach((s) => {
      if (s) { s.hand = []; s.folded = false; s.allIn = false; s.bet = 0; s.totalBet = 0; s.handName = ''; s.handEval = null; }
    });
    broadcast();
  }, 3500);
}

// ============ 边池分配 ============
function distributeSidePots(contributions, foldedSet, handEvals) {
  const sortedAmounts = [...new Set([...contributions.values()])].sort((a, b) => a - b);
  let prev = 0;
  const winners = []; // [{seatIdx, amount}]
  const winningsMap = {}; // seatIdx -> total

  for (const level of sortedAmounts) {
    const diff = level - prev;
    if (diff <= 0) continue;
    let pot = 0;
    const eligible = [];
    for (const [seatIdx, amt] of contributions.entries()) {
      if (amt >= level) {
        pot += diff;
        if (!foldedSet.has(seatIdx)) eligible.push(seatIdx);
      }
    }
    if (pot <= 0) continue;
    if (eligible.length === 0) continue;
    if (eligible.length === 1) {
      const winner = eligible[0];
      winningsMap[winner] = (winningsMap[winner] || 0) + pot;
      if (room.seats[winner]) room.seats[winner].chips += pot;
    } else {
      // 比牌
      let bestRank = -1, bestTb = [], winnersAtLevel = [];
      for (const s of eligible) {
        const h = handEvals[s];
        if (!h) continue;
        if (h.rank > bestRank || (h.rank === bestRank && compareTiebreak(h.tiebreak, bestTb) > 0)) {
          bestRank = h.rank; bestTb = h.tiebreak; winnersAtLevel = [s];
        } else if (h.rank === bestRank && compareTiebreak(h.tiebreak, bestTb) === 0) {
          winnersAtLevel.push(s);
        }
      }
      if (winnersAtLevel.length === 0) continue;
      const share = Math.floor(pot / winnersAtLevel.length);
      let remainder = pot - share * winnersAtLevel.length;
      for (const w of winnersAtLevel) {
        const gain = share + (remainder-- > 0 ? 1 : 0);
        winningsMap[w] = (winningsMap[w] || 0) + gain;
        if (room.seats[w]) room.seats[w].chips += gain;
      }
    }
    prev = level;
  }

  // 返回给前端的信息
  const info = [];
  for (const [idx, amt] of Object.entries(winningsMap)) {
    if (amt > 0) {
      const s = room.seats[+idx];
      info.push({
        username: s ? s.username : '?',
        amount: amt,
        handName: s && s.handName ? s.handName : '',
        seat: +idx,
      });
    }
  }
  return info;
}

function compareTiebreak(a, b) {
  if (!a || !b) return 0;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const av = a[i] || 0, bv = b[i] || 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}

// ============ 回合计时器 ============
function startTurnTimer() {
  clearTurnTimer();
  room.turnTimeout = setTimeout(() => {
    const idx = room.currentIdx;
    if (idx < 0 || !room.seats[idx]) return;
    const s = room.seats[idx];
    const toCall = room.currentBet - s.bet;
    addLog(`${s.username} 超时`);
    if (toCall > 0) handleAction(idx, { type: 'fold' });
    else handleAction(idx, { type: 'check' });
  }, room.settings.turnTime * 1000);
  let left = room.settings.turnTime;
  io.emit('tick', { left });
  room.turnTimer = setInterval(() => {
    left--;
    io.emit('tick', { left });
    if (left <= 0) clearTurnTimer();
  }, 1000);
}
function clearTurnTimer() {
  if (room.turnTimer) { clearInterval(room.turnTimer); room.turnTimer = null; }
  if (room.turnTimeout) { clearTimeout(room.turnTimeout); room.turnTimeout = null; }
}

// ============ 启动 ============
const PORT = process.env.PORT || 3000;
// 初始化 seats
for (let i = 0; i < room.settings.maxPlayers; i++) room.seats.push(null);
server.listen(PORT, () => {
  console.log(`🎰 德州扑克已启动 - http://localhost:${PORT}`);
  console.log(`   (移动端请用同一局域网访问该 IP)`);
});

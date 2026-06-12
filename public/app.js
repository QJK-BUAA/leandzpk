// Frontend — Texas Hold'em UI
const socket = io();

// ===== DOM =====
const $ = id => document.getElementById(id);
const lobby = $('lobby'), game = $('game');
const btnJoin = $('btnJoin'), btnLeave = $('btnLeave');
const playerName = $('playerName');
const hostControls = $('hostControls');
const btnSaveSettings = $('btnSaveSettings');
const btnStartHand = $('btnStartHand');
const btnHostStart = $('btnHostStart');

const communityEl = $('community');
const seatsEl = $('seats');
const potAmount = $('potAmount');
const lblSB = $('lblSB'), lblBB = $('lblBB'), lblHand = $('lblHand');
const roomName = $('roomName'), phaseTag = $('phaseTag'), hostBadge = $('hostBadge');
const meName = $('meName'), meChips = $('meChips'), meSeat = $('meSeat'), meHand = $('meHand');

const chatBox = $('chatBox'), chatForm = $('chatForm'), chatInput = $('chatInput');
const logBox = $('logBox');

const actionBar = $('actionBar');
const btnFold = $('btnFold'), btnCheck = $('btnCheck'), btnCall = $('btnCall'), callAmount = $('callAmount');
const raiseInput = $('raiseInput'), raiseAmount = $('raiseAmount'), btnRaise = $('btnRaise'), btnAllIn = $('btnAllIn');
const winnersBanner = $('winnersBanner');
const timer = $('timer');

// ===== State =====
let me = { seatIdx: -1, isHost: false, name: '', chips: 0, hand: [] };
let state = null;
let phase = 'lobby';

// ===== LOBBY =====
btnJoin.onclick = () => {
  const name = playerName.value.trim() || `玩家${Math.floor(Math.random() * 9000 + 1000)}`;
  socket.emit('join', { name }, (res) => {
    if (!res || !res.ok) {
      const e = $('joinError'); e.style.display = 'block'; e.textContent = (res && res.error) || '加入失败';
      return;
    }
    me.seatIdx = res.seatIdx;
    me.isHost = !!res.isHost;
    me.name = name;
    lobby.style.display = 'none';
    game.style.display = 'flex';
    if (me.isHost) {
      hostBadge.style.display = 'inline-block';
      btnHostStart.style.display = 'inline-block';
    }
    meName.textContent = name;
    meSeat.textContent = me.seatIdx + 1;
    // request state
    socket.emit('getState');
  });
};

btnLeave.onclick = () => {
  socket.emit('leave');
  location.reload();
};

btnSaveSettings.onclick = () => {
  socket.emit('updateSettings', {
    smallBlind: +$('sb').value,
    bigBlind: +$('bb').value,
    startingChips: +$('sc').value,
    turnTime: +$('tt').value,
    name: $('rn').value,
  });
};
btnStartHand.onclick = () => socket.emit('startHand');
btnHostStart.onclick = () => socket.emit('startHand');

// ===== Game actions =====
btnFold.onclick = () => socket.emit('action', { type: 'fold' });
btnCheck.onclick = () => socket.emit('action', { type: 'check' });
btnCall.onclick = () => socket.emit('action', { type: 'call' });
btnRaise.onclick = () => {
  const v = +raiseAmount.value;
  if (!isNaN(v) && v > 0) socket.emit('action', { type: 'raise', amount: v });
};
btnAllIn.onclick = () => socket.emit('action', { type: 'allin' });
raiseInput.oninput = () => { raiseAmount.value = raiseInput.value; };
raiseAmount.oninput = () => { const v = Math.min(+raiseAmount.value, +raiseInput.max || 99999); raiseInput.value = v; };

// Chat
chatForm.onsubmit = (e) => {
  e.preventDefault();
  const msg = chatInput.value.trim();
  if (!msg) return;
  socket.emit('chat', msg);
  chatInput.value = '';
};

// ===== Socket events =====
socket.on('state', (s) => {
  state = s;
  phase = s.phase;
  renderState();
});

socket.on('yourHand', (data) => {
  if (data.seat === me.seatIdx) {
    me.hand = data.hand;
    meHand.textContent = me.hand.map(c => c.rank + c.suit).join(' ');
  }
});

socket.on('chat', (msg) => {
  const div = document.createElement('div');
  div.className = 'msg';
  div.innerHTML = `<b>${escapeHTML(msg.name)}:</b> ${escapeHTML(msg.msg)}`;
  chatBox.appendChild(div);
  chatBox.scrollTop = chatBox.scrollHeight;
});

socket.on('tick', (t) => {
  if (t && t.left != null) {
    timer.style.display = 'flex';
    timer.textContent = t.left;
  }
});

function escapeHTML(s) {
  return (s || '').toString().replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

// ===== Render =====
function renderState() {
  if (!state) return;
  // top bar
  lblSB.textContent = state.settings.smallBlind;
  lblBB.textContent = state.settings.bigBlind;
  lblHand.textContent = state.handsPlayed;
  roomName.textContent = state.settings.name;
  phaseTag.textContent = phaseLabel(state.phase);

  // community
  communityEl.innerHTML = '';
  state.community.forEach(c => communityEl.appendChild(makeCardEl(c)));
  potAmount.textContent = state.pot;

  // winners banner
  if (state.winners && state.winners.length && state.phase === 'showdown') {
    winnersBanner.innerHTML = state.winners.map(w =>
      `🏆 ${escapeHTML(w.name)} 赢 ${w.amount} （${w.handName || '高牌'}）`).join('<br/>');
    winnersBanner.classList.add('visible');
  } else if (state.phase !== 'showdown') {
    winnersBanner.classList.remove('visible');
  }

  // seats
  renderSeats();

  // my info
  if (me.seatIdx >= 0 && state.seats[me.seatIdx]) {
    const s = state.seats[me.seatIdx];
    meChips.textContent = s.chips;
  }

  // action bar
  const myTurn = state.currentIdx === me.seatIdx && state.phase !== 'lobby' && state.phase !== 'handEnd' && state.phase !== 'showdown';
  if (myTurn) {
    actionBar.classList.add('visible');
    const s = state.seats[me.seatIdx];
    const toCall = state.currentBet - s.bet;
    btnCheck.style.display = toCall > 0 ? 'none' : '';
    btnCall.style.display = toCall > 0 ? '' : 'none';
    callAmount.textContent = Math.min(toCall, s.chips);
    // raise slider range
    const minRaise = state.currentBet + state.minRaise;
    const maxRaise = s.bet + s.chips;
    raiseInput.min = state.currentBet;
    raiseInput.max = maxRaise;
    raiseAmount.min = state.currentBet;
    raiseAmount.max = maxRaise;
    if (+raiseAmount.value < state.currentBet) raiseAmount.value = Math.min(maxRaise, minRaise);
    if (+raiseInput.value < state.currentBet) raiseInput.value = Math.min(maxRaise, minRaise);
    btnFold.disabled = s.folded;
  } else {
    actionBar.classList.remove('visible');
  }

  // timer
  if (state.currentIdx >= 0 && myTurn) {
    timer.style.display = 'flex';
  } else if (state.phase === 'lobby' || state.phase === 'handEnd' || state.phase === 'showdown') {
    timer.style.display = 'none';
  }

  // logs
  logBox.innerHTML = (state.log || []).map(l => `<div>${escapeHTML(l)}</div>`).join('');
  logBox.scrollTop = logBox.scrollHeight;

  // host controls in lobby only
  if (me.isHost && (state.phase === 'lobby' || state.phase === 'handEnd')) {
    btnHostStart.style.display = 'inline-block';
  } else {
    btnHostStart.style.display = 'none';
  }

  // host-only controls: expose first player's lobby control only if host
  if (me.isHost && state.phase === 'lobby') {
    hostControls.style.display = 'block';
    // seed input values from server
    if (state.settings) {
      $('sb').value = state.settings.smallBlind;
      $('bb').value = state.settings.bigBlind;
      $('sc').value = state.settings.startingChips;
      $('tt').value = state.settings.turnTime;
      $('rn').value = state.settings.name;
    }
  } else if (state.phase !== 'lobby') {
    hostControls.style.display = 'none';
  } else {
    hostControls.style.display = 'none';
  }
}

function phaseLabel(p) {
  return { lobby: '准备中', preflop: '翻牌前', flop: '翻牌', turn: '转牌', river: '河牌', showdown: '摊牌', handEnd: '等待下一手' }[p] || p;
}

function makeCardEl(c) {
  const el = document.createElement('div');
  el.className = 'card';
  if (c.hidden) { el.classList.add('back'); el.textContent = '?'; return el; }
  if (c.suit === '♥' || c.suit === '♦') el.classList.add('red');
  el.textContent = c.rank + c.suit;
  return el;
}

function renderSeats() {
  seatsEl.innerHTML = '';
  const n = state.seats.length;
  // Positions arranged around the oval table: bottom center is 0, goes clockwise.
  // We'll place seats at equal angles along an ellipse.
  for (let i = 0; i < n; i++) {
    // angle measured from top going clockwise; start at bottom (seat 0 near user)
    const t = i / n; // 0..1
    // Use ellipse: x = cx + rx*sin, y = cy + ry*cos so seat 0 at bottom
    const cx = 50, cy = 50;
    const rx = 42, ry = 38; // percent
    // shift so seat 0 is bottom
    const angle = (t * 2 * Math.PI) + Math.PI / 2;
    const x = cx + rx * Math.sin(angle);
    const y = cy + ry * Math.cos(angle);

    const s = state.seats[i];
    const el = document.createElement('div');
    el.className = 'seat';
    el.style.left = x + '%';
    el.style.top = y + '%';

    if (!s) {
      el.classList.add('empty');
      el.innerHTML = `<div class="name">空座位 ${i + 1}</div>`;
      seatsEl.appendChild(el);
      continue;
    }
    if (s.folded) el.classList.add('folded');
    if (s.isHost) el.classList.add('host');
    if (state.currentIdx === i && state.phase !== 'lobby' && state.phase !== 'handEnd' && state.phase !== 'showdown') el.classList.add('active');
    const handHtml = s.hand && s.hand.length ? `<div class="hand">${s.hand.map(c => {
      const d = document.createElement('div'); d.className = 'card small';
      if (c.hidden) { d.classList.add('back'); d.textContent = '?'; }
      else { if (c.suit === '♥' || c.suit === '♦') d.classList.add('red'); d.textContent = c.rank + c.suit; }
      return d.outerHTML;
    }).join('')}</div>` : '';

    const hostBadgeHtml = s.isHost ? '<div class="badge-host">👑 房主</div>' : '';
    const handLine = s.handName ? `<div class="bet">${escapeHTML(s.handName)}</div>` : '';

    el.innerHTML = `
      ${hostBadgeHtml}
      <div class="name">${escapeHTML(s.name)}${s.disconnected ? ' (掉线)' : ''}</div>
      <div class="chips">💰 ${s.chips}</div>
      ${s.bet > 0 ? `<div class="bet">注 ${s.bet}</div>` : handLine}
      ${handHtml}
    `;
    seatsEl.appendChild(el);
  }
}

// Enter key for name input
playerName.addEventListener('keydown', e => { if (e.key === 'Enter') btnJoin.click(); });

// initial fetch
setTimeout(() => socket.emit('getState'), 200);

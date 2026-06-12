/* ==========================================================
   Texas Hold'em Poker - 客户端 (v3 WePoker 风格)
   ========================================================== */

const $ = (id) => document.getElementById(id);
const socket = io();

/* ============ 全局状态 ============ */
let me = { username: '', seatIdx: -1 };
let state = null;              // 服务器最新状态
let handCache = {};            // seatIdx -> [card]  自己的手牌
let showdownHands = {};        // seatIdx -> [card]  摊牌时的其他玩家手牌
let chatCount = 0;

/* ============ Tab 切换 ============ */
document.querySelectorAll('.tab').forEach((t) => {
  t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.remove('active'));
    t.classList.add('active');
    const form = t.dataset.tab;
    $('loginForm').classList.toggle('active', form === 'login');
    $('registerForm').classList.toggle('active', form === 'register');
    $('loginError').textContent = '';
    $('regError').textContent = '';
    $('regSuccess').textContent = '';
  });
});

/* ============ 注册 / 登录表单 ============ */
$('registerForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const u = $('regUser').value.trim();
  const p = $('regPass').value;
  if (!u || u.length < 2) return $alert('regError', '用户名至少 2 位');
  if (!p || p.length < 4) return $alert('regError', '密码至少 4 位');
  fetch('/api/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u, password: p }),
  })
    .then((r) => r.json())
    .then((data) => {
      if (!data.ok) return $alert('regError', data.error || '注册失败');
      $alert('regSuccess', '✓ 注册成功，正在进入牌桌...');
      authSocket(u, p);
    });
});

$('loginForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const u = $('loginUser').value.trim();
  const p = $('loginPass').value;
  if (!u || !p) return $alert('loginError', '请输入用户名和密码');
  fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u, password: p }),
  })
    .then((r) => r.json())
    .then((data) => {
      if (!data.ok) return $alert('loginError', data.error || '用户名或密码错误');
      authSocket(u, p);
    });
});

function $alert(id, msg) {
  const el = $(id); if (el) el.textContent = msg;
}

/* ============ Socket 认证 ============ */
function authSocket(username, password) {
  socket.emit('auth', { username, password }, (res) => {
    if (!res || !res.ok) {
      $alert('loginError', (res && res.error) || '登录失败');
      return;
    }
    me.username = username;
    $('meBadge').textContent = `👤 ${me.username}`;
    $('authScreen').style.display = 'none';
    $('gameScreen').style.display = 'flex';
    // 自动找空位坐下
    setTimeout(() => {
      socket.emit('sit', -1, () => {});
    }, 300);
  });
}

/* ============ Socket 事件 ============ */
socket.on('state', (s) => {
  state = s;
  renderState();
});

socket.on('yourHand', (data) => {
  if (data.seat != null && data.hand) {
    handCache[data.seat] = data.hand;
    renderMyHand();
    renderState();
  }
});

socket.on('showdown', (data) => {
  showdownHands = data.hands || {};
});

socket.on('tick', (d) => {
  const t = $('timer');
  if (t && d && d.left != null) {
    t.style.display = 'flex';
    t.textContent = d.left;
    t.classList.remove('pulse');
    if (d.left <= 5) t.classList.add('pulse');
  }
});

socket.on('chat', (msg) => {
  if (!msg) return;
  const box = $('chatBox');
  const div = document.createElement('div');
  div.className = 'msg';
  div.innerHTML = `<b>${escapeHTML(msg.username)}</b>: ${escapeHTML(msg.msg)}`;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
});

socket.on('log', (data) => {
  if (!data || !data.msg) return;
  const box = $('logBox');
  const div = document.createElement('div');
  div.textContent = data.msg;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
});

/* ============ 聊天提交 ============ */
$('chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('chatInput').value.trim();
  if (!v) return;
  socket.emit('chat', v);
  $('chatInput').value = '';
});

/* ============ 设置弹窗 ============ */
$('btnSettings').addEventListener('click', () => openSettings());
$('closeSettings').addEventListener('click', () => $('settingsModal').style.display = 'none');
$('btnSaveSettings').addEventListener('click', () => {
  socket.emit('updateSettings', {
    smallBlind: +$('setSB').value,
    bigBlind: +$('setBB').value,
    startingChips: +$('setChips').value,
    turnTime: +$('setTurn').value,
    maxPlayers: +$('setMax').value,
    ante: +$('setAnte').value,
  });
  $('settingsModal').style.display = 'none';
});
$('btnStartHand').addEventListener('click', () => {
  socket.emit('startHand');
  $('settingsModal').style.display = 'none';
});

function openSettings() {
  if (state && state.settings) {
    $('setSB').value = state.settings.smallBlind;
    $('setBB').value = state.settings.bigBlind;
    $('setChips').value = state.settings.startingChips;
    $('setTurn').value = state.settings.turnTime;
    $('setMax').value = state.settings.maxPlayers;
    $('setAnte').value = state.settings.ante || 0;
  }
  const isHost = state && state.settings && state.settings.hostUsername === me.username;
  $('hostSettingsPanel').style.display = isHost ? 'block' : 'none';
  $('guestPanel').style.display = isHost ? 'none' : 'block';
  $('settingsModal').style.display = 'flex';
}

/* ============ 操作按钮 ============ */
$('btnFold').addEventListener('click', () => {
  socket.emit('action', { type: 'fold' });
  $('actionBar').classList.remove('visible');
});

$('btnCheckCall').addEventListener('click', () => {
  if (!state) return;
  const idx = state.seats.findIndex((s) => s && s.username === me.username);
  if (idx < 0) return;
  const toCall = state.currentBet - (state.seats[idx].bet || 0);
  if (toCall > 0) socket.emit('action', { type: 'call' });
  else socket.emit('action', { type: 'check' });
  $('actionBar').classList.remove('visible');
});

$('btnRaise').addEventListener('click', () => {
  const v = +$('raiseAmount').value;
  if (!isNaN(v) && v > 0) {
    socket.emit('action', { type: 'raise', amount: v });
    $('actionBar').classList.remove('visible');
  }
});

$('btnAllIn').addEventListener('click', () => {
  socket.emit('action', { type: 'allin' });
  $('actionBar').classList.remove('visible');
});

$('raiseSlider').addEventListener('input', (e) => {
  $('raiseAmount').value = e.target.value;
});
$('raiseAmount').addEventListener('input', (e) => {
  const v = +e.target.value;
  if (!isNaN(v)) $('raiseSlider').value = Math.min(v, +$('raiseSlider').max);
});

document.querySelectorAll('.quick-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (!state) return;
    const idx = state.seats.findIndex((s) => s && s.username === me.username);
    if (idx < 0) return;
    const s = state.seats[idx];
    const bb = state.settings.bigBlind;
    const minRaise = (state.minRaise || bb);
    const minTarget = state.currentBet + minRaise;
    const maxTarget = s.bet + s.chips;
    let target = minTarget;
    const q = btn.dataset.quick;
    if (q === 'min') {
      target = Math.min(minTarget, maxTarget);
    } else if (q === 'half') {
      target = Math.min(state.currentBet + Math.floor(state.pot * 0.5) + minRaise, maxTarget);
    } else if (q === 'pot') {
      target = Math.min(state.currentBet + state.pot + minRaise, maxTarget);
    } else if (q === 'allin') {
      target = maxTarget;
    }
    target = Math.max(target, minTarget);
    target = Math.min(target, maxTarget);
    if (target > state.currentBet) {
      $('raiseSlider').value = target;
      $('raiseAmount').value = target;
      $('raiseSlider').max = Math.max(maxTarget, target);
    }
  });
});

/* ============ 渲染主函数 ============ */
function renderState() {
  if (!state) return;

  // 顶部信息
  $('statHands').textContent = state.handsPlayed || 0;
  $('statSB').textContent = state.settings.smallBlind;
  $('statBB').textContent = state.settings.bigBlind;
  $('maxPlayers').textContent = state.settings.maxPlayers;

  // 底池
  $('potAmount').textContent = state.pot;

  // 阶段
  const phaseMap = {
    lobby: '等待开始', handEnd: '本手结束 · 房主可开始下一手',
    preflop: '翻牌前', flop: '翻牌圈', turn: '转牌圈', river: '河牌圈',
    showdown: '摊牌',
  };
  $('phaseLabel').textContent = phaseMap[state.phase] || state.phase;

  // 公共牌
  renderCommunity();
  // 座位
  renderSeats();
  // 玩家列表
  renderPlayerList();
  // 行动区
  renderActionBar();
  // 赢家
  renderWinners();
  // 我的手牌
  renderMyHand();
  // 倒计时
  const inGame = ['preflop', 'flop', 'turn', 'river'].includes(state.phase);
  if (state.currentIdx >= 0 && inGame) {
    $('timer').style.display = 'flex';
  } else {
    $('timer').style.display = 'none';
  }
  // 房主徽标
  if (state.settings.hostUsername === me.username) {
    $('hostBadge').style.display = 'inline-block';
  } else {
    $('hostBadge').style.display = 'none';
  }
}

function renderCommunity() {
  const c = $('community');
  c.innerHTML = '';
  (state.community || []).forEach((card) => {
    c.appendChild(makeCardEl(card));
  });
}

function renderMyHand() {
  const c = $('myHand');
  c.innerHTML = '';
  const myIdx = state && state.seats.findIndex((s) => s && s.username === me.username);
  if (myIdx >= 0 && handCache[myIdx] && handCache[myIdx].length) {
    handCache[myIdx].forEach((card) => c.appendChild(makeCardEl(card)));
    $('myHandHint').textContent = '';
  } else if (state && state.phase === 'showdown' && showdownHands[myIdx]) {
    showdownHands[myIdx].forEach((card) => c.appendChild(makeCardEl(card)));
  } else {
    // 未发牌 或 自己未坐下
    const myIdx2 = state && state.seats.findIndex((s) => s && s.username === me.username);
    if (myIdx2 >= 0) {
      $('myHandHint').textContent = '等待发牌...';
    } else {
      $('myHandHint').textContent = '未入座';
    }
  }
}

function renderSeats() {
  const layer = $('seats');
  layer.innerHTML = '';
  const max = state.settings.maxPlayers || 9;
  // 找自己的位置 - 把自己放在底部 (6 点方向)
  const myIdx = state.seats.findIndex((s) => s && s.username === me.username);
  const offset = myIdx >= 0 ? Math.floor(max / 2) : 0;  // 0 号位在底部
  const startIdx = myIdx >= 0 ? myIdx : 0;

  for (let i = 0; i < max; i++) {
    const seatIdx = i;
    const seat = state.seats[seatIdx];
    // 相对索引：把玩家放在底部
    let rel;
    if (myIdx >= 0) {
      rel = (i - myIdx + max) % max;  // 0 = 自己, 顺时针
    } else {
      rel = i;
    }
    // 角度：rel=0 在底部 (6点钟)，顺时针递增
    // 角度从 -90 度起点（12点钟），6点钟 = 180度
    // 所以 rel 0 → 180°, rel 1 → 180 + 360/max
    const angleDeg = 180 + (rel * 360 / max);
    const angleRad = angleDeg * Math.PI / 180;
    const rx = 44, ry = 40;
    const cx = 50 + rx * Math.cos(angleRad);
    const cy = 50 + ry * Math.sin(angleRad);

    const el = document.createElement('div');
    el.className = 'seat';
    el.style.left = cx + '%';
    el.style.top = cy + '%';

    const inner = document.createElement('div');
    inner.className = 'seat-inner';

    if (!seat) {
      // 空座位：可点击坐下
      inner.innerHTML = `<div class="seat-empty">座位 ${seatIdx + 1}</div>`;
      const btn = document.createElement('button');
      btn.className = 'sit-btn';
      btn.textContent = '坐下';
      btn.addEventListener('click', () => socket.emit('sit', seatIdx));
      inner.appendChild(btn);
      el.classList.add('empty');
      el.appendChild(inner);
      layer.appendChild(el);
      continue;
    }

    // 有玩家
    if (seat.folded) el.classList.add('folded');
    if (state.currentIdx === seatIdx && ['preflop', 'flop', 'turn', 'river'].includes(state.phase)) {
      el.classList.add('active');
    }
    if (state.settings.hostUsername === seat.username) el.classList.add('host');
    const isMe = seat.username === me.username;

    const hostTag = state.settings.hostUsername === seat.username ? `<div class="seat-host-tag">👑 房主</div>` : '';

    // 手牌显示：自己的从 handCache 拿，其他人从 showdownHands 拿（摊牌时）
    let handHtml = '<div class="seat-hand">';
    if (isMe && handCache[seatIdx] && handCache[seatIdx].length) {
      handCache[seatIdx].forEach((cd) => { handHtml += cardHTML(cd, 'small'); });
    } else if (showdownHands[seatIdx] && showdownHands[seatIdx].length) {
      showdownHands[seatIdx].forEach((cd) => { handHtml += cardHTML(cd, 'small'); });
    } else if (state.phase === 'preflop' || state.phase === 'flop' || state.phase === 'turn' || state.phase === 'river') {
      if (!seat.folded) {
        handHtml += makeBackHTML('small') + makeBackHTML('small');
      }
    }
    handHtml += '</div>';

    const statusText = seat.folded ? '已弃牌' : (seat.sitOut ? '观战' : (seat.allIn ? 'ALL-IN' : ''));
    const betChip = seat.bet > 0 ? `<div class="seat-bet-chip">注 ${seat.bet}</div>` : '';

    inner.innerHTML = `
      ${hostTag}
      <div class="seat-avatar">${escapeHTML(seat.username.charAt(0).toUpperCase())}</div>
      <div class="seat-name">${escapeHTML(seat.username)}${isMe ? ' <small>(我)</small>' : ''}</div>
      <div class="seat-chips">💰 ${seat.chips}</div>
      ${betChip}
      <div class="seat-status">${statusText}${seat.handName ? '<br/>🎯 ' + escapeHTML(seat.handName) : ''}</div>
      ${handHtml}
    `;
    el.appendChild(inner);
    layer.appendChild(el);
  }
}

function renderPlayerList() {
  const list = $('playerList');
  list.innerHTML = '';
  const isHost = state && state.settings && state.settings.hostUsername === me.username;
  let count = 0;
  state.seats.forEach((seat, i) => {
    if (!seat) return;
    count++;
    const row = document.createElement('div');
    row.className = 'player-row';
    if (seat.username === me.username) row.classList.add('me');

    const firstChar = seat.username.charAt(0).toUpperCase();
    let actions = '';
    if (isHost && seat.username !== me.username) {
      actions = `<button class="kick-btn" data-seat="${i}">踢出</button>`;
    } else if (seat.username === me.username) {
      actions = `<button class="sitout-btn">${seat.sitOut ? '出战' : '观战'}</button>`;
    }
    const hostTag = seat.username === state.settings.hostUsername ? ' 👑' : '';
    const allInTag = seat.allIn ? ' <span style="color:#ff9800">ALL-IN</span>' : '';
    const foldTag = seat.folded ? ' <span style="color:#999">[弃牌]</span>' : '';

    row.innerHTML = `
      <div class="av">${escapeHTML(firstChar)}</div>
      <div class="pn">${escapeHTML(seat.username)}${hostTag}${allInTag}${foldTag}</div>
      <div class="pc">${seat.chips}</div>
      ${actions}
    `;
    list.appendChild(row);

    if (seat.username === me.username) {
      const b = row.querySelector('.sitout-btn');
      if (b) b.addEventListener('click', () => socket.emit('toggleSitOut'));
    }
    const kb = row.querySelector('.kick-btn');
    if (kb) kb.addEventListener('click', () => {
      if (confirm(`确定要踢出 ${seat.username}？`)) socket.emit('kick', i);
    });
  });
  $('playerCount').textContent = count;
}

function renderActionBar() {
  const idx = state.seats.findIndex((s) => s && s.username === me.username);
  if (idx < 0) { $('actionBar').classList.remove('visible'); return; }
  const s = state.seats[idx];
  if (!s) { $('actionBar').classList.remove('visible'); return; }

  const inGame = ['preflop', 'flop', 'turn', 'river'].includes(state.phase);
  const isMyTurn = state.currentIdx === idx && inGame;

  if (isMyTurn) {
    $('actionBar').classList.add('visible');
    const toCall = state.currentBet - (s.bet || 0);
    const callBtn = $('btnCheckCall');
    if (toCall > 0) {
      $('checkCallLabel').textContent = `跟注 ${Math.min(toCall, s.chips)}`;
      $('checkCallHint').textContent = toCall > s.chips ? `短码 ${s.chips}` : `Call ${toCall}`;
    } else {
      $('checkCallLabel').textContent = '过牌';
      $('checkCallHint').textContent = 'Check';
    }

    // raise 范围
    const bb = state.settings.bigBlind;
    const minRaise = state.minRaise || bb;
    const minTarget = state.currentBet + minRaise;
    const maxTarget = s.bet + s.chips;
    // 如果玩家筹码不足以 min raise（但大于 currentBet），允许全下
    const actualMin = Math.min(minTarget, maxTarget);
    const defaultRaise = Math.min(Math.max(state.currentBet + bb * 2, actualMin), maxTarget);

    $('raiseSlider').min = actualMin;
    $('raiseSlider').max = maxTarget;
    $('raiseSlider').value = defaultRaise;
    $('raiseAmount').min = actualMin;
    $('raiseAmount').max = maxTarget;
    $('raiseAmount').value = defaultRaise;

    // 按钮状态：如果筹码不足以加注 (maxTarget <= state.currentBet)，禁用加注按钮
    if (maxTarget <= state.currentBet) {
      $('btnRaise').style.opacity = '0.4';
      $('btnRaise').style.pointerEvents = 'none';
    } else {
      $('btnRaise').style.opacity = '1';
      $('btnRaise').style.pointerEvents = 'auto';
    }

    $('raiseLabel').textContent = `加注到 ${defaultRaise}`;
    $('raiseHint').textContent = `min ${actualMin} / max ${maxTarget}`;
  } else {
    $('actionBar').classList.remove('visible');
  }
}

function renderWinners() {
  const banner = $('winners');
  if (state.phase === 'showdown' && state.winnersInfo && state.winnersInfo.length) {
    banner.innerHTML = state.winnersInfo.map((w) =>
      `<div class="win-name">🏆 ${escapeHTML(w.username)} 赢 ${w.amount}</div>` +
      (w.handName ? `<div class="win-detail">${escapeHTML(w.handName)}</div>` : '')
    ).join('');
    banner.classList.add('visible');
  } else if (state.winnersInfo && state.winnersInfo.length && state.phase !== 'lobby') {
    banner.innerHTML = state.winnersInfo.map((w) =>
      `<div class="win-name">🏆 ${escapeHTML(w.username)} 赢 ${w.amount}</div>`
    ).join('');
    banner.classList.add('visible');
  } else {
    banner.classList.remove('visible');
  }
  // 非 showdown 阶段清理摊牌缓存
  if (state.phase !== 'showdown' && state.phase !== 'handEnd') {
    showdownHands = {};
  }
}

/* ============ 工具 ============ */
function makeCardEl(card) {
  const el = document.createElement('div');
  el.className = 'card';
  if (!card || card.hidden) { el.classList.add('back'); el.textContent = '?'; return el; }
  if (card.suit === '♥' || card.suit === '♦') el.classList.add('red');
  el.textContent = (card.rank || '') + (card.suit || '');
  return el;
}
function cardHTML(card, size) {
  if (!card || card.hidden) return `<div class="card ${size || ''} back"></div>`;
  const red = (card.suit === '♥' || card.suit === '♦') ? ' red' : '';
  return `<div class="card ${size || ''}${red}">${escapeHTML(card.rank || '')}${escapeHTML(card.suit || '')}</div>`;
}
function makeBackHTML(size) {
  return `<div class="card ${size || ''} back"></div>`;
}
function escapeHTML(s) {
  return (s == null ? '' : String(s))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

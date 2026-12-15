(() => {
  'use strict';
  const S = window.Sudoku;
  const $ = sel => document.querySelector(sel);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = ms => {
    const t = Math.floor(ms / 1000), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    const mm = String(m).padStart(2, '0'), ss = String(s).padStart(2, '0');
    return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  };

  const LS_NAME = 'st_name', LS_SOLO = 'st_solo', LS_DIFF = 'st_diff', SS_PID = 'st_pid';

  // Per-tab player id (sessionStorage) so a refresh rejoins as the same player,
  // while two tabs in the same browser count as two players.
  let myId = sessionStorage.getItem(SS_PID);
  if (!myId) { myId = 'p_' + Math.random().toString(36).slice(2, 12); sessionStorage.setItem(SS_PID, myId); }

  // ---- app state ------------------------------------------------------------
  let mode = 'solo';          // 'solo' | 'coop'
  let state = null;           // game state (full in solo, public in co-op)
  let selected = -1;
  let notesMode = false;
  let players = [];
  let roomCode = null;
  let ws = null, socketGen = 0, connected = false;
  let pausedBy = null;
  let timerBase = { elapsed: 0, at: Date.now(), running: false };
  const fx = new Map();       // cell -> transient animation class

  // ---- board DOM --------------------------------------------------------------
  const boardEl = $('#board');
  const cells = [], baseClass = [];
  for (let i = 0; i < 81; i++) {
    const r = S.RI[i], c = S.CI[i];
    const el = document.createElement('div');
    let cls = 'cell';
    if (c === 8) cls += ' c8'; else if (c % 3 === 2) cls += ' br';
    if (r === 8) cls += ' r8'; else if (r % 3 === 2) cls += ' bb';
    baseClass[i] = cls;
    el.className = cls;
    el.innerHTML = '<span class="v"></span><div class="notes">' + '<span></span>'.repeat(9) + '</div><span class="tag hidden"></span>';
    el.addEventListener('pointerdown', e => { e.preventDefault(); select(i); });
    boardEl.appendChild(el);
    cells.push({ el, v: el.children[0], notes: [...el.children[1].children], tag: el.children[2] });
  }

  // numpad
  const numpad = $('#numpad');
  const numBtns = [];
  for (let d = 1; d <= 9; d++) {
    const b = document.createElement('button');
    b.className = 'num';
    b.innerHTML = `${d}<small></small>`;
    b.addEventListener('click', () => enterDigit(d));
    numpad.appendChild(b);
    numBtns.push(b);
  }

  // difficulty bar
  const diffNav = $('#diffs');
  for (const [key, d] of Object.entries(S.DIFFICULTIES)) {
    const b = document.createElement('button');
    b.textContent = d.label;
    b.dataset.diff = key;
    b.addEventListener('click', () => confirmNewGame(key));
    diffNav.appendChild(b);
  }

  // ---- rendering ----------------------------------------------------------------
  const playerById = id => players.find(p => p.id === id);

  function render() {
    if (!state) return;
    const selVal = selected >= 0 ? state.values[selected] : 0;
    const conflict = new Set();
    for (let i = 0; i < 81; i++) {
      if (!state.wrong[i]) continue;
      for (const p of S.PEERS[i]) if (state.values[p] === state.values[i]) conflict.add(p);
    }
    const peerAt = new Map();
    if (mode === 'coop') for (const p of players) if (p.id !== myId && p.online && p.cell >= 0 && !peerAt.has(p.cell)) peerAt.set(p.cell, p);
    const sr = S.RI[selected], sc = S.CI[selected], sb = S.BI[selected];

    for (let i = 0; i < 81; i++) {
      const c = cells[i], v = state.values[i], given = state.puzzle[i] !== 0;
      let cls = baseClass[i];
      if (given) cls += ' given';
      if (state.wrong[i]) cls += ' wrong';
      if (selected >= 0) {
        if (i === selected) cls += ' sel';
        else if (conflict.has(i) && v === selVal) cls += ' conflict';
        else if (v && v === selVal) cls += ' same';
        else if (S.RI[i] === sr || S.CI[i] === sc || S.BI[i] === sb) cls += ' hl';
      }
      const peer = peerAt.get(i);
      if (peer) { cls += ' peer'; c.el.style.setProperty('--peer', peer.color); }
      if (fx.has(i)) cls += ' ' + fx.get(i);
      c.el.className = cls;

      c.v.textContent = v || '';
      let color = '';
      if (mode === 'coop' && v && !given && !state.wrong[i]) {
        const owner = playerById(state.owner[i]);
        if (owner) color = owner.color;
      }
      c.el.style.color = color;

      const notes = v ? 0 : state.notes[i];
      for (let d = 1; d <= 9; d++) {
        const span = c.notes[d - 1];
        const on = (notes >> d) & 1;
        span.textContent = on ? d : '';
        span.className = on && d === selVal ? 'nhl' : '';
      }
      if (peer) { c.tag.textContent = peer.name.slice(0, 1).toUpperCase(); c.tag.style.setProperty('--peer', peer.color); c.tag.classList.remove('hidden'); }
      else c.tag.classList.add('hidden');
    }

    // numpad remaining counts
    const counts = new Array(10).fill(0);
    for (let i = 0; i < 81; i++) if (state.values[i] && !state.wrong[i]) counts[state.values[i]]++;
    numBtns.forEach((b, k) => {
      const left = 9 - counts[k + 1];
      b.classList.toggle('done', left <= 0);
      b.querySelector('small').textContent = left > 0 ? left : '';
    });
    numpad.classList.toggle('notes', notesMode);

    // stats & tools
    $('#mistakes').textContent = `${state.mistakes}/${state.maxMistakes}`;
    $('#score').textContent = state.score;
    $('#hintBadge').textContent = state.hintsLeft;
    $('#tHint').disabled = state.hintsLeft <= 0;
    $('#notesBadge').textContent = notesMode ? 'ON' : 'OFF';
    $('#tNotes').classList.toggle('on', notesMode);
    for (const b of diffNav.children) b.classList.toggle('active', b.dataset.diff === state.difficulty);

    const paused = state.paused && state.status === 'playing';
    boardEl.classList.toggle('paused', paused);
    $('#pauseOverlay').classList.toggle('hidden', !paused);
    $('#pauseText').textContent = pausedBy && mode === 'coop' ? `Paused by ${pausedBy}` : 'Game paused';
    $('#pauseIcon').setAttribute('d', paused ? 'M8 5v14l11-7z' : 'M6 4h4v16H6zM14 4h4v16h-4z');
    $('#btnPause').disabled = state.status !== 'playing';

    if (mode === 'coop') renderPlayers();
  }

  function syncTimer() {
    if (!state) return;
    if (mode === 'solo') timerBase = { elapsed: S.elapsed(state), at: Date.now(), running: state.runningSince != null };
    else timerBase = { elapsed: state.elapsedMs, at: Date.now(), running: !!state.running };
    tick();
  }
  function currentElapsed() { return timerBase.elapsed + (timerBase.running ? Date.now() - timerBase.at : 0); }
  function tick() { $('#time').textContent = fmtTime(currentElapsed()); }
  setInterval(tick, 250);

  function addFx(list, cls, ms) {
    for (const i of list) fx.set(i, cls);
    render();
    setTimeout(() => { for (const i of list) if (fx.get(i) === cls) fx.delete(i); render(); }, ms);
  }

  // ---- toasts & modals ------------------------------------------------------------
  function toast(text, ms = 2600) {
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = text;
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), ms);
  }
  const modal = $('#modal'), modalBox = $('#modalBox');
  function openModal(html, onMount) {
    modalBox.innerHTML = html;
    modal.classList.remove('hidden');
    if (onMount) onMount(modalBox);
  }
  function closeModal() { modal.classList.add('hidden'); modalBox.innerHTML = ''; }
  const modalOpen = () => !modal.classList.contains('hidden');
  modal.addEventListener('pointerdown', e => { if (e.target === modal && modal.dataset.dismiss !== 'no') closeModal(); });

  function showNewGameModal() {
    const opts = Object.entries(S.DIFFICULTIES).map(([k, d]) => `<button data-diff="${k}">${d.label}</button>`).join('');
    openModal(`
      <h2>New game</h2>
      <p>${mode === 'coop' ? 'Starts a new puzzle for everyone in the room.' : 'Choose a difficulty.'}</p>
      <div class="diff-list">${opts}</div>`, box => {
      box.querySelectorAll('[data-diff]').forEach(b => b.addEventListener('click', () => { closeModal(); startNew(b.dataset.diff); }));
    });
  }

  function confirmNewGame(diff) {
    const inProgress = state && state.status === 'playing' && state.values.some((v, i) => v && !state.puzzle[i]);
    if (!inProgress) return startNew(diff);
    openModal(`
      <h2>Start new game?</h2>
      <p>Start a new <b>${S.DIFFICULTIES[diff].label}</b> game${mode === 'coop' ? ' for everyone in the room' : ''}? Current progress will be lost.</p>
      <div class="actions"><button class="primary" id="mYes">New game</button><button class="secondary" id="mNo">Keep playing</button></div>`, box => {
      box.querySelector('#mYes').onclick = () => { closeModal(); startNew(diff); };
      box.querySelector('#mNo').onclick = closeModal;
    });
  }

  function showWin() {
    let contrib = '';
    if (mode === 'coop') {
      const rows = players.map(p => ({ p, n: (state.stats[p.id] || {}).correct || 0 })).filter(r => r.n > 0 || r.p.online);
      const total = rows.reduce((a, r) => a + r.n, 0) || 1;
      contrib = '<ul class="contrib-list">' + rows.map(r =>
        `<li><span class="dot" style="background:${r.p.color}"></span>${esc(r.p.name)}<span class="bar"><i style="width:${(r.n / total) * 100}%;background:${r.p.color}"></i></span>${r.n}</li>`).join('') + '</ul>';
    }
    openModal(`
      <div class="trophy">🏆</div>
      <h2>${mode === 'coop' ? 'Solved together!' : 'Excellent!'}</h2>
      <p>${mode === 'coop' ? 'Great teamwork — the puzzle is complete.' : 'You solved the puzzle.'}</p>
      <div class="stats">
        <div><b>${S.DIFFICULTIES[state.difficulty].label}</b><span>Difficulty</span></div>
        <div><b>${fmtTime(currentElapsed())}</b><span>Time</span></div>
        <div><b>${state.score}</b><span>Score</span></div>
      </div>
      ${contrib}
      <div class="actions"><button class="primary" id="mNew">New game</button><button class="secondary" id="mClose">Close</button></div>`, box => {
      box.querySelector('#mNew').onclick = showNewGameModal;
      box.querySelector('#mClose').onclick = closeModal;
    });
  }

  function showLose() {
    modal.dataset.dismiss = 'no';
    openModal(`
      <div class="trophy">😵</div>
      <h2>Game over</h2>
      <p>${mode === 'coop' ? 'Your team' : 'You'} made ${state.maxMistakes} mistakes.</p>
      <div class="actions"><button class="primary" id="mSecond">Second chance</button><button class="secondary" id="mNew">New game</button></div>`, box => {
      box.querySelector('#mSecond').onclick = () => { delete modal.dataset.dismiss; closeModal(); dispatch({ type: 'secondChance' }); };
      box.querySelector('#mNew').onclick = () => { delete modal.dataset.dismiss; showNewGameModal(); };
    });
  }

  // ---- game actions --------------------------------------------------------------
  function dispatch(action) {
    if (!state) return;
    if (mode === 'coop') {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'action', action }));
      else toast('Not connected — reconnecting…');
      return;
    }
    const r = S.applyAction(state, action, myId);
    if (!r.changed) return;
    saveSolo();
    syncTimer();
    render();
    if (r.event) handleEvent(r.event);
  }

  function handleEvent(ev) {
    const byOther = mode === 'coop' && ev.by && ev.by !== myId;
    const who = ev.byName || 'Someone';
    switch (ev.type) {
      case 'correct':
        if (ev.completed && ev.completed.length) addFx(ev.completed, 'flash', 700);
        else addFx([ev.cell], 'pop', 260);
        break;
      case 'hint':
        addFx(ev.completed && ev.completed.length ? ev.completed : [ev.cell], ev.completed && ev.completed.length ? 'flash' : 'pop', 700);
        if (byOther) toast(`${who} used a hint`);
        break;
      case 'mistake':
        addFx([ev.cell], 'shake', 360);
        if (byOther) toast(`${who} placed a wrong number`);
        break;
      case 'pause':
        pausedBy = byOther ? who : null;
        if (byOther) toast(`${who} paused the game`);
        render();
        break;
      case 'resume':
        pausedBy = null;
        if (byOther) toast(`${who} resumed the game`);
        break;
      case 'secondChance':
        if (modalOpen()) { delete modal.dataset.dismiss; closeModal(); }
        if (byOther) toast(`${who} took a second chance — keep going!`);
        break;
      case 'newGame':
        delete modal.dataset.dismiss;
        closeModal();
        pausedBy = null;
        selected = firstEmpty();
        render();
        if (byOther) toast(`${who} started a new ${S.DIFFICULTIES[ev.difficulty].label} game`);
        break;
    }
    if (ev.won) setTimeout(showWin, 650);
    if (ev.lost) setTimeout(showLose, 400);
  }

  function select(i) {
    if (!state) return;
    selected = i;
    render();
    if (mode === 'coop' && ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'select', cell: i }));
  }

  function enterDigit(d) {
    if (!state || selected < 0) return;
    if (state.paused || state.status !== 'playing') return;
    if (S.isLocked(state, selected)) {
      // Clicking a number on a filled cell is a no-op, like the classic apps.
      return;
    }
    dispatch({ type: notesMode ? 'note' : 'input', cell: selected, value: d });
  }

  function startNew(diff) {
    localStorage.setItem(LS_DIFF, diff);
    if (mode === 'coop') {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'newGame', difficulty: diff }));
      return;
    }
    state = S.createGame(diff);
    pausedBy = null;
    selected = firstEmpty();
    saveSolo();
    syncTimer();
    render();
  }

  const firstEmpty = () => (state ? state.values.findIndex(v => !v) : -1);

  function togglePause() {
    if (!state || state.status !== 'playing') return;
    dispatch({ type: state.paused ? 'resume' : 'pause' });
  }

  // ---- solo persistence ----------------------------------------------------------
  function saveSolo() {
    if (mode !== 'solo' || !state) return;
    const snap = Object.assign({}, state, { elapsedMs: S.elapsed(state), runningSince: null, wasRunning: state.runningSince != null });
    try { localStorage.setItem(LS_SOLO, JSON.stringify(snap)); } catch { /* storage full or disabled */ }
  }
  function loadSolo() {
    try {
      const s = JSON.parse(localStorage.getItem(LS_SOLO));
      if (s && s.solution && s.status === 'playing') {
        if (s.wasRunning) s.runningSince = Date.now();
        delete s.wasRunning;
        return s;
      }
    } catch { /* ignore corrupt save */ }
    return null;
  }
  setInterval(saveSolo, 5000);
  window.addEventListener('pagehide', saveSolo);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && mode === 'solo' && state && state.status === 'playing' && !state.paused) dispatch({ type: 'pause' });
  });

  function enterSolo() {
    mode = 'solo';
    roomCode = null;
    players = [];
    pausedBy = null;
    state = loadSolo() || S.createGame(localStorage.getItem(LS_DIFF) || 'easy');
    if (selected < 0) selected = firstEmpty();
    renderCoopPanel();
    syncTimer();
    render();
  }

  // ---- co-op networking ----------------------------------------------------------
  // Name lives per-tab (so two tabs can be two players) with localStorage as the remembered default.
  const myName = () => (sessionStorage.getItem(LS_NAME) || localStorage.getItem(LS_NAME) || '').trim();
  const setName = n => { localStorage.setItem(LS_NAME, n); sessionStorage.setItem(LS_NAME, n); };
  const inviteLink = () => `${location.origin}/?room=${roomCode}`;

  function openSocket(firstMsg) {
    const gen = ++socketGen;
    if (ws) { try { ws.close(); } catch { /* ignore */ } }
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
    ws.onopen = () => { if (gen === socketGen) ws.send(JSON.stringify(firstMsg)); };
    ws.onmessage = e => { if (gen === socketGen) onServer(JSON.parse(e.data)); };
    ws.onclose = () => {
      if (gen !== socketGen) return;
      setConnected(false);
      if (roomCode) setTimeout(() => { if (gen === socketGen && roomCode) openSocket({ t: 'join', code: roomCode, name: myName(), playerId: myId }); }, 1500);
    };
  }

  function createRoom() {
    if (!myName()) return askName(createRoom);
    sessionStorage.setItem(LS_NAME, myName());
    openSocket({ t: 'create', name: myName(), playerId: myId, difficulty: (state && state.difficulty) || 'easy' });
  }
  function joinRoom(code) {
    code = String(code || '').toUpperCase().trim();
    if (!/^[A-Z0-9]{5}$/.test(code)) return toast('Room codes are 5 characters');
    if (!myName()) return askName(() => joinRoom(code));
    sessionStorage.setItem(LS_NAME, myName());
    openSocket({ t: 'join', code, name: myName(), playerId: myId });
  }
  function leaveRoom() {
    roomCode = null;
    socketGen++;
    if (ws) { try { ws.send(JSON.stringify({ t: 'leave' })); ws.close(); } catch { /* ignore */ } }
    ws = null;
    history.replaceState(null, '', '/');
    enterSolo();
    toast('You left the room');
  }

  function onServer(m) {
    switch (m.t) {
      case 'joined': {
        const fresh = roomCode !== m.code;
        if (mode === 'solo') saveSolo();
        mode = 'coop';
        roomCode = m.code;
        myId = m.you;
        sessionStorage.setItem(SS_PID, myId);
        state = m.state;
        players = m.players;
        history.replaceState(null, '', `/?room=${m.code}`);
        if (fresh) { renderCoopPanel(); selected = firstEmpty(); }
        setConnected(true);
        syncTimer();
        render();
        if (selected >= 0) ws.send(JSON.stringify({ t: 'select', cell: selected }));
        if (fresh) toast(`You're in room ${m.code}. Share the invite link!`);
        if (state.status === 'won') showWin();
        break;
      }
      case 'state':
        state = m.state;
        syncTimer();
        render();
        if (m.event) handleEvent(m.event);
        break;
      case 'players':
        players = m.players;
        render();
        break;
      case 'presence':
        players = m.players;
        render();
        if (m.id !== myId) { toast(`${m.name} ${m.joined ? 'joined' : 'left'} the room`); chatLine(null, `${m.name} ${m.joined ? 'joined' : 'left'}`); }
        break;
      case 'chat':
        chatLine(m, m.text);
        break;
      case 'error':
        toast(m.message || 'Something went wrong', 3500);
        if (m.code === 'no_room' || m.code === 'full') {
          roomCode = null;
          socketGen++;
          if (ws) ws.close();
          ws = null;
          history.replaceState(null, '', '/');
          if (mode === 'coop') enterSolo();
        }
        break;
    }
  }

  function setConnected(ok) {
    connected = ok;
    const el = $('#conn');
    if (el) { el.textContent = ok ? '● Connected' : '● Reconnecting…'; el.classList.toggle('bad', !ok); }
  }

  // ---- co-op panel ----------------------------------------------------------------
  const coopEl = $('#coop');

  function renderCoopPanel() {
    const fb = $('#btnFriend');
    if (mode === 'solo') {
      fb.classList.remove('live');
      $('#btnFriendLabel').textContent = 'Play with a friend';
      coopEl.innerHTML = `
        <h3>Play together</h3>
        <p>Solve the same puzzle with friends in real time — shared board, timer and mistakes.</p>
        <div class="field"><input id="nameIn" placeholder="Your name" maxlength="20" autocomplete="nickname"></div>
        <button class="primary" id="btnCreate" style="width:100%;margin-top:8px">Create room</button>
        <div class="or">or join a friend's room</div>
        <div class="field"><input id="codeIn" placeholder="Room code" maxlength="5" style="text-transform:uppercase;letter-spacing:2px"><button class="secondary" id="btnJoin">Join</button></div>`;
      const nameIn = $('#nameIn');
      nameIn.value = myName();
      nameIn.addEventListener('input', () => setName(nameIn.value.trim()));
      $('#btnCreate').onclick = createRoom;
      $('#btnJoin').onclick = () => joinRoom($('#codeIn').value);
      $('#codeIn').addEventListener('keydown', e => { if (e.key === 'Enter') joinRoom(e.target.value); });
      return;
    }
    fb.classList.add('live');
    $('#btnFriendLabel').textContent = `Room ${roomCode}`;
    coopEl.innerHTML = `
      <div class="room-code">
        <div><div class="muted small">Room code</div><div class="code">${esc(roomCode)}</div></div>
        <button class="secondary" id="btnCopy">Copy invite link</button>
      </div>
      <div class="conn" id="conn">● Connected</div>
      <ul class="players" id="playersList"></ul>
      <div class="chat">
        <div class="chat-log" id="chatLog"><div class="sys">Chat with your teammates here.</div></div>
        <div class="quick">${['👍', '🎉', '🤔', 'Nice!', 'Check this row', 'Look here 👀'].map(q => `<button>${q}</button>`).join('')}</div>
        <div class="field"><input id="chatIn" placeholder="Message…" maxlength="200"><button class="secondary" id="btnSend">Send</button></div>
      </div>
      <button class="linkbtn" id="btnLeave">Leave room</button>`;
    $('#btnCopy').onclick = copyInvite;
    $('#btnLeave').onclick = leaveRoom;
    const send = text => { text = text.trim(); if (text && ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'chat', text })); };
    $('#btnSend').onclick = () => { send($('#chatIn').value); $('#chatIn').value = ''; };
    $('#chatIn').addEventListener('keydown', e => { if (e.key === 'Enter') { send(e.target.value); e.target.value = ''; } });
    coopEl.querySelectorAll('.quick button').forEach(b => b.addEventListener('click', () => send(b.textContent)));
  }

  function renderPlayers() {
    const ul = $('#playersList');
    if (!ul) return;
    ul.innerHTML = players.map(p => {
      const n = (state && state.stats[p.id] && state.stats[p.id].correct) || 0;
      return `<li class="${p.online ? '' : 'off'}"><span class="dot" style="background:${p.color}"></span>${esc(p.name)}${p.id === myId ? ' <span class="muted">(you)</span>' : ''}${p.online ? '' : ' <span class="muted">· offline</span>'}<span class="contrib">${n} placed</span></li>`;
    }).join('');
  }

  function chatLine(m, text) {
    const log = $('#chatLog');
    if (!log) return;
    const div = document.createElement('div');
    if (m) div.innerHTML = `<b style="color:${m.color}">${esc(m.name)}:</b> ${esc(text)}`;
    else { div.className = 'sys'; div.textContent = text; }
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
  }

  function copyInvite() {
    const link = inviteLink();
    const done = () => toast('Invite link copied — send it to your friend!');
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(link).then(done, () => fallbackCopy(link, done));
    else fallbackCopy(link, done);
  }
  function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
    if (ok) done(); else window.prompt('Copy this invite link:', text);
  }

  function askName(then, title, sub) {
    openModal(`
      <h2>${title || "What's your name?"}</h2>
      <p>${sub || 'Your friends will see this next to your numbers.'}</p>
      <div class="field"><input id="mName" placeholder="Your name" maxlength="20" autocomplete="nickname"></div>
      <div class="actions"><button class="primary" id="mGo">Continue</button><button class="secondary" id="mCancel">Cancel</button></div>`, box => {
      const inp = box.querySelector('#mName');
      inp.value = myName();
      inp.focus();
      const go = () => {
        const n = inp.value.trim();
        if (!n) { inp.focus(); return; }
        setName(n);
        const ni = $('#nameIn'); if (ni) ni.value = n;
        closeModal();
        then();
      };
      box.querySelector('#mGo').onclick = go;
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
      box.querySelector('#mCancel').onclick = () => { closeModal(); if (new URLSearchParams(location.search).get('room') && mode === 'solo') history.replaceState(null, '', '/'); };
    });
  }

  // ---- controls ---------------------------------------------------------------------
  $('#tUndo').onclick = () => dispatch({ type: 'undo' });
  $('#tErase').onclick = () => { if (selected >= 0) dispatch({ type: 'erase', cell: selected }); };
  $('#tNotes').onclick = () => { notesMode = !notesMode; render(); };
  $('#tHint').onclick = () => dispatch({ type: 'hint', cell: selected });
  $('#btnPause').onclick = togglePause;
  $('#btnResume').onclick = togglePause;
  $('#btnNew').onclick = showNewGameModal;
  $('#btnFriend').onclick = () => {
    if (mode === 'coop') return copyInvite();
    coopEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const n = $('#nameIn');
    if (n && !n.value) n.focus(); else createRoom();
  };

  document.addEventListener('keydown', e => {
    if (e.target && e.target.matches && e.target.matches('input, textarea')) return;
    if (modalOpen()) { if (e.key === 'Escape' && modal.dataset.dismiss !== 'no') closeModal(); return; }
    if (!state) return;
    const k = e.key;
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z') { e.preventDefault(); dispatch({ type: 'undo' }); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const moves = { ArrowUp: -9, ArrowDown: 9, ArrowLeft: -1, ArrowRight: 1 };
    if (k in moves) {
      e.preventDefault();
      if (selected < 0) return select(0);
      let r = S.RI[selected], c = S.CI[selected];
      if (k === 'ArrowUp') r = (r + 8) % 9; else if (k === 'ArrowDown') r = (r + 1) % 9;
      else if (k === 'ArrowLeft') c = (c + 8) % 9; else c = (c + 1) % 9;
      return select(r * 9 + c);
    }
    if (/^[1-9]$/.test(k)) return enterDigit(+k);
    if (k === 'Backspace' || k === 'Delete' || k === '0') { if (selected >= 0) dispatch({ type: 'erase', cell: selected }); return; }
    const lk = k.toLowerCase();
    if (lk === 'n') { notesMode = !notesMode; render(); }
    else if (lk === 'h') dispatch({ type: 'hint', cell: selected });
    else if (lk === 'p' || k === ' ') { e.preventDefault(); togglePause(); }
  });

  // ---- boot -------------------------------------------------------------------------
  enterSolo();
  const inviteCode = new URLSearchParams(location.search).get('room');
  if (inviteCode) {
    if (myName()) joinRoom(inviteCode);
    else askName(() => joinRoom(inviteCode), 'Join your friend', `You've been invited to room <b>${esc(inviteCode.toUpperCase())}</b>. Enter your name to join.`);
  }
})();

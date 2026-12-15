/*
 * Shared Sudoku engine: puzzle generation, solving and game rules.
 * Used by the browser (window.Sudoku) for solo play and by the Node
 * server (require) as the authority for co-op rooms.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Sudoku = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DIFFICULTIES = {
    easy:    { label: 'Easy',    clues: 38, points: 10, attempts: 2 },
    medium:  { label: 'Medium',  clues: 32, points: 15, attempts: 3 },
    hard:    { label: 'Hard',    clues: 28, points: 20, attempts: 4 },
    expert:  { label: 'Expert',  clues: 25, points: 30, attempts: 8 },
    master:  { label: 'Master',  clues: 23, points: 40, attempts: 16 },
    extreme: { label: 'Extreme', clues: 22, points: 50, attempts: 24 },
  };

  // ---- geometry -----------------------------------------------------------
  const RI = [], CI = [], BI = [];
  for (let i = 0; i < 81; i++) {
    RI[i] = (i / 9) | 0;
    CI[i] = i % 9;
    BI[i] = ((RI[i] / 3) | 0) * 3 + ((CI[i] / 3) | 0);
  }
  const ALL = Array.from({ length: 81 }, (_, i) => i);
  const UNITS = [];
  for (let k = 0; k < 9; k++) UNITS.push(ALL.filter(i => RI[i] === k));
  for (let k = 0; k < 9; k++) UNITS.push(ALL.filter(i => CI[i] === k));
  for (let k = 0; k < 9; k++) UNITS.push(ALL.filter(i => BI[i] === k));
  const UNITS_OF = ALL.map(i => [RI[i], 9 + CI[i], 18 + BI[i]]);
  const PEERS = ALL.map(i => {
    const s = new Set();
    for (const u of UNITS_OF[i]) for (const j of UNITS[u]) if (j !== i) s.add(j);
    return [...s];
  });

  function popcount(m) { let c = 0; while (m) { m &= m - 1; c++; } return c; }
  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  // ---- solver (bitmask backtracking with fewest-candidates heuristic) -----
  function search(grid, limit, random) {
    const g = grid.slice();
    const rows = new Int32Array(9), cols = new Int32Array(9), boxes = new Int32Array(9);
    for (let i = 0; i < 81; i++) {
      const v = g[i];
      if (!v) continue;
      const b = 1 << v;
      if ((rows[RI[i]] | cols[CI[i]] | boxes[BI[i]]) & b) return { count: 0, solution: null };
      rows[RI[i]] |= b; cols[CI[i]] |= b; boxes[BI[i]] |= b;
    }
    let count = 0, solution = null;
    function rec() {
      let best = -1, bestMask = 0, bestN = 10;
      for (let i = 0; i < 81; i++) {
        if (g[i]) continue;
        const m = ~(rows[RI[i]] | cols[CI[i]] | boxes[BI[i]]) & 0x3fe;
        const n = popcount(m);
        if (n < bestN) { best = i; bestMask = m; bestN = n; if (n <= 1) break; }
      }
      if (best === -1) {
        count++;
        if (!solution) solution = g.slice();
        return count >= limit;
      }
      if (bestN === 0) return false;
      const digits = [];
      for (let d = 1; d <= 9; d++) if (bestMask & (1 << d)) digits.push(d);
      if (random) shuffle(digits);
      const r = RI[best], c = CI[best], bx = BI[best];
      for (const d of digits) {
        const b = 1 << d;
        g[best] = d; rows[r] |= b; cols[c] |= b; boxes[bx] |= b;
        if (rec()) return true;
        rows[r] &= ~b; cols[c] &= ~b; boxes[bx] &= ~b; g[best] = 0;
      }
      return false;
    }
    rec();
    return { count, solution };
  }

  function solve(grid) { return search(grid, 1, false).solution; }
  function countSolutions(grid, limit) { return search(grid, limit || 2, false).count; }

  function generate(difficulty) {
    const conf = DIFFICULTIES[difficulty] || DIFFICULTIES.easy;
    let best = null;
    for (let attempt = 0; attempt < conf.attempts; attempt++) {
      const solution = search(new Array(81).fill(0), 1, true).solution;
      const puzzle = solution.slice();
      let clues = 81;
      for (const i of shuffle(ALL.slice())) {
        if (clues <= conf.clues) break;
        const v = puzzle[i];
        puzzle[i] = 0;
        if (countSolutions(puzzle, 2) !== 1) puzzle[i] = v;
        else clues--;
      }
      if (!best || clues < best.clues) best = { puzzle, solution, clues };
      if (clues <= conf.clues) break;
    }
    return best;
  }

  // ---- game state -----------------------------------------------------------
  function createGame(difficulty, now) {
    if (!DIFFICULTIES[difficulty]) difficulty = 'easy';
    const { puzzle, solution } = generate(difficulty);
    return {
      gameId: Math.random().toString(36).slice(2, 10),
      difficulty,
      puzzle,
      solution,
      values: puzzle.slice(),
      notes: new Array(81).fill(0),
      owner: new Array(81).fill(null),
      wrong: new Array(81).fill(false),
      mistakes: 0,
      maxMistakes: 3,
      hintsLeft: 3,
      score: 0,
      elapsedMs: 0,
      runningSince: now || Date.now(),
      paused: false,
      status: 'playing', // playing | won | lost
      stats: {},         // playerId -> { correct, mistakes, hints }
      history: [],
    };
  }

  function elapsed(state, now) {
    return state.elapsedMs + (state.runningSince != null ? (now || Date.now()) - state.runningSince : 0);
  }

  function isLocked(state, i) {
    return state.puzzle[i] !== 0 || (state.values[i] !== 0 && !state.wrong[i]);
  }

  function isSolved(state) {
    for (let i = 0; i < 81; i++) if (state.values[i] !== state.solution[i]) return false;
    return true;
  }

  function clearPeerNotes(state, cell, v) {
    const bit = 1 << v, changed = [];
    for (const p of PEERS[cell]) {
      if (state.notes[p] & bit) { changed.push([p, state.notes[p]]); state.notes[p] &= ~bit; }
    }
    return changed;
  }

  function completedUnits(state, cell) {
    const out = new Set();
    for (const u of UNITS_OF[cell]) {
      if (UNITS[u].every(i => state.values[i] === state.solution[i])) UNITS[u].forEach(i => out.add(i));
    }
    return [...out];
  }

  function stopClock(state, now) {
    state.elapsedMs = elapsed(state, now);
    state.runningSince = null;
  }

  function pushHistory(state, entry) {
    state.history.push(entry);
    if (state.history.length > 500) state.history.shift();
  }

  /**
   * Apply a player action to the game. Mutates `state`.
   * Returns { changed, event } where event describes what happened (for UI feedback).
   */
  function applyAction(state, action, playerId, now) {
    now = now || Date.now();
    const res = { changed: false, event: null };
    if (!action || typeof action !== 'object') return res;
    const playing = state.status === 'playing' && !state.paused;
    const cell = action.cell;
    const validCell = Number.isInteger(cell) && cell >= 0 && cell < 81;
    const v = action.value;
    const validDigit = Number.isInteger(v) && v >= 1 && v <= 9;
    const stat = () => (state.stats[playerId] = state.stats[playerId] || { correct: 0, mistakes: 0, hints: 0 });
    const snapshot = i => ({ value: state.values[i], notes: state.notes[i], owner: state.owner[i], wrong: state.wrong[i] });

    switch (action.type) {
      case 'input': {
        if (!playing || !validCell || !validDigit) return res;
        if (isLocked(state, cell) || state.values[cell] === v) return res;
        const entry = { player: playerId, cell, before: snapshot(cell), peerNotes: [], points: 0 };
        state.values[cell] = v;
        state.notes[cell] = 0;
        state.owner[cell] = playerId;
        if (v === state.solution[cell]) {
          state.wrong[cell] = false;
          entry.peerNotes = clearPeerNotes(state, cell, v);
          const base = DIFFICULTIES[state.difficulty].points;
          let units = 0;
          for (const u of UNITS_OF[cell]) if (UNITS[u].every(i => state.values[i] === state.solution[i])) units++;
          const pts = base + units * base * 3;
          state.score += pts;
          entry.points = pts;
          stat().correct++;
          res.event = { type: 'correct', cell, value: v, points: pts, completed: completedUnits(state, cell) };
          if (isSolved(state)) { state.status = 'won'; stopClock(state, now); res.event.won = true; }
        } else {
          state.wrong[cell] = true;
          state.mistakes++;
          stat().mistakes++;
          res.event = { type: 'mistake', cell, value: v };
          if (state.mistakes >= state.maxMistakes) { state.status = 'lost'; stopClock(state, now); res.event.lost = true; }
        }
        entry.after = { value: state.values[cell], notes: state.notes[cell] };
        pushHistory(state, entry);
        res.changed = true;
        return res;
      }

      case 'note': {
        if (!playing || !validCell || !validDigit || isLocked(state, cell)) return res;
        const entry = { player: playerId, cell, before: snapshot(cell), peerNotes: [], points: 0 };
        if (state.values[cell]) { state.values[cell] = 0; state.wrong[cell] = false; state.owner[cell] = null; }
        state.notes[cell] ^= 1 << v;
        entry.after = { value: 0, notes: state.notes[cell] };
        pushHistory(state, entry);
        res.changed = true;
        res.event = { type: 'note', cell };
        return res;
      }

      case 'erase': {
        if (!playing || !validCell || isLocked(state, cell)) return res;
        if (!state.values[cell] && !state.notes[cell]) return res;
        const entry = { player: playerId, cell, before: snapshot(cell), peerNotes: [], points: 0 };
        state.values[cell] = 0; state.notes[cell] = 0; state.wrong[cell] = false; state.owner[cell] = null;
        entry.after = { value: 0, notes: 0 };
        pushHistory(state, entry);
        res.changed = true;
        res.event = { type: 'erase', cell };
        return res;
      }

      case 'hint': {
        if (!playing || state.hintsLeft <= 0) return res;
        let target = validCell && !isLocked(state, cell) ? cell : -1;
        if (target < 0) {
          const open = ALL.filter(i => !isLocked(state, i));
          if (!open.length) return res;
          target = open[Math.floor(Math.random() * open.length)];
        }
        const val = state.solution[target];
        state.values[target] = val;
        state.notes[target] = 0;
        state.owner[target] = playerId;
        state.wrong[target] = false;
        clearPeerNotes(state, target, val);
        state.hintsLeft--;
        stat().hints++;
        state.history = state.history.filter(h => h.cell !== target);
        res.event = { type: 'hint', cell: target, value: val, completed: completedUnits(state, target) };
        if (isSolved(state)) { state.status = 'won'; stopClock(state, now); res.event.won = true; }
        res.changed = true;
        return res;
      }

      case 'undo': {
        if (!playing) return res;
        for (let k = state.history.length - 1; k >= 0; k--) {
          const h = state.history[k];
          if (h.player !== playerId) continue;
          state.history.splice(k, 1);
          // Skip entries whose cell has since been changed by someone else.
          if (state.values[h.cell] !== h.after.value || state.notes[h.cell] !== h.after.notes) continue;
          const b = h.before;
          state.values[h.cell] = b.value; state.notes[h.cell] = b.notes;
          state.owner[h.cell] = b.owner; state.wrong[h.cell] = b.wrong;
          for (const [i, n] of h.peerNotes) if (!state.values[i]) state.notes[i] = n;
          if (h.points) { state.score -= h.points; stat().correct--; }
          res.changed = true;
          res.event = { type: 'undo', cell: h.cell };
          return res;
        }
        return res;
      }

      case 'pause': {
        if (state.status !== 'playing' || state.paused) return res;
        stopClock(state, now);
        state.paused = true;
        res.changed = true;
        res.event = { type: 'pause' };
        return res;
      }

      case 'resume': {
        if (state.status !== 'playing' || !state.paused) return res;
        state.paused = false;
        state.runningSince = now;
        res.changed = true;
        res.event = { type: 'resume' };
        return res;
      }

      case 'secondChance': {
        if (state.status !== 'lost') return res;
        state.status = 'playing';
        state.mistakes = state.maxMistakes - 1;
        state.paused = false;
        state.runningSince = now;
        res.changed = true;
        res.event = { type: 'secondChance' };
        return res;
      }
    }
    return res;
  }

  /** State safe to send to clients (no solution, no undo history), with a frozen clock reading. */
  function publicState(state, now) {
    const out = {};
    for (const k in state) if (k !== 'solution' && k !== 'history') out[k] = state[k];
    out.elapsedMs = elapsed(state, now);
    out.running = state.runningSince != null;
    return out;
  }

  return {
    DIFFICULTIES, UNITS, UNITS_OF, PEERS, RI, CI, BI,
    generate, solve, countSolutions, createGame, applyAction, publicState,
    elapsed, isLocked, isSolved,
  };
});

(() => {
  const MODES = {
    classic: { size: 9, boxR: 3, boxC: 3, label: "9×9", clues: { easy: 42, medium: 34, hard: 28, expert: 23 } },
    mini:    { size: 6, boxR: 2, boxC: 3, label: "6×6", clues: { easy: 22, medium: 18, hard: 15, expert: 12 } }
  };
  const THEMES = ["neon", "gold", "light"];
  const SAVE_KEY = "sudoku_save_v2";
  const STATS_KEY = "sudoku_stats_v2";

  const $ = (id) => document.getElementById(id);
  const el = {
    board: $("board"), numpad: $("numpad"), timer: $("timer"), mistakes: $("mistakes"),
    progress: $("progress"), badge: $("mode-badge"), diff: $("difficulty"),
    pauseOverlay: $("pause-overlay"), winModal: $("win-modal"), statsModal: $("stats-modal"),
    winSummary: $("win-summary"), soundBtn: $("sound-btn"), pauseBtn: $("pause-btn")
  };

  let state = {
    mode: "classic", diff: "medium", puzzle: [], solution: [], board: [],
    selected: -1, history: [], mistakes: 0, seconds: 0, paused: false, won: false
  };
  let stats = loadJSON(STATS_KEY, { played: 0, wins: 0, streak: 0, best: { classic: null, mini: null } });
  let themeIdx = 0, soundOn = true, timerId = null, audioCtx = null;

  // --- Procedural Web Audio ---
  function playTone(freq, dur = 0.09, type = "sine", vol = 0.08, delay = 0) {
    if (!soundOn) return;
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const t = audioCtx.currentTime + delay;
    const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + dur);
  }

  const sfx = {
    tap: () => playTone(520, 0.04, "triangle", 0.04),
    place: () => playTone(660, 0.09, "sine", 0.08),
    erase: () => playTone(300, 0.07, "triangle", 0.06),
    error: () => { playTone(180, 0.14, "sawtooth", 0.07); playTone(140, 0.16, "sawtooth", 0.06, 0.06); },
    unit: () => [523, 659, 784].forEach((f, i) => playTone(f, 0.14, "sine", 0.07, i * 0.06)),
    win: () => [523, 659, 784, 1046].forEach((f, i) => playTone(f, 0.25, "triangle", 0.09, i * 0.09))
  };

  // --- Canvas Particle & Ambient FX ---
  const canvas = $("fx-canvas"), ctx = canvas.getContext("2d");
  let particles = [], ambient = [];

  function resizeCanvas() {
    canvas.width = innerWidth;
    canvas.height = innerHeight;
    if (!ambient.length) {
      ambient = Array.from({ length: 28 }, () => ({
        x: Math.random() * canvas.width, y: Math.random() * canvas.height,
        r: Math.random() * 2 + 0.8, vx: (Math.random() - 0.5) * 0.35, vy: (Math.random() - 0.5) * 0.35
      }));
    }
  }

  function burst(x, y, count = 16, speed = 4) {
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
    const accent2 = getComputedStyle(document.documentElement).getPropertyValue("--accent-2").trim();
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2, sp = Math.random() * speed + 1.2;
      particles.push({
        x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        life: 1, decay: 0.02 + Math.random() * 0.02, r: Math.random() * 3 + 1.5,
        color: i % 2 ? accent : accent2
      });
    }
  }

  function loopFX() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
    ctx.fillStyle = accent;
    for (const a of ambient) {
      a.x = (a.x + a.vx + canvas.width) % canvas.width;
      a.y = (a.y + a.vy + canvas.height) % canvas.height;
      ctx.globalAlpha = 0.22;
      ctx.beginPath(); ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2); ctx.fill();
    }
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx; p.y += p.vy; p.vy += 0.06; p.life -= p.decay;
      if (p.life <= 0) { particles.splice(i, 1); continue; }
      ctx.globalAlpha = p.life;
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(loopFX);
  }

  // --- Generalized Sudoku Engine (9x9 & 6x6 2x3) ---
  const cfg = () => MODES[state.mode];
  const shuffle = (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };

  function isValid(grid, idx, val, { size, boxR, boxC }) {
    const r = Math.floor(idx / size), c = idx % size;
    const br = Math.floor(r / boxR) * boxR, bc = Math.floor(c / boxC) * boxC;
    for (let i = 0; i < size; i++) {
      if (grid[r * size + i] === val || grid[i * size + c] === val) return false;
    }
    for (let dr = 0; dr < boxR; dr++) {
      for (let dc = 0; dc < boxC; dc++) {
        if (grid[(br + dr) * size + (bc + dc)] === val) return false;
      }
    }
    return true;
  }

  function solve(grid, conf, randomize = false) {
    const idx = grid.indexOf(0);
    if (idx === -1) return true;
    const nums = Array.from({ length: conf.size }, (_, i) => i + 1);
    if (randomize) shuffle(nums);
    for (const n of nums) {
      if (isValid(grid, idx, n, conf)) {
        grid[idx] = n;
        if (solve(grid, conf, randomize)) return true;
        grid[idx] = 0;
      }
    }
    return false;
  }

  function countSolutions(grid, conf, limit = 2) {
    const idx = grid.indexOf(0);
    if (idx === -1) return 1;
    let count = 0;
    for (let n = 1; n <= conf.size; n++) {
      if (isValid(grid, idx, n, conf)) {
        grid[idx] = n;
        count += countSolutions(grid, conf, limit);
        grid[idx] = 0;
        if (count >= limit) return count;
      }
    }
    return count;
  }

  function generatePuzzle(mode, diff) {
    const conf = MODES[mode], total = conf.size * conf.size;
    const solution = new Array(total).fill(0);
    solve(solution, conf, true);
    const puzzle = [...solution];
    const order = shuffle(Array.from({ length: total }, (_, i) => i));
    let clues = total, target = conf.clues[diff];

    for (const idx of order) {
      if (clues <= target) break;
      const backup = puzzle[idx];
      puzzle[idx] = 0;
      if (countSolutions([...puzzle], conf, 2) !== 1) puzzle[idx] = backup;
      else clues--;
    }
    return { puzzle, solution };
  }

  // --- Gameplay & Rendering ---
  function startNewGame(mode = state.mode, diff = el.diff.value) {
    const { puzzle, solution } = generatePuzzle(mode, diff);
    state = {
      mode, diff, puzzle, solution, board: [...puzzle],
      selected: -1, history: [], mistakes: 0, seconds: 0, paused: false, won: false
    };
    stats.played++;
    saveJSON(STATS_KEY, stats);
    el.pauseOverlay.classList.add("hidden");
    el.winModal.classList.add("hidden");
    buildBoard();
    renderAll();
    startTimer();
    saveGame();
  }

  function buildBoard() {
    const { size, boxR, boxC, label } = cfg();
    el.badge.textContent = label;
    el.board.style.setProperty("--size", size);
    el.board.classList.toggle("mini", size === 6);
    el.numpad.style.setProperty("--size", size);
    el.board.innerHTML = "";

    for (let i = 0; i < size * size; i++) {
      const r = Math.floor(i / size), c = i % size;
      const cell = document.createElement("div");
      cell.className = "cell";
      if (r === size - 1) cell.classList.add("last-row");
      if ((c + 1) % boxC === 0 && c !== size - 1) cell.classList.add("box-right");
      if ((r + 1) % boxR === 0 && r !== size - 1) cell.classList.add("box-bottom");
      cell.dataset.idx = i;
      cell.addEventListener("click", () => selectCell(i));
      el.board.appendChild(cell);
    }

    el.numpad.innerHTML = "";
    for (let n = 1; n <= size; n++) {
      const btn = document.createElement("button");
      btn.className = "num-btn";
      btn.dataset.num = n;
      btn.innerHTML = `${n}<small></small>`;
      btn.addEventListener("click", () => placeNumber(n));
      el.numpad.appendChild(btn);
    }
  }

  function selectCell(idx) {
    if (state.paused || state.won) return;
    state.selected = idx;
    sfx.tap();
    renderBoard();
  }

  function placeNumber(val) {
    const i = state.selected;
    if (state.paused || state.won || i < 0 || state.puzzle[i] !== 0) return;
    if (state.board[i] === val) return;

    state.history.push({ idx: i, prev: state.board[i] });
    state.board[i] = val;

    const cellEl = el.board.children[i];
    const rect = cellEl.getBoundingClientRect();

    if (val === 0) {
      sfx.erase();
    } else if (val !== state.solution[i]) {
      state.mistakes++;
      sfx.error();
    } else {
      sfx.place();
      cellEl.classList.remove("pop");
      void cellEl.offsetWidth;
      cellEl.classList.add("pop");
      burst(rect.left + rect.width / 2, rect.top + rect.height / 2, 12, 3.2);
      checkUnitCompletion(i);
    }

    renderAll();
    saveGame();
    checkWin();
  }

  function checkUnitCompletion(idx) {
    const { size, boxR, boxC } = cfg();
    const r = Math.floor(idx / size), c = idx % size;
    const br = Math.floor(r / boxR) * boxR, bc = Math.floor(c / boxC) * boxC;

    const row = Array.from({ length: size }, (_, i) => r * size + i);
    const col = Array.from({ length: size }, (_, i) => i * size + c);
    const box = [];
    for (let dr = 0; dr < boxR; dr++)
      for (let dc = 0; dc < boxC; dc++) box.push((br + dr) * size + (bc + dc));

    let flashed = false;
    for (const unit of [row, col, box]) {
      if (unit.every((k) => state.board[k] === state.solution[k])) {
        flashed = true;
        unit.forEach((k, step) => setTimeout(() => {
          const cEl = el.board.children[k];
          cEl.classList.remove("unit-flash");
          void cEl.offsetWidth;
          cEl.classList.add("unit-flash");
        }, step * 35));
      }
    }
    if (flashed) sfx.unit();
  }

  function checkWin() {
    if (!state.board.every((v, i) => v === state.solution[i])) return;
    state.won = true;
    stopTimer();
    sfx.win();
    for (let i = 0; i < 4; i++) {
      setTimeout(() => burst(
        innerWidth * (0.2 + Math.random() * 0.6),
        innerHeight * (0.25 + Math.random() * 0.4), 34, 6
      ), i * 220);
    }
    stats.wins++;
    stats.streak++;
    const prevBest = stats.best[state.mode];
    if (prevBest === null || state.seconds < prevBest) stats.best[state.mode] = state.seconds;
    saveJSON(STATS_KEY, stats);
    localStorage.removeItem(SAVE_KEY);

    el.winSummary.textContent = `${cfg().label} (${state.diff.toUpperCase()}) cleared in ${fmtTime(state.seconds)} with ${state.mistakes} mistake${state.mistakes === 1 ? "" : "s"}.`;
    setTimeout(() => el.winModal.classList.remove("hidden"), 450);
  }

  function renderBoard() {
    const { size, boxR, boxC } = cfg();
    const sel = state.selected;
    const selR = Math.floor(sel / size), selC = sel % size;
    const selVal = sel >= 0 ? state.board[sel] : 0;

    for (let i = 0; i < size * size; i++) {
      const cell = el.board.children[i];
      const val = state.board[i];
      const r = Math.floor(i / size), c = i % size;
      const isPeer = sel >= 0 && i !== sel && (
        r === selR || c === selC ||
        (Math.floor(r / boxR) === Math.floor(selR / boxR) && Math.floor(c / boxC) === Math.floor(selC / boxC))
      );

      cell.textContent = val || "";
      cell.classList.toggle("given", state.puzzle[i] !== 0);
      cell.classList.toggle("user", state.puzzle[i] === 0 && val !== 0);
      cell.classList.toggle("selected", i === sel);
      cell.classList.toggle("peer", isPeer);
      cell.classList.toggle("same-num", selVal !== 0 && val === selVal && i !== sel);
      cell.classList.toggle("error", val !== 0 && val !== state.solution[i]);
    }
  }

  function renderAll() {
    const { size } = cfg();
    renderBoard();
    el.mistakes.textContent = state.mistakes;
    el.timer.textContent = fmtTime(state.seconds);

    const correct = state.board.filter((v, i) => v === state.solution[i]).length;
    el.progress.textContent = `${Math.round((correct / (size * size)) * 100)}%`;

    for (let n = 1; n <= size; n++) {
      const rem = size - state.board.filter((v, i) => v === n && state.solution[i] === n).length;
      const btn = el.numpad.children[n - 1];
      btn.querySelector("small").textContent = rem > 0 ? rem : "✓";
      btn.classList.toggle("done", rem <= 0);
    }

    document.querySelectorAll("#mode-select button").forEach((b) =>
      b.classList.toggle("active", b.dataset.mode === state.mode)
    );
    el.diff.value = state.diff;
  }

  // --- Utilities, Timer & Persistence ---
  const fmtTime = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  function loadJSON(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } }
  function saveJSON(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch {} }
  function saveGame() { if (!state.won) saveJSON(SAVE_KEY, state); }

  function startTimer() {
    stopTimer();
    timerId = setInterval(() => {
      if (!state.paused && !state.won) {
        state.seconds++;
        el.timer.textContent = fmtTime(state.seconds);
        if (state.seconds % 5 === 0) saveGame();
      }
    }, 1000);
  }
  function stopTimer() { clearInterval(timerId); timerId = null; }

  function togglePause() {
    if (state.won) return;
    state.paused = !state.paused;
    el.pauseOverlay.classList.toggle("hidden", !state.paused);
    el.pauseBtn.textContent = state.paused ? "▶ Resume" : "⏸ Pause";
    saveGame();
  }

  function giveHint() {
    if (state.paused || state.won) return;
    let target = state.selected;
    if (target < 0 || state.board[target] === state.solution[target]) {
      const empties = state.board.map((v, i) => (v !== state.solution[i] ? i : -1)).filter((i) => i >= 0);
      if (!empties.length) return;
      target = empties[Math.floor(Math.random() * empties.length)];
    }
    state.selected = target;
    placeNumber(state.solution[target]);
  }

  function undo() {
    if (state.paused || state.won || !state.history.length) return;
    const last = state.history.pop();
    state.board[last.idx] = last.prev;
    state.selected = last.idx;
    sfx.erase();
    renderAll();
    saveGame();
  }

  function openStats() {
    $("st-played").textContent = stats.played;
    $("st-wins").textContent = stats.wins;
    $("st-streak").textContent = stats.streak;
    $("st-best-classic").textContent = stats.best.classic !== null ? fmtTime(stats.best.classic) : "--:--";
    $("st-best-mini").textContent = stats.best.mini !== null ? fmtTime(stats.best.mini) : "--:--";
    el.statsModal.classList.remove("hidden");
  }

  // --- Events ---
  document.querySelectorAll("#mode-select button").forEach((b) =>
    b.addEventListener("click", () => { if (b.dataset.mode !== state.mode) startNewGame(b.dataset.mode, el.diff.value); })
  );
  $("new-game-btn").addEventListener("click", () => startNewGame(state.mode, el.diff.value));
  $("play-again-btn").addEventListener("click", () => startNewGame(state.mode, el.diff.value));
  $("pause-btn").addEventListener("click", togglePause);
  $("resume-btn").addEventListener("click", togglePause);
  $("undo-btn").addEventListener("click", undo);
  $("erase-btn").addEventListener("click", () => placeNumber(0));
  $("hint-btn").addEventListener("click", giveHint);
  $("stats-btn").addEventListener("click", openStats);
  $("reset-stats-btn").addEventListener("click", () => {
    stats = { played: 0, wins: 0, streak: 0, best: { classic: null, mini: null } };
    saveJSON(STATS_KEY, stats);
    openStats();
  });
  $("theme-btn").addEventListener("click", () => {
    themeIdx = (themeIdx + 1) % THEMES.length;
    document.documentElement.dataset.theme = THEMES[themeIdx];
    sfx.tap();
  });
  el.soundBtn.addEventListener("click", () => {
    soundOn = !soundOn;
    el.soundBtn.textContent = soundOn ? "🔊" : "🔇";
  });
  document.querySelectorAll(".close-modal").forEach((b) =>
    b.addEventListener("click", () => b.closest(".modal").classList.add("hidden"))
  );

  window.addEventListener("keydown", (e) => {
    if (e.key.toLowerCase() === "p") return togglePause();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); return undo(); }
    if (state.paused || state.won) return;
    const { size } = cfg();
    if (e.key >= "1" && e.key <= String(size)) return placeNumber(Number(e.key));
    if (e.key === "Backspace" || e.key === "Delete" || e.key === "0") return placeNumber(0);
    if (e.key.toLowerCase() === "h") return giveHint();

    const moves = { ArrowUp: -size, ArrowDown: size, ArrowLeft: -1, ArrowRight: 1 };
    if (moves[e.key] !== undefined) {
      e.preventDefault();
      const cur = state.selected < 0 ? 0 : state.selected;
      const next = cur + moves[e.key];
      if (next >= 0 && next < size * size) selectCell(next);
    }
  });

  window.addEventListener("resize", resizeCanvas);
  resizeCanvas();
  loopFX();

  const saved = loadJSON(SAVE_KEY, null);
  if (saved && MODES[saved.mode] && Array.isArray(saved.board)) {
    state = saved;
    buildBoard();
    renderAll();
    if (state.paused) { el.pauseOverlay.classList.remove("hidden"); el.pauseBtn.textContent = "▶ Resume"; }
    startTimer();
  } else {
    startNewGame("classic", "medium");
  }
})();

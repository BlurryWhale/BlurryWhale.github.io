(() => {
  'use strict';

  // ---------- DOM references ----------
  const boardEl = document.getElementById('board');
  const statusEl = document.getElementById('status');
  const feedbackEl = document.getElementById('feedback');
  const feedbackPanel = document.querySelector('.feedback-panel');
  const difficultyEl = document.getElementById('difficulty');
  const mode1pBtn = document.getElementById('mode1p');
  const mode2pBtn = document.getElementById('mode2p');
  const turnBarTop = document.getElementById('turnBarTop');
  const turnBarBottom = document.getElementById('turnBarBottom');
  const capPlayerLabel = document.getElementById('capPlayerLabel');
  const capCpuLabel = document.getElementById('capCpuLabel');
  const newGameBtn = document.getElementById('newGame');
  const capturedPlayerEl = document.getElementById('capturedByPlayer');
  const capturedCpuEl = document.getElementById('capturedByCpu');

  // ---------- Constants ----------
  const SIZE = 8;
  const HINT_DEFAULT = 'Click or drag one of your pieces, then drop it on a highlighted square to move.';
  const HINT_NO_SELECT = 'Select one of your pieces first, then click or drag it to a highlighted square.';
  // A draw is declared after this many plies with no capture and no man move
  // (ends endless king-shuffling games).
  const DRAW_LIMIT = 60;
  // Animation timings (ms).
  const MOVE_ANIM_MS = 320;    // sliding a piece from its old square to the new one
  const CAPTURE_ANIM_MS = 480; // the captured piece popping out of existence
  const CPU_STEP_MS = 520;     // pause between computer moves (shows each chain hop)
  const DRAG_THRESHOLD = 5;    // px of movement before a press counts as a drag

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // ---------- Game state ----------
  let board = [];          // board[r][c] = null | { player: 'red'|'black', king: boolean }
  let turn = 'red';        // whose turn it is
  let selected = null;     // { r, c } of the selected piece
  let chainPiece = null;   // { r, c } when a multi-jump must continue
  let gameOver = false;
  let busy = false;        // true while the computer is thinking
  let capturedByPlayer = 0; // black pieces the player captured
  let capturedByCpu = 0;    // red pieces the computer captured
  let quietPlies = 0;       // plies since last capture or man move (draw rule)
  let pendingFx = null;     // move animation to play on the next render
  let hiddenDest = null;    // [r, c] whose real piece is hidden while it slides
  let drag = null;          // active drag-and-drop session
  let mode = 'computer';    // 'computer' (vs CPU) or 'twop' (hotseat)

  // Whose side is a human controlling right now?
  const isHumanTurn = () => mode === 'twop' || turn === 'red';

  // ---------- Board helpers ----------
  const isDark = (r, c) => (r + c) % 2 === 1;
  const inBounds = (r, c) => r >= 0 && r < SIZE && c >= 0 && c < SIZE;

  function cloneBoard(b) {
    return b.map(row => row.map(cell => (cell ? { ...cell } : null)));
  }

  function newGame() {
    board = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < SIZE; c++)
        if (isDark(r, c)) board[r][c] = { player: 'black', king: false };
    for (let r = 5; r < SIZE; r++)
      for (let c = 0; c < SIZE; c++)
        if (isDark(r, c)) board[r][c] = { player: 'red', king: false };

    turn = 'red';
    selected = null;
    chainPiece = null;
    gameOver = false;
    busy = false;
    capturedByPlayer = 0;
    capturedByCpu = 0;
    quietPlies = 0;

    clearFxGhosts();
    updateCaptureLabels();
    setFeedback(HINT_DEFAULT, false);
    render();
    updateStatus();
  }

  // Remove any in-flight animation ghosts so a new game starts clean.
  function clearFxGhosts() {
    hiddenDest = null;
    pendingFx = null;
    if (typeof document.querySelectorAll !== 'function') return;
    document.querySelectorAll('.slide-ghost, .captured-ghost, .drag-ghost')
      .forEach((el) => el.remove());
  }

  function updateCaptureLabels() {
    if (capPlayerLabel) {
      capPlayerLabel.textContent = mode === 'twop' ? 'Red captured' : 'You captured';
    }
    if (capCpuLabel) {
      capCpuLabel.textContent = mode === 'twop' ? 'Black captured' : 'Computer captured';
    }
  }

  // ---------- Move generation ----------
  function pieceMoves(b, r, c) {
    const piece = b[r][c];
    const quiet = [];
    const jumps = [];
    if (!piece) return { quiet, jumps };

    const dirs = piece.king
      ? [[-1, -1], [-1, 1], [1, -1], [1, 1]]
      : piece.player === 'red' ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]];

    for (const [dr, dc] of dirs) {
      const r1 = r + dr, c1 = c + dc;
      if (!inBounds(r1, c1)) continue;
      if (!b[r1][c1]) {
        quiet.push({ from: [r, c], to: [r1, c1] });
      }
      const occupant = b[r1][c1];
      if (occupant && occupant.player !== piece.player) {
        const r2 = r + 2 * dr, c2 = c + 2 * dc;
        if (inBounds(r2, c2) && !b[r2][c2]) {
          jumps.push({ from: [r, c], to: [r2, c2], captured: [r1, c1] });
        }
      }
    }
    return { quiet, jumps };
  }

  // Legal moves for a player: jumps are mandatory when any jump exists.
  function legalMoves(b, player) {
    const jumps = [];
    const quiet = [];
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        if (b[r][c] && b[r][c].player === player) {
          const { quiet: q, jumps: j } = pieceMoves(b, r, c);
          quiet.push(...q);
          jumps.push(...j);
        }
      }
    }
    return jumps.length ? jumps : quiet;
  }

  // Apply one step. Returns { board, promoted, chain }.
  // chain = true if the piece that jumped must keep jumping.
  function applyMove(b, move) {
    const next = cloneBoard(b);
    const piece = next[move.from[0]][move.from[1]];
    next[move.from[0]][move.from[1]] = null;
    if (move.captured) next[move.captured[0]][move.captured[1]] = null;
    next[move.to[0]][move.to[1]] = piece;

    let promoted = false;
    if (!piece.king) {
      if (piece.player === 'red' && move.to[0] === 0) { piece.king = true; promoted = true; }
      if (piece.player === 'black' && move.to[0] === SIZE - 1) { piece.king = true; promoted = true; }
    }

    let chain = false;
    // A man that promotes mid-jump stops there (standard rule); kings/men that
    // can still jump must continue the multi-jump.
    if (move.captured && !promoted) {
      chain = pieceMoves(next, move.to[0], move.to[1]).jumps.length > 0;
    }
    return { board: next, promoted, chain };
  }

  // ---------- Evaluation & AI ----------
  function evaluate(b) {
    // Positive = good for red (the human). The AI (black) tries to minimize it.
    let score = 0;
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        const p = b[r][c];
        if (!p) continue;
        let v = p.king ? 16 : 10;
        if (!p.king) {
          // Reward men for advancing toward promotion.
          v += p.player === 'red' ? (7 - r) * 0.3 : r * 0.3;
        }
        score += p.player === 'red' ? v : -v;
      }
    }
    return score;
  }

  function search(b, player, depth, alpha, beta) {
    const moves = legalMoves(b, player);
    if (moves.length === 0) return player === 'red' ? -1000 : 1000; // side to move loses
    if (depth === 0) return evaluate(b);

    if (player === 'black') { // AI maximizes
      let best = -Infinity;
      for (const m of moves) {
        const res = applyMove(b, m);
        const val = search(res.board, res.chain ? 'black' : 'red', depth - 1, alpha, beta);
        best = Math.max(best, val);
        alpha = Math.max(alpha, best);
        if (beta <= alpha) break;
      }
      return best;
    } else { // human side minimizes (from AI's view)
      let best = Infinity;
      for (const m of moves) {
        const res = applyMove(b, m);
        const val = search(res.board, res.chain ? 'red' : 'black', depth - 1, alpha, beta);
        best = Math.min(best, val);
        beta = Math.min(beta, best);
        if (beta <= alpha) break;
      }
      return best;
    }
  }

  function chooseCpuMove() {
    const moves = legalMoves(board, 'black');
    if (moves.length === 0) return null;

    const difficulty = difficultyEl.value;
    if (difficulty === 'easy') {
      return moves[Math.floor(Math.random() * moves.length)];
    }

    const depth = difficulty === 'hard' ? 5 : 2;
    let bestVal = Infinity;
    let bestMoves = [];
    for (const m of moves) {
      const res = applyMove(board, m);
      const val = search(res.board, res.chain ? 'black' : 'red', depth - 1, -Infinity, Infinity);
      if (val < bestVal) { bestVal = val; bestMoves = [m]; }
      else if (val === bestVal) bestMoves.push(m);
    }
    return bestMoves[Math.floor(Math.random() * bestMoves.length)];
  }

  // ---------- Turn flow ----------
  async function cpuTurn() {
    busy = true;
    updateStatus();
    await sleep(420);
    const first = chooseCpuMove();
    if (!first) { endGame('red'); return; }

    let move = first;
    let safety = 0;
    while (move && safety++ < 16) {
      const wasKing = board[move.from[0]][move.from[1]].king;
      const capturedPiece = move.captured ? board[move.captured[0]][move.captured[1]] : null;
      const res = applyMove(board, move);
      board = res.board;
      if (move.captured) capturedByCpu++;
      if (move.captured || !wasKing) quietPlies = 0;
      else quietPlies++;
      pendingFx = {
        from: [move.from[0], move.from[1]],
        to: [move.to[0], move.to[1]],
        captured: move.captured
          ? { r: move.captured[0], c: move.captured[1], piece: capturedPiece }
          : null,
      };
      render();

      if (!res.chain) break;
      // Continue the multi-jump with the same piece, one visible hop at a time.
      const nextMoves = pieceMoves(board, move.to[0], move.to[1]).jumps;
      if (nextMoves.length === 0) break;
      move = nextMoves[Math.floor(Math.random() * nextMoves.length)];
      await sleep(CPU_STEP_MS);
    }

    busy = false;
    playerEndsTurn('black');
  }

  // Hand the turn over after a move by `mover`: draw/stuck checks, then the
  // next side plays (the CPU only steps in for black when playing vs computer).
  function playerEndsTurn(mover) {
    selected = null;
    chainPiece = null;
    if (quietPlies >= DRAW_LIMIT) { endGame('draw'); return; }
    const next = mover === 'red' ? 'black' : 'red';
    if (legalMoves(board, next).length === 0) { endGame(mover); return; }
    turn = next;
    render();
    updateStatus();
    if (mode === 'computer' && next === 'black') cpuTurn();
  }

  function endGame(winner) {
    gameOver = true;
    selected = null;
    chainPiece = null;
    busy = false;
    render();
    updateStatus(winner);
    if (winner === 'red') {
      setFeedback(mode === 'twop'
        ? 'Red wins! Black has no pieces or no legal moves left. Press "New Game" to play again.'
        : 'You win! The computer has no pieces or no legal moves left. Press "New Game" to play again.', false);
    } else if (winner === 'black') {
      setFeedback(mode === 'twop'
        ? 'Black wins! Red has no pieces or no legal moves left. Press "New Game" to try again.'
        : 'The computer wins this time. Press "New Game" to try again.', false);
    } else {
      setFeedback('It’s a draw — neither side captured a piece or moved a regular piece for 30 turns. Press "New Game" to play again.', false);
    }
  }

  // ---------- Human interaction ----------
  function onCellClick(r, c) {
    if (gameOver) {
      setFeedback('The game is over. Press "New Game" to play again.', false);
      return;
    }
    if (busy || !isHumanTurn()) return;

    // --- Mid multi-jump: only the chain piece may move, only to a jump square ---
    if (chainPiece) {
      const jumps = pieceMoves(board, chainPiece.r, chainPiece.c).jumps;
      const move = jumps.find(m => m.to[0] === r && m.to[1] === c);
      if (move) {
        doPlayerMove(move, true);
      } else {
        setFeedback('Rule: you jumped and can jump again, so you must continue the multi-jump with the same piece. Click a highlighted square.', true);
      }
      return;
    }

    const piece = board[r][c];

    // --- Click on own piece: select / deselect ---
    if (piece && piece.player === turn) {
      if (selected && selected.r === r && selected.c === c) {
        selected = null;
        setFeedback(HINT_NO_SELECT, false);
        render();
        return;
      }
      const moves = legalMoves(board, turn).filter(m => m.from[0] === r && m.from[1] === c);
      if (moves.length === 0) {
        const anyJump = legalMoves(board, turn).some(m => m.captured);
        setFeedback(
          anyJump
            ? 'Rule: capturing is mandatory. A jump is available, so you must pick a piece that can jump.'
            : 'This piece has no legal moves right now — it is blocked. Pick another piece.',
          true
        );
        return;
      }
      selected = { r, c };
      setFeedback('Piece selected. Click a highlighted square to move, or click the piece again to deselect.', false);
      render();
      return;
    }

    // --- Click on an opponent piece ---
    if (piece) {
      if (selected) {
        // Maybe the player meant to jump over it.
        const jumps = pieceMoves(board, selected.r, selected.c).jumps;
        const move = jumps.find(m => m.captured[0] === r && m.captured[1] === c);
        if (move) { doPlayerMove(move, false); return; }
        setFeedback('Rule: you can only capture an opponent piece by jumping over it into the empty square directly behind it.', true);
      } else {
        setFeedback('That is an opponent piece. You can only move your own pieces.', true);
      }
      return;
    }

    // --- Click on an empty square ---
    if (!selected) {
      setFeedback(isDark(r, c) ? HINT_NO_SELECT : 'Pieces only move on the dark squares.', false);
      return;
    }

    if (!isDark(r, c)) {
      setFeedback('Rule: pieces only move on the dark squares.', true);
      return;
    }

    explainOrExecuteQuiet(r, c);
  }

  function explainOrExecuteQuiet(r, c) {
    const piece = board[selected.r][selected.c];
    const dr = r - selected.r;
    const dc = c - selected.c;
    const adr = Math.abs(dr), adc = Math.abs(dc);

    // Straight-line move?
    if (dr === 0 || dc === 0) {
      setFeedback('Rule: pieces move diagonally — straight rows and columns are not allowed.', true);
      return;
    }

    // Moving backward with a man?
    if (!piece.king && ((piece.player === 'red' && dr > 0) || (piece.player === 'black' && dr < 0))) {
      setFeedback('Rule: regular pieces move forward only. Only Kings can move backward.', true);
      return;
    }

    // Diagonal one step: a quiet move.
    if (adr === 1 && adc === 1) {
      const jumpsExist = legalMoves(board, turn).some(m => m.captured);
      if (jumpsExist) {
        setFeedback('Rule: capturing is mandatory. A jump is available this turn, so you must jump instead of moving quietly.', true);
        return;
      }
      doPlayerMove({ from: [selected.r, selected.c], to: [r, c] }, false);
      return;
    }

    // Diagonal two steps: an attempted jump.
    if (adr === 2 && adc === 2) {
      const mr = selected.r + dr / 2, mc = selected.c + dc / 2;
      const middle = board[mr][mc];
      const opponent = turn === 'red' ? 'black' : 'red';
      if (!middle || middle.player !== opponent) {
        setFeedback('Rule: you can only jump over an opponent piece. There is nothing to capture there.', true);
        return;
      }
      const jumps = pieceMoves(board, selected.r, selected.c).jumps;
      const move = jumps.find(m => m.to[0] === r && m.to[1] === c);
      if (move) { doPlayerMove(move, false); return; }
      setFeedback('Rule: that jump is not possible — the landing square must be empty and the piece must be able to jump there.', true);
      return;
    }

    setFeedback('Rule: pieces move one square diagonally, or jump exactly two squares over an opponent piece.', true);
  }

  function doPlayerMove(move, isChainStep) {
    const mover = board[move.from[0]][move.from[1]].player;
    const wasKing = board[move.from[0]][move.from[1]].king;
    const capturedPiece = move.captured ? board[move.captured[0]][move.captured[1]] : null;
    const res = applyMove(board, move);
    board = res.board;
    if (move.captured) {
      if (mover === 'red') capturedByPlayer++;
      else capturedByCpu++;
    }
    if (move.captured || !wasKing) quietPlies = 0;
    else quietPlies++;
    pendingFx = {
      from: [move.from[0], move.from[1]],
      to: [move.to[0], move.to[1]],
      captured: move.captured
        ? { r: move.captured[0], c: move.captured[1], piece: capturedPiece }
        : null,
    };

    if (res.chain) {
      // Multi-jump: keep going with the same piece.
      chainPiece = { r: move.to[0], c: move.to[1] };
      selected = chainPiece;
      setFeedback('Nice jump! You can jump again — continue the multi-jump with the same piece.', false);
      render();
      return;
    }

    if (res.promoted) {
      setFeedback('Promotion! Your piece reached the far row and is now a King — it can move backward too.', false);
    } else if (isChainStep) {
      setFeedback('Multi-jump complete.', false);
    } else {
      setFeedback(HINT_DEFAULT, false);
    }

    playerEndsTurn(mover);
  }

  // ---------- Click & drag interaction ----------
  // A press selects a piece (and keeps the old click behaviour); moving the
  // pointer beyond a small threshold turns it into a drag with a floating
  // ghost piece. Dropping on a legal square moves, dropping elsewhere
  // explains the violated rule through onCellClick.
  function cellFromEvent(e) {
    const el = e.target && e.target.closest ? e.target.closest('.cell') : null;
    if (!el) return null;
    return { r: Number(el.dataset.r), c: Number(el.dataset.c) };
  }

  function cellFromPoint(x, y) {
    const br = boardEl.getBoundingClientRect();
    if (x < br.left || x >= br.right || y < br.top || y >= br.bottom) return null;
    const c = Math.floor((x - br.left) / (br.width / SIZE));
    const r = Math.floor((y - br.top) / (br.height / SIZE));
    return inBounds(r, c) ? { r, c } : null;
  }

  function onPointerDown(e) {
    if (gameOver) {
      setFeedback('The game is over. Press "New Game" to play again.', false);
      return;
    }
    if (busy || !isHumanTurn()) return;
    const pos = cellFromEvent(e);
    if (!pos) return;
    e.preventDefault();
    const { r, c } = pos;

    // Mid multi-jump: only the jumping piece may be picked up.
    if (chainPiece) {
      if (r === chainPiece.r && c === chainPiece.c) beginDrag(r, c, e, true, false);
      else onCellClick(r, c);
      return;
    }

    const piece = board[r][c];
    if (piece && piece.player === turn) {
      const moves = legalMoves(board, turn).filter(m => m.from[0] === r && m.from[1] === c);
      if (moves.length === 0) { onCellClick(r, c); return; } // explains why it cannot move
      const wasSelected = Boolean(selected && selected.r === r && selected.c === c);
      selected = { r, c };
      setFeedback('Piece selected. Drag it onto a highlighted square — or click a square to move.', false);
      render();
      beginDrag(r, c, e, false, wasSelected);
      return;
    }

    onCellClick(r, c); // opponent piece or empty square: selection & rule feedback
  }

  function beginDrag(r, c, e, isChainStep, pendingDeselect) {
    drag = {
      r, c,
      chain: Boolean(isChainStep),
      pendingDeselect: Boolean(pendingDeselect),
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      ghost: null,
      srcEl: null,
      hover: null,
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
  }

  function onPointerMove(e) {
    if (!drag) return;
    if (!drag.moved) {
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < DRAG_THRESHOLD) return;
      drag.moved = true;
      startGhost();
    }
    if (drag.ghost) {
      const w = parseFloat(drag.ghost.style.width);
      const h = parseFloat(drag.ghost.style.height);
      drag.ghost.style.left = (e.clientX - w / 2) + 'px';
      drag.ghost.style.top = (e.clientY - h / 2) + 'px';
    }
    updateHover(e.clientX, e.clientY);
  }

  function startGhost() {
    const cellEl = boardEl.children[drag.r * SIZE + drag.c];
    const pieceEl = cellEl && cellEl.querySelector('.piece');
    if (!pieceEl) return;
    const rect = pieceEl.getBoundingClientRect();
    const ghost = pieceEl.cloneNode(true);
    ghost.classList.add('drag-ghost');
    ghost.style.left = rect.left + 'px';
    ghost.style.top = rect.top + 'px';
    ghost.style.width = rect.width + 'px';
    ghost.style.height = rect.height + 'px';
    document.body.appendChild(ghost);
    drag.ghost = ghost;
    drag.srcEl = pieceEl;
    pieceEl.classList.add('drag-source');
  }

  function updateHover(x, y) {
    const targets = legalMoves(board, turn).filter(m => m.from[0] === drag.r && m.from[1] === drag.c);
    const pos = cellFromPoint(x, y);
    const ok = Boolean(pos && targets.some(m => m.to[0] === pos.r && m.to[1] === pos.c));
    const el = pos ? boardEl.children[pos.r * SIZE + pos.c] : null;
    if (drag.hover && drag.hover !== el) drag.hover.classList.remove('hint-hover');
    drag.hover = ok ? el : null;
    if (ok) el.classList.add('hint-hover');
  }

  function endDragVisuals(d) {
    if (!d) return;
    if (d.ghost) d.ghost.remove();
    if (d.srcEl) d.srcEl.classList.remove('drag-source');
    if (d.hover) d.hover.classList.remove('hint-hover');
  }

  function detachDragListeners() {
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
  }

  function onPointerUp(e) {
    if (!drag) return;
    const d = drag;
    drag = null;
    detachDragListeners();
    endDragVisuals(d);

    // Plain click (never dragged): selection was already made on pointerdown;
    // only re-clicking the selected piece deselects it.
    if (!d.moved) {
      if (d.pendingDeselect) {
        selected = null;
        setFeedback(HINT_NO_SELECT, false);
        render();
      }
      return;
    }

    const pos = cellFromPoint(e.clientX, e.clientY);
    // Dropped outside the board or back on its own square: snap back silently.
    if (!pos || (pos.r === d.r && pos.c === d.c)) { render(); return; }

    const targets = legalMoves(board, turn).filter(m => m.from[0] === d.r && m.from[1] === d.c);
    const mv = targets.find(m => m.to[0] === pos.r && m.to[1] === pos.c);
    if (mv) {
      doPlayerMove(mv, d.chain);
    } else {
      onCellClick(pos.r, pos.c); // explain which rule the drop violated
    }
  }

  function onPointerCancel() {
    if (!drag) return;
    const d = drag;
    drag = null;
    detachDragListeners();
    endDragVisuals(d);
    render();
  }

  // ---------- Rendering ----------
  function render() {
    boardEl.innerHTML = '';
    const hints = new Set();

    if (chainPiece) {
      for (const m of pieceMoves(board, chainPiece.r, chainPiece.c).jumps) {
        hints.add(m.to[0] + ',' + m.to[1]);
      }
    } else if (selected) {
      for (const m of legalMoves(board, turn)) {
        if (m.from[0] === selected.r && m.from[1] === selected.c) {
          hints.add(m.to[0] + ',' + m.to[1]);
        }
      }
    }

    // When capturing is mandatory, mark every opponent piece that can be
    // jumped so it can glow rhythmically as a hint.
    const mustCapture = new Set();
    if (!gameOver && isHumanTurn()) {
      for (const m of legalMoves(board, turn)) {
        if (m.captured) mustCapture.add(m.captured[0] + ',' + m.captured[1]);
      }
    }

    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        const cell = document.createElement('div');
        cell.className = 'cell ' + (isDark(r, c) ? 'dark' : 'light');
        cell.dataset.r = r;
        cell.dataset.c = c;

        const p = board[r][c];
        if (p) {
          const pieceEl = document.createElement('div');
          pieceEl.className = 'piece ' + p.player + (p.king ? ' king' : '');
          if (p.player !== turn && mustCapture.has(r + ',' + c)) {
            pieceEl.classList.add('must-capture');
          }
          if (p.king) pieceEl.textContent = '\u265B'; // ♛ crown
          cell.appendChild(pieceEl);
        }
        if (selected && selected.r === r && selected.c === c) cell.classList.add('selected');
        if (hints.has(r + ',' + c)) cell.classList.add('hint');
        // Hide the real piece while its slide-in animation is playing.
        if (hiddenDest && hiddenDest[0] === r && hiddenDest[1] === c) {
          const movingPiece = cell.querySelector('.piece');
          if (movingPiece) movingPiece.style.visibility = 'hidden';
        }

        boardEl.appendChild(cell);
      }
    }

    renderCaptures(capturedPlayerEl, capturedByPlayer, 'black');
    renderCaptures(capturedCpuEl, capturedByCpu, 'red');

    // Two-player mode: green bar on the side of the board whose player
    // is to move (red starts at the bottom, black at the top).
    const barsOn = mode === 'twop' && !gameOver;
    if (turnBarTop) turnBarTop.classList.toggle('on', barsOn && turn === 'black');
    if (turnBarBottom) turnBarBottom.classList.toggle('on', barsOn && turn === 'red');

    if (pendingFx) {
      const fx = pendingFx;
      pendingFx = null;
      playCaptureFx(fx);
    }
  }

  // ---------- Move & capture animations ----------
  // Ghost pieces live on <body>, outside the board grid, so re-renders never
  // disturb them. Skipped entirely when Web Animations are unavailable
  // (e.g. headless test environments).
  function canAnimate() {
    return typeof document.body !== 'undefined' &&
      typeof Element !== 'undefined' &&
      typeof Element.prototype.animate === 'function';
  }

  function playCaptureFx(fx) {
    if (!canAnimate()) return;
    const cellAt = (r, c) => boardEl.children[r * SIZE + c];

    // 1. The moving piece slides from its old square to its new one.
    const destEl = cellAt(fx.to[0], fx.to[1]).querySelector('.piece');
    if (destEl) {
      const fromRect = cellAt(fx.from[0], fx.from[1]).getBoundingClientRect();
      const toRect = cellAt(fx.to[0], fx.to[1]).getBoundingClientRect();

      // Clone before hiding the real piece, so the ghost stays visible.
      const ghost = destEl.cloneNode(true);
      ghost.style.visibility = '';
      hiddenDest = [fx.to[0], fx.to[1]];
      destEl.style.visibility = 'hidden';
      ghost.classList.add('slide-ghost');
      ghost.style.left = fromRect.left + 'px';
      ghost.style.top = fromRect.top + 'px';
      ghost.style.width = fromRect.width + 'px';
      ghost.style.height = fromRect.height + 'px';
      document.body.appendChild(ghost);

      const dx = toRect.left - fromRect.left;
      const dy = toRect.top - fromRect.top;
      const anim = ghost.animate(
        [{ transform: 'translate(0, 0)' }, { transform: 'translate(' + dx + 'px, ' + dy + 'px)' }],
        { duration: MOVE_ANIM_MS, easing: 'ease-in-out' }
      );
      const finish = () => {
        ghost.remove();
        if (hiddenDest && hiddenDest[0] === fx.to[0] && hiddenDest[1] === fx.to[1]) hiddenDest = null;
        const el = cellAt(fx.to[0], fx.to[1]).querySelector('.piece');
        if (el) el.style.visibility = '';
      };
      anim.onfinish = finish;
      anim.oncancel = finish;
    }

    // 2. The captured piece wobbles, then pops out of existence.
    if (fx.captured && fx.captured.piece) {
      const capRect = cellAt(fx.captured.r, fx.captured.c).getBoundingClientRect();
      const g = document.createElement('div');
      g.className = 'piece ' + fx.captured.piece.player + (fx.captured.piece.king ? ' king' : '');
      if (fx.captured.piece.king) g.textContent = '♛';
      g.classList.add('captured-ghost');
      g.style.left = capRect.left + 'px';
      g.style.top = capRect.top + 'px';
      g.style.width = capRect.width + 'px';
      g.style.height = capRect.height + 'px';
      document.body.appendChild(g);

      const anim = g.animate([
        { transform: 'scale(1) rotate(0deg)', opacity: 1, offset: 0 },
        { transform: 'scale(1.25) rotate(-12deg)', opacity: 1, offset: 0.35 },
        { transform: 'scale(0) rotate(40deg)', opacity: 0, offset: 1 },
      ], { duration: CAPTURE_ANIM_MS, delay: Math.round(MOVE_ANIM_MS * 0.45), easing: 'ease-in', fill: 'backwards' });
      anim.onfinish = () => g.remove();
    }
  }

  function renderCaptures(el, count, color) {
    el.innerHTML = '';
    if (count === 0) {
      const none = document.createElement('span');
      none.className = 'none';
      none.textContent = 'none yet';
      el.appendChild(none);
      return;
    }
    for (let i = 0; i < count; i++) {
      const dot = document.createElement('span');
      dot.className = 'capture-dot ' + color;
      el.appendChild(dot);
    }
  }

  function updateStatus(winner) {
    statusEl.classList.remove('red', 'black', 'over');
    if (gameOver || winner) {
      statusEl.classList.add('over');
      statusEl.textContent = winner === 'red'
        ? (mode === 'twop' ? 'Red wins!' : 'You win!')
        : winner === 'black'
          ? (mode === 'twop' ? 'Black wins!' : 'Computer wins.')
          : 'Draw.';
      return;
    }
    if (mode === 'twop') {
      statusEl.classList.add(turn);
      statusEl.textContent = turn === 'red' ? "Red's turn" : "Black's turn";
    } else if (turn === 'red') {
      statusEl.classList.add('red');
      statusEl.textContent = 'Your turn (you are Red)';
    } else {
      statusEl.classList.add('black');
      statusEl.textContent = busy ? 'Computer is thinking…' : 'Computer’s turn';
    }
  }

  function setFeedback(message, isError) {
    feedbackEl.textContent = message;
    feedbackPanel.classList.toggle('error', Boolean(isError));
  }

  // ---------- Test hook (ignored during normal play) ----------
  if (typeof window !== 'undefined') {
    window.__checkers = {
      newGame,
      click: onCellClick,
      getBoard: () => board,
      getTurn: () => turn,
      getGameOver: () => gameOver,
      getChainPiece: () => chainPiece,
      getQuietPlies: () => quietPlies,
      setQuietPlies: (n) => { quietPlies = n; },
      getMode: () => mode,
      setMode,
      getCaptured: () => ({ byPlayer: capturedByPlayer, byCpu: capturedByCpu }),
      legalMoves,
      setBoard(b) {
        board = cloneBoard(b);
        turn = 'red';
        selected = null;
        chainPiece = null;
        gameOver = false;
        busy = false;
        render();
      },
    };
  }

  // ---------- Game mode ----------
  // 1P = vs computer, 2P = hotseat. The active mode's button is disabled
  // (greyed out); the other one switches and restarts the game.
  function setMode(next) {
    if (mode === next) return;
    mode = next;
    // Grey out the inactive button (it stays clickable to switch back).
    mode1pBtn.classList.toggle('dim', mode !== 'computer');
    mode2pBtn.classList.toggle('dim', mode !== 'twop');
    mode1pBtn.setAttribute('aria-pressed', String(mode === 'computer'));
    mode2pBtn.setAttribute('aria-pressed', String(mode === 'twop'));
    // Difficulty only matters against the computer.
    difficultyEl.disabled = mode === 'twop';
    updateCaptureLabels();
    newGame();
  }

  // ---------- Fit the board to the window ----------
  // The board is a square whose side (--bs) is the largest value that fits
  // the board column (width and height). The info panels live in the sidebar,
  // so they never compete with the board for vertical space.
  const togglePanelsBtn = document.getElementById('togglePanels');
  const rulesPanel = document.getElementById('rulesPanel');
  const statusPanel = document.getElementById('statusPanel');
  const feedbackPanelBox = document.getElementById('feedbackPanel');
  const asideEl = document.querySelector('aside');
  const mainEl = document.querySelector('main');
  const controlsRow = document.querySelector('.controls');
  let panelsHidden = false;

  function fitBoard() {
    if (!mainEl) return;
    const cs = typeof getComputedStyle === 'function' ? getComputedStyle(mainEl) : null;
    const px = (v) => parseFloat(v) || 0;
    const innerW = mainEl.clientWidth - px(cs && cs.paddingLeft) - px(cs && cs.paddingRight);
    const innerH = mainEl.clientHeight - px(cs && cs.paddingTop) - px(cs && cs.paddingBottom);
    const stacked = typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 860px)').matches;

    let size;
    if (stacked) {
      size = innerW;
    } else {
      // Desktop: board shares row 2 with the sidebar track; subtract the
      // sidebar width (when visible) horizontally and the control row vertically.
      const rowGap = px(cs && cs.rowGap);
      const colGap = px(cs && cs.columnGap);
      const asideW = panelsHidden ? 0
        : (typeof getComputedStyle === 'function'
          ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--aside-w')) || 330
          : 330);
      const controlsH = controlsRow ? controlsRow.offsetHeight + rowGap : 0;
      // The board frame reserves a small gutter for the turn bars.
      const frame = document.querySelector('.board-frame');
      const framePad = frame && typeof getComputedStyle === 'function'
        ? (parseFloat(getComputedStyle(frame).paddingTop) + parseFloat(getComputedStyle(frame).paddingBottom)) || 0
        : 0;
      size = Math.min(innerW - asideW - colGap, innerH - controlsH - framePad);
    }
    const clamped = Math.max(220, Math.floor(size));
    const rootStyle = document.documentElement && document.documentElement.style;
    if (rootStyle) rootStyle.setProperty('--bs', clamped + 'px');
  }

  // ---------- Wire up ----------
  boardEl.addEventListener('pointerdown', onPointerDown);
  newGameBtn.addEventListener('click', newGame);
  difficultyEl.addEventListener('change', () => {
    setFeedback('Difficulty set. It applies to the computer’s next move.', false);
  });
  mode1pBtn.addEventListener('click', () => setMode('computer'));
  mode2pBtn.addEventListener('click', () => setMode('twop'));
  togglePanelsBtn.addEventListener('click', () => {
    panelsHidden = !panelsHidden;
    for (const box of [rulesPanel, statusPanel, feedbackPanelBox]) {
      box.hidden = panelsHidden;
    }
    // Collapse the whole sidebar track so the board can use its width too.
    if (asideEl) asideEl.hidden = panelsHidden;
    if (mainEl) mainEl.classList.toggle('panels-hidden', panelsHidden);
    togglePanelsBtn.textContent = panelsHidden ? 'Show Rules' : 'Hide Rules';
    togglePanelsBtn.setAttribute('aria-expanded', String(!panelsHidden));
    fitBoard();
  });
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('resize', fitBoard);
  }
  if (typeof ResizeObserver !== 'undefined' && mainEl) {
    new ResizeObserver(() => fitBoard()).observe(mainEl);
  }

  fitBoard();
  newGame();
})();

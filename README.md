# Sudoku Together

Classic Sudoku with a real-time **co-op mode**: you and your friends solve the same board at once.

**Play it live: https://sudoku.kreesh.me**

## Run it

```
npm install
npm start
```

Open http://localhost:3000.

## Features

**Classic game**
- 6 difficulties (Easy → Extreme), every puzzle has exactly one solution
- Mistakes counter (3 strikes = game over, with a "second chance")
- Score: points per correct number, bonus for completing a row, column or box
- Timer with pause (the board hides while paused)
- Notes (pencil marks), auto-cleared when a number is placed in the same row/col/box
- Undo, Erase, 3 Hints
- Row/column/box and same-number highlighting, red conflicts
- Number pad shows how many of each digit are left
- Solo progress is saved in the browser
- Keyboard: arrows · 1–9 · Backspace · N (notes) · H (hint) · Ctrl+Z (undo) · P (pause)

**Co-op**
- "Play with a friend" → create a room → copy the invite link
- Shared board, timer, score, hints and mistakes (up to 4 players)
- Each player's numbers appear in their own color
- You see where your friend's cursor is (colored outline + initial)
- Undo only undoes *your own* moves
- Room chat with quick reactions
- Refreshing or a dropped connection rejoins automatically

## Playing with a friend on another device

- **Same Wi-Fi:** find your PC's local IP (`ipconfig`) and have your friend open `http://<that-ip>:3000`.
  Windows Firewall may ask to allow Node — allow it on private networks.
- **Over the internet:** either deploy it (Render, Railway, Fly.io — any host that runs `npm start` and supports
  WebSockets), or expose your local server with a tunnel such as `cloudflared tunnel --url http://localhost:3000`.

## Files

- `server.js` — static file server + WebSocket rooms (server holds the solution and validates moves)
- `public/sudoku.js` — shared engine: generator, solver, game rules (used by browser and server)
- `public/app.js` — UI and networking
- `public/index.html`, `public/style.css` — page and styles

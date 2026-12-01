# UNO Online

Real-time multiplayer UNO (2–10 players). Node.js + Express + Socket.IO, server-authoritative; the browser is a thin client (vanilla JS, no build step).

## Run locally
```
npm install
npm start          # http://localhost:3000
```
Open two or more browser windows (use a private window for each extra player), click **Create room**, then open the invite link in the others.

## Deploy so friends can join (pick one)
**Render (free, easiest)**
1. Push this folder to a GitHub repo.
2. render.com → New → Blueprint (or Web Service) → select the repo. `render.yaml` is already set up.
3. Share the `https://<your-app>.onrender.com` URL. Free instances sleep after ~15 min idle and drop in-memory rooms on restart.

**Railway / Fly.io / any Docker host**: deploy the included `Dockerfile`; the app reads `PORT`. WebSockets must be allowed (they are by default on all of these).

## Rules implemented
108-card deck, 7 cards each, number start card, clockwise play, Skip / Reverse (acts as Skip with 2 players) / Draw Two / Wild / Wild Draw Four (only legal when you hold no card of the current colour), draw-one-then-play-or-pass, UNO call (pre-call when you hold 2 cards on your turn, or press UNO right after reaching 1 card) and catching (+2 cards) until the next player acts. No stacking.

## Notes
- State is in memory: restarting the server ends all rooms. Refreshing a browser reconnects automatically (session token in localStorage).
- A disconnected player's turn is auto-played (draw/pass) after 20 s; lobby players who stay offline 15 s are removed.

# Car Soccer Online (Multiplayer)

This project is a working multiplayer prototype: cars play soccer with left/right goals, 1v1 / 2v2 / 3v3, 5-minute match, and overtime sudden-death.

## Folder structure
- `server.js`, `package.json` -> backend (Node + Socket.IO) for Render
- `public/` -> frontend static site for Netlify

## Run locally
```bash
npm install
npm start
```
Open http://localhost:3000

## Deploy
### Render (backend)
- Create a Render **Web Service** from this repo
- Build command: `npm install`
- Start command: `node server.js`

### Netlify (frontend)
- Deploy the `public/` folder as a static site
- In the game menu, set **Server URL** to your Render URL (example: `https://your-service.onrender.com`) and press **Save**

## Controls
- Desktop: WASD/Arrow keys to drive, Space to BOOST
- Mobile: left joystick to drive, BOOST button on right

## Notes
- Server is authoritative (clients only send inputs).
- If tied at 0:00, overtime starts and first goal wins.

# TREASURE GRID — Geocaching Treasure Platform

A Matrix-inspired cyber aesthetic web application for placing and discovering treasure signals on a 3D digital globe. Players use GPS to capture signals when they reach real-world locations.

## Tech Stack

- **Backend:** Node.js, Express.js
- **Frontend:** Vanilla HTML, CSS, JavaScript
- **3D Globe:** Globe.gl, Three.js
- **Geolocation:** Browser Geolocation API
- **Storage:** JSON file (MVP)
- **Deployment:** Heroku-ready

## Features

- **3D Cyber Globe** — Rotatable, zoomable Earth with wireframe grid style
- **Signal Markers** — Glowing green pulses (undiscovered → nearby → found)
- **Player GPS** — Real-time position with radar ring effect
- **Signal Capture** — Within 20m (or custom radius) triggers "SIGNAL CAPTURED"
- **Create Signals** — Add new treasure caches with lat, lng, clue, radius
- **Terminal HUD** — System status, signal count, player position
- **Radar Scan Effect** — Horizontal scanline animation

## Run Locally

```bash
cd treasure-globe-app
npm install
npm start
```

Open http://localhost:3000

## Deploy to Heroku

1. **Install Heroku CLI** and log in:
   ```bash
   heroku login
   ```

2. **Create app** (from `treasure-globe-app` directory):
   ```bash
   heroku create your-app-name
   ```

3. **Deploy**:
   ```bash
   git init
   git add .
   git commit -m "Initial treasure grid deployment"
   git push heroku main
   ```

4. **Set Node engine** (already in package.json):
   - `"node": ">=18.x"` in `engines`

5. **Open app**:
   ```bash
   heroku open
   ```

## API Endpoints

| Method | Path     | Description                  |
|--------|----------|------------------------------|
| GET    | /signals | List all signals             |
| POST   | /signals | Create signal (lat, lng, clue, radius) |
| POST   | /verify  | Check if player is in range (lat, lng) |

### Create Signal (POST /signals)

```json
{
  "latitude": 40.7128,
  "longitude": -74.0060,
  "clue": "Hidden near the old oak tree",
  "radius": 20
}
```

### Verify Position (POST /verify)

```json
// Request
{ "latitude": 40.7128, "longitude": -74.0060 }

// Response (found)
{ "found": true, "signalId": "sig_xxx", "distance": 15, "clue": "..." }

// Response (not found)
{ "found": false, "nearestDistance": 150 }
```

## Project Structure

```
treasure-globe-app/
├── server/
│   ├── server.js    # Express API
│   └── signals.json # Data store
├── public/
│   ├── index.html   # Main page
│   ├── globe.js     # Globe logic & game
│   └── styles.css   # Cyber styling
├── package.json
├── Procfile         # Heroku
└── README.md
```

## License

MIT

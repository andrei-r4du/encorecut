# Live Concerts — LEGO module

Live local & international concerts as planets orbiting the Sonic Star, watchable inside the app,
plus fan **POV lives** from the crowd with an automatic **🔥 HOTTEST POV**.

## What it adds

| Where | What |
|---|---|
| 3D Solar System | Up to **3 live-concert planets** in the gaps between the core orbits. With more concerts live, one slot swaps every 6 s (shrink out → pop in). Tap one → concert viewer. |
| Bottom-left | **Live Concerts** button (overview only) → `/live` page with every concert, the ones in orbit marked *In orbit*. |
| Concert viewer | Official feed (YouTube live / demo clip) + crowd POVs. **Go live here** and **Event ↗** — that's it. |
| Go Live | Full-screen camera broadcaster (~5 fps JPEG relay, adaptive quality, wake lock). Sound never leaves the phone; the mic is only a level meter. |
| HOTTEST POV | Server ranks POVs of a concert by GPS distance to the stage (fixes ≤ 120 m accuracy), falling back to crowd loudness. Crowned only with a clear lead, so it shows up *sometimes*. |

## Sources (all optional)

```
TICKETMASTER_API_KEY=   # concerts that started in the last 4 h, local + worldwide, venue GPS
YOUTUBE_API_KEY=        # music streams live right now, embeddable (cached 15 min for quota)
LIVE_CONCERTS_HOME_COUNTRY=RO
LIVE_CONCERTS_DEMO=auto # auto | on | off — demo feeds from data/stage-timetable.json
```

With zero keys the module shows the demo festival feeds (clearly labelled *Demo Feed*) and every
fan POV live started in the app.

## Phones

Watching works everywhere. **Going live needs HTTPS** on phones (browsers only allow the camera on
secure pages). Locally: `npx cloudflared tunnel --url http://localhost:3000` and open the https link.

## Notes

- POV relay is in-memory (`globalThis`), built for the project's single `next start` server.
  For multiple instances / serverless, move `server/pov-hub.ts` to a shared broker.
- API: `src/modules/live-concerts/server/router.ts` (one catch-all route).

## LEGO install / remove

```
node src/modules/lego/install.mjs             # attach (safe to repeat)
node src/modules/lego/install.mjs --check     # dry run
node src/modules/lego/install.mjs --uninstall # detach, core back to stock
```

See `src/modules/lego/README.md`.

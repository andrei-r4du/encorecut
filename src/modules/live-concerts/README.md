# Live Concerts — LEGO module

Live local & international concerts as planets orbiting the Sonic Star, watchable inside the app,
plus fan **POV lives** from the crowd with an automatic **🔥 HOTTEST POV**.

## What it adds

| Where | What |
|---|---|
| 3D Solar System | Up to **3 live-concert planets** in the gaps between the core orbits. With more concerts live, one slot swaps every 6 s (shrink out → pop in). Tap one → concert viewer. |
| Bottom-left | **Live Concerts** button (overview only) → `/live` page with every concert, the ones in orbit marked *In orbit*, plus **Go live** (broadcast your POV) and **Watch**. |
| Concert pop-up | A picture of the live (cover photo, or generic stage artwork when there's none), **Watch lives** (in-app live browser) and **Event ↗** (the original event / stream page). A gold **🔥 Hottest POV** button pops in only while a hottest POV is crowned and opens straight on it. |
| `/live/watch` | Full-screen live browser: lives auto-scroll (one every 6 s, pausable, swipe to browse) until you pick one and **Enter live**. Inside: stage feed + crowd POVs, with the gold **🔥 Hottest POV** button at the bottom whenever one is crowned. `?c=<id>` starts on a concert, `&pov=<povId>` opens it on that POV. |
| Go Live | Full-screen camera broadcaster (~5 fps JPEG relay, adaptive quality, wake lock). Sound never leaves the phone; the mic is only a level meter. |
| HOTTEST POV | Server ranks POVs of a concert by GPS distance to the stage (fixes ≤ 120 m accuracy), falling back to crowd loudness. Crowned only with a clear lead, so it shows up *sometimes*. |

## Sources (all optional)

```
TICKETMASTER_API_KEY=   # concerts that started in the last 4 h, local + worldwide, venue GPS
YOUTUBE_API_KEY=        # music streams live right now, embeddable (cached 15 min for quota)
LIVE_CONCERTS_HOME_COUNTRY=RO
LIVE_CONCERTS_DEMO=auto # auto | on | off — demo feeds from data/stage-timetable.json
LIVE_CONCERTS_RECORDINGS=on # on | off — real concerts from data/live-recordings.json
```

`data/live-recordings.json` lists real concerts by real artists (The Motans, INNA, Lil Uzi Vert,
Swae Lee…) with their YouTube video id, venue, city and stage GPS. They play in-app through the
YouTube embed and are always labelled **Recorded live · <year>** (planets show `REC`), never
"Live now". Add a concert by appending an entry; the demo festival feeds now only appear when
no real concert or recording is available (or with `LIVE_CONCERTS_DEMO=on`).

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

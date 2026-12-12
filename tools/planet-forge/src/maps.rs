use crate::blueprint::{
    ConnectionConfig, Importance, MultiverseBlueprint, UniverseConfig,
};
use crate::export::{KtxTool, PlanetExportReport};
use crate::math::SplitMix64;
use serde::Serialize;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

// Strict OB-Van / EncoreCut SVG star-chart palette
const BG_OBSIDIAN: &str = "#07070A";
const INK_WHITE: &str = "#F7F7F2";
const ACCENT_CYAN: &str = "#00E5FF";
const ACCENT_VOLT: &str = "#D9FF00";
const ACCENT_PYRO: &str = "#FF4D1C";

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn importance_color(imp: Importance) -> &'static str {
    match imp {
        Importance::Primary => ACCENT_VOLT,
        Importance::Secondary => ACCENT_CYAN,
        Importance::Utility => ACCENT_PYRO,
    }
}

/// Generate a crisp deterministic top-down orbital star-chart SVG for one universe.
pub fn write_universe_map_svg(
    universe: &UniverseConfig,
    connections: &[ConnectionConfig],
    out_root: &Path,
) -> Result<u64, String> {
    let dir = out_root.join(&universe.id);
    fs::create_dir_all(&dir).map_err(|e| format!("Failed creating {}: {}", dir.display(), e))?;
    let path = dir.join("map.svg");

    let w = 1200.0;
    let h = 900.0;
    let cx = 600.0;
    let cy = 468.0;
    let max_orbit = universe
        .planets
        .iter()
        .map(|p| p.orbit_radius)
        .fold(10.0_f64, f64::max);
    let scale = 345.0 / max_orbit;

    let mut svg = String::with_capacity(24_000);
    svg.push_str(&format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">
  <defs>
    <radialGradient id="starGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="{INK_WHITE}" stop-opacity="1"/>
      <stop offset="32%" stop-color="{ACCENT_VOLT}" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="{BG_OBSIDIAN}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="bgVignette" cx="50%" cy="52%" r="62%">
      <stop offset="0%" stop-color="#11131A"/>
      <stop offset="100%" stop-color="{BG_OBSIDIAN}"/>
    </radialGradient>
  </defs>
  <rect width="{w}" height="{h}" fill="url(#bgVignette)"/>
"##
    ));

    // Deterministic background star ticks & polar calibration grid
    let mut rng = SplitMix64::new(universe.seed ^ 0x57A8_19C3);
    svg.push_str("  <g id=\"starfield\">\n");
    for _ in 0..140 {
        let sx = rng.range(24.0, w - 24.0);
        let sy = rng.range(76.0, h - 56.0);
        let sr = rng.range(0.55, 1.5);
        let op = rng.range(0.14, 0.55);
        svg.push_str(&format!(
            "    <circle cx=\"{sx:.1}\" cy=\"{sy:.1}\" r=\"{sr:.2}\" fill=\"{INK_WHITE}\" fill-opacity=\"{op:.2}\"/>\n"
        ));
    }
    svg.push_str("  </g>\n");

    // Technical radar crosshairs & outer degree compass ring
    svg.push_str(&format!(
        r##"  <g id="calibration" stroke="{INK_WHITE}" stroke-opacity="0.10" fill="none">
    <line x1="80" y1="{cy}" x2="1120" y2="{cy}" stroke-dasharray="4 6"/>
    <line x1="{cx}" y1="90" x2="{cx}" y2="835" stroke-dasharray="4 6"/>
    <circle cx="{cx}" cy="{cy}" r="375" stroke-opacity="0.14"/>
  </g>
"##
    ));

    // Degree tick marks every 15 degrees
    svg.push_str("  <g id=\"degree-ticks\">\n");
    for deg in (0..360).step_by(15) {
        let rad = (deg as f64).to_radians();
        let major = deg % 45 == 0;
        let r0 = if major { 366.0 } else { 371.0 };
        let r1 = 378.0;
        let x0 = cx + rad.cos() * r0;
        let y0 = cy + rad.sin() * r0;
        let x1 = cx + rad.cos() * r1;
        let y1 = cy + rad.sin() * r1;
        let op = if major { "0.38" } else { "0.16" };
        svg.push_str(&format!(
            "    <line x1=\"{x0:.1}\" y1=\"{y0:.1}\" x2=\"{x1:.1}\" y2=\"{y1:.1}\" stroke=\"{INK_WHITE}\" stroke-opacity=\"{op}\" stroke-width=\"1\"/>\n"
        ));
        if major {
            let tx = cx + rad.cos() * 394.0;
            let ty = cy + rad.sin() * 394.0 + 3.5;
            svg.push_str(&format!(
                "    <text x=\"{tx:.1}\" y=\"{ty:.1}\" fill=\"{INK_WHITE}\" fill-opacity=\"0.42\" font-family=\"monospace\" font-size=\"10\" text-anchor=\"middle\">{deg:03}°</text>\n"
            ));
        }
    }
    svg.push_str("  </g>\n");

    // Central star
    svg.push_str(&format!(
        r##"  <g id="central-star">
    <circle cx="{cx}" cy="{cy}" r="42" fill="url(#starGlow)"/>
    <circle cx="{cx}" cy="{cy}" r="11" fill="{INK_WHITE}"/>
    <circle cx="{cx}" cy="{cy}" r="17" fill="none" stroke="{ACCENT_VOLT}" stroke-opacity="0.6" stroke-width="1.2"/>
    <text x="{cx}" y="{y_lbl}" fill="{INK_WHITE}" fill-opacity="0.72" font-family="monospace" font-size="10" text-anchor="middle" letter-spacing="1.5">SOL // {uid}</text>
  </g>
"##,
        y_lbl = cy + 31.0,
        uid = xml_escape(&universe.id.to_uppercase())
    ));

    // Orbit tracks + Planets + Moons
    for (idx, p) in universe.planets.iter().enumerate() {
        let r_orb = p.orbit_radius * scale;
        let ang = p.orbit_angle.to_radians();
        let px = cx + ang.cos() * r_orb;
        let py = cy + ang.sin() * r_orb;
        let p_rad = (9.0 + p.radius_scale * 7.5).clamp(11.0, 21.0);
        let col = importance_color(p.importance);

        // Orbit circle
        let dash = match p.importance {
            Importance::Primary => "none",
            Importance::Secondary => "6 4",
            Importance::Utility => "2 5",
        };
        svg.push_str(&format!(
            "  <g id=\"planet-{pid}\">\n    <circle cx=\"{cx:.1}\" cy=\"{cy:.1}\" r=\"{r_orb:.1}\" fill=\"none\" stroke=\"{col}\" stroke-opacity=\"0.24\" stroke-width=\"1.1\" stroke-dasharray=\"{dash}\"/>\n",
            pid = xml_escape(&p.id)
        ));

        // Optional planetary ring silhouette
        if p.has_rings {
            let rx = p_rad * 1.95;
            let ry = p_rad * 0.62;
            svg.push_str(&format!(
                "    <ellipse cx=\"{px:.1}\" cy=\"{py:.1}\" rx=\"{rx:.1}\" ry=\"{ry:.1}\" transform=\"rotate({tilt:.1} {px:.1} {py:.1})\" fill=\"none\" stroke=\"{INK_WHITE}\" stroke-opacity=\"0.78\" stroke-width=\"2.2\"/>\n    <ellipse cx=\"{px:.1}\" cy=\"{py:.1}\" rx=\"{rx2:.1}\" ry=\"{ry2:.1}\" transform=\"rotate({tilt:.1} {px:.1} {py:.1})\" fill=\"none\" stroke=\"{col}\" stroke-opacity=\"0.55\" stroke-width=\"1.1\"/>\n",
                rx2 = rx * 1.18,
                ry2 = ry * 1.18,
                tilt = p.axial_tilt
            ));
        }

        // Moons orbital ring & dots
        for (mi, m) in p.moons.iter().enumerate() {
            let mr = p_rad + 10.0 + (mi as f64) * 5.5;
            let ma = m.orbit_angle.to_radians();
            let mx = px + ma.cos() * mr;
            let my = py + ma.sin() * mr;
            svg.push_str(&format!(
                "    <circle cx=\"{px:.1}\" cy=\"{py:.1}\" r=\"{mr:.1}\" fill=\"none\" stroke=\"{INK_WHITE}\" stroke-opacity=\"0.12\" stroke-width=\"0.7\"/>\n    <circle cx=\"{mx:.1}\" cy=\"{my:.1}\" r=\"2.4\" fill=\"{INK_WHITE}\" fill-opacity=\"0.88\"/>\n"
            ));
        }

        // Planet core node
        svg.push_str(&format!(
            "    <circle cx=\"{px:.1}\" cy=\"{py:.1}\" r=\"{p_rad:.1}\" fill=\"{BG_OBSIDIAN}\" stroke=\"{col}\" stroke-width=\"2.2\"/>\n    <circle cx=\"{px:.1}\" cy=\"{py:.1}\" r=\"{inner:.1}\" fill=\"{col}\" fill-opacity=\"0.85\"/>\n",
            inner = p_rad * 0.45
        ));

        // Callout leader & telemetry label
        let right_side = px >= cx;
        let lx = if right_side { px + p_rad + 14.0 } else { px - p_rad - 14.0 };
        let ly = py - p_rad * 0.55;
        let anchor = if right_side { "start" } else { "end" };
        let tx = if right_side { lx + 6.0 } else { lx - 6.0 };

        svg.push_str(&format!(
            "    <polyline points=\"{px:.1},{py:.1} {lx:.1},{ly:.1}\" fill=\"none\" stroke=\"{col}\" stroke-opacity=\"0.65\" stroke-width=\"1\"/>\n"
        ));
        svg.push_str(&format!(
            "    <text x=\"{tx:.1}\" y=\"{ty1:.1}\" fill=\"{INK_WHITE}\" font-family=\"monospace\" font-size=\"12\" font-weight=\"bold\" text-anchor=\"{anchor}\">[{num:02}] {name}</text>\n    <text x=\"{tx:.1}\" y=\"{ty2:.1}\" fill=\"{col}\" font-family=\"monospace\" font-size=\"9.5\" text-anchor=\"{anchor}\">{cls} · {mode} · {moons} MOONS</text>\n    <text x=\"{tx:.1}\" y=\"{ty3:.1}\" fill=\"{INK_WHITE}\" fill-opacity=\"0.55\" font-family=\"monospace\" font-size=\"9\" text-anchor=\"{anchor}\">{route}</text>\n",
            ty1 = ly - 2.0,
            ty2 = ly + 11.0,
            ty3 = ly + 23.0,
            num = idx + 1,
            name = xml_escape(&p.name),
            cls = p.body_class.as_str().to_uppercase(),
            mode = p.style_mode.as_str().to_uppercase(),
            moons = p.moons.len(),
            route = xml_escape(&p.route),
        ));

        // Outbound warp gate tag if connected to another universe
        for conn in connections {
            let target = if conn.from_universe == universe.id && conn.from_planet == p.id {
                Some(&conn.to_universe)
            } else if conn.bidirectional && conn.to_universe == universe.id && conn.to_planet == p.id {
                Some(&conn.from_universe)
            } else {
                None
            };
            if let Some(dest_u) = target {
                svg.push_str(&format!(
                    "    <text x=\"{tx:.1}\" y=\"{ty4:.1}\" fill=\"{ACCENT_CYAN}\" font-family=\"monospace\" font-size=\"9\" font-weight=\"bold\" text-anchor=\"{anchor}\">WARP GATE -&gt; {dest}</text>\n",
                    ty4 = ly + 35.0,
                    dest = xml_escape(&dest_u.to_uppercase())
                ));
            }
        }

        svg.push_str("  </g>\n");
    }

    // Header HUD & Footer Legend
    svg.push_str(&format!(
        r##"  <g id="hud-header">
    <rect x="28" y="22" width="1144" height="44" fill="{BG_OBSIDIAN}" fill-opacity="0.86" stroke="{INK_WHITE}" stroke-opacity="0.18"/>
    <rect x="28" y="22" width="5" height="44" fill="{ACCENT_VOLT}"/>
    <text x="48" y="42" fill="{INK_WHITE}" font-family="monospace" font-size="16" font-weight="bold" letter-spacing="2">UNIVERSE // {uname}</text>
    <text x="48" y="57" fill="{INK_WHITE}" fill-opacity="0.62" font-family="monospace" font-size="10.5">{sub}</text>
    <text x="1154" y="42" fill="{ACCENT_CYAN}" font-family="monospace" font-size="11" font-weight="bold" text-anchor="end">SEED {seed} · {pcount} WORLDS</text>
    <text x="1154" y="57" fill="{INK_WHITE}" fill-opacity="0.55" font-family="monospace" font-size="10" text-anchor="end">ROLE: {role}</text>
  </g>
  <g id="hud-legend" font-family="monospace" font-size="10">
    <rect x="28" y="846" width="1144" height="32" fill="{BG_OBSIDIAN}" fill-opacity="0.86" stroke="{INK_WHITE}" stroke-opacity="0.15"/>
    <circle cx="52" cy="862" r="4.5" fill="{ACCENT_VOLT}"/>
    <text x="64" y="866" fill="{INK_WHITE}">PRIMARY HERO</text>
    <circle cx="192" cy="862" r="4.5" fill="{ACCENT_CYAN}"/>
    <text x="204" y="866" fill="{INK_WHITE}">SECONDARY WORLD</text>
    <circle cx="356" cy="862" r="4.5" fill="{ACCENT_PYRO}"/>
    <text x="368" y="866" fill="{INK_WHITE}">UTILITY / OPS</text>
    <text x="1154" y="866" fill="{INK_WHITE}" fill-opacity="0.52" text-anchor="end">ENCORECUT PLANET-FORGE // ORBITAL TELEMETRY CHART</text>
  </g>
</svg>
"##,
        uname = xml_escape(&universe.name),
        sub = xml_escape(&universe.subtitle),
        seed = universe.seed,
        pcount = universe.planets.len(),
        role = xml_escape(&universe.role.to_uppercase()),
    ));

    fs::write(&path, &svg).map_err(|e| format!("Failed writing {}: {}", path.display(), e))?;
    Ok(svg.len() as u64)
}

/// Generate the connected multiverse constellation star-chart (`multiverse-map.svg`)
pub fn write_multiverse_map_svg(
    blueprint: &MultiverseBlueprint,
    out_root: &Path,
) -> Result<u64, String> {
    fs::create_dir_all(out_root)
        .map_err(|e| format!("Failed creating {}: {}", out_root.display(), e))?;
    let path = out_root.join("multiverse-map.svg");

    let w = 1400.0;
    let h = 900.0;

    // Normalize universe positions cleanly inside the chart area
    let min_x = blueprint
        .universes
        .iter()
        .map(|u| u.position.x)
        .fold(f64::INFINITY, f64::min);
    let max_x = blueprint
        .universes
        .iter()
        .map(|u| u.position.x)
        .fold(f64::NEG_INFINITY, f64::max);
    let min_y = blueprint
        .universes
        .iter()
        .map(|u| u.position.y)
        .fold(f64::INFINITY, f64::min);
    let max_y = blueprint
        .universes
        .iter()
        .map(|u| u.position.y)
        .fold(f64::NEG_INFINITY, f64::max);

    let span_x = (max_x - min_x).max(1.0);
    let span_y = (max_y - min_y).max(1.0);

    let mut coords: BTreeMap<String, (f64, f64)> = BTreeMap::new();
    for u in &blueprint.universes {
        let nx = if (max_x - min_x).abs() < 1e-6 {
            0.5
        } else {
            (u.position.x - min_x) / span_x
        };
        let ny = if (max_y - min_y).abs() < 1e-6 {
            0.5
        } else {
            (u.position.y - min_y) / span_y
        };
        let sx = 280.0 + nx * 840.0;
        let sy = 250.0 + (1.0 - ny) * 410.0;
        coords.insert(u.id.clone(), (sx, sy));
    }

    let mut svg = String::with_capacity(28_000);
    svg.push_str(&format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">
  <defs>
    <radialGradient id="mvBg" cx="50%" cy="50%" r="70%">
      <stop offset="0%" stop-color="#121520"/>
      <stop offset="100%" stop-color="{BG_OBSIDIAN}"/>
    </radialGradient>
    <radialGradient id="clusterHalo" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="{ACCENT_CYAN}" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="{BG_OBSIDIAN}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="{w}" height="{h}" fill="url(#mvBg)"/>
"##
    ));

    // Background grid & starfield
    svg.push_str(&format!(
        "  <g id=\"grid\" stroke=\"{INK_WHITE}\" stroke-opacity=\"0.05\" stroke-width=\"1\">\n"
    ));
    for gx in (100..1400).step_by(100) {
        svg.push_str(&format!("    <line x1=\"{gx}\" y1=\"80\" x2=\"{gx}\" y2=\"830\"/>\n"));
    }
    for gy in (100..900).step_by(100) {
        svg.push_str(&format!("    <line x1=\"40\" y1=\"{gy}\" x2=\"1360\" y2=\"{gy}\"/>\n"));
    }
    svg.push_str("  </g>\n");

    let mut rng = SplitMix64::new(0x7027_E4C0);
    svg.push_str("  <g id=\"stars\">\n");
    for _ in 0..190 {
        let sx = rng.range(36.0, w - 36.0);
        let sy = rng.range(84.0, h - 64.0);
        let sr = rng.range(0.5, 1.55);
        let op = rng.range(0.14, 0.56);
        svg.push_str(&format!(
            "    <circle cx=\"{sx:.1}\" cy=\"{sy:.1}\" r=\"{sr:.2}\" fill=\"{INK_WHITE}\" fill-opacity=\"{op:.2}\"/>\n"
        ));
    }
    svg.push_str("  </g>\n");

    // Warp / jump corridors between universes
    svg.push_str("  <g id=\"warp-corridors\">\n");
    for (ci, conn) in blueprint.connections.iter().enumerate() {
        let Some(&(x1, y1)) = coords.get(&conn.from_universe) else {
            continue;
        };
        let Some(&(x2, y2)) = coords.get(&conn.to_universe) else {
            continue;
        };
        let mx = (x1 + x2) * 0.5;
        let my = (y1 + y2) * 0.5;
        let dx = x2 - x1;
        let dy = y2 - y1;
        let dist = (dx * dx + dy * dy).sqrt().max(1.0);
        // Subtle outward curve for readable labels
        let bend = if ci % 2 == 0 { 42.0 } else { -42.0 };
        let cpx = mx - (dy / dist) * bend;
        let cpy = my + (dx / dist) * bend;
        let col = match ci % 3 {
            0 => ACCENT_CYAN,
            1 => ACCENT_VOLT,
            _ => ACCENT_PYRO,
        };
        svg.push_str(&format!(
            "    <path d=\"M {x1:.1} {y1:.1} Q {cpx:.1} {cpy:.1} {x2:.1} {y2:.1}\" fill=\"none\" stroke=\"{col}\" stroke-opacity=\"0.22\" stroke-width=\"7\"/>\n    <path d=\"M {x1:.1} {y1:.1} Q {cpx:.1} {cpy:.1} {x2:.1} {y2:.1}\" fill=\"none\" stroke=\"{col}\" stroke-opacity=\"0.92\" stroke-width=\"2\" stroke-dasharray=\"9 6\"/>\n"
        ));
        let lx = 0.25 * x1 + 0.5 * cpx + 0.25 * x2;
        let ly = 0.25 * y1 + 0.5 * cpy + 0.25 * y2;
        svg.push_str(&format!(
            "    <rect x=\"{rx:.1}\" y=\"{ry:.1}\" width=\"232\" height=\"22\" fill=\"{BG_OBSIDIAN}\" stroke=\"{col}\" stroke-opacity=\"0.7\" stroke-width=\"1\"/>\n    <text x=\"{lx:.1}\" y=\"{ty:.1}\" fill=\"{col}\" font-family=\"monospace\" font-size=\"10\" font-weight=\"bold\" text-anchor=\"middle\">{lbl}</text>\n",
            rx = lx - 116.0,
            ry = ly - 11.0,
            ty = ly + 3.5,
            lbl = xml_escape(&conn.label),
        ));
    }
    svg.push_str("  </g>\n");

    // Universe constellation clusters
    for (ui, u) in blueprint.universes.iter().enumerate() {
        let &(ux, uy) = coords.get(&u.id).unwrap();
        let accent = match ui % 3 {
            0 => ACCENT_VOLT,
            1 => ACCENT_CYAN,
            _ => ACCENT_PYRO,
        };
        let max_o = u
            .planets
            .iter()
            .map(|p| p.orbit_radius)
            .fold(10.0_f64, f64::max);
        let mini_scale = 115.0 / max_o;

        svg.push_str(&format!("  <g id=\"universe-{uid}\">\n", uid = xml_escape(&u.id)));
        svg.push_str(&format!(
            "    <circle cx=\"{ux:.1}\" cy=\"{uy:.1}\" r=\"142\" fill=\"url(#clusterHalo)\"/>\n    <circle cx=\"{ux:.1}\" cy=\"{uy:.1}\" r=\"132\" fill=\"none\" stroke=\"{accent}\" stroke-opacity=\"0.38\" stroke-width=\"1.4\" stroke-dasharray=\"5 5\"/>\n    <circle cx=\"{ux:.1}\" cy=\"{uy:.1}\" r=\"7.5\" fill=\"{INK_WHITE}\"/>\n"
        ));

        for p in &u.planets {
            let r = p.orbit_radius * mini_scale;
            let a = p.orbit_angle.to_radians();
            let px = ux + a.cos() * r;
            let py = uy + a.sin() * r;
            let pcol = importance_color(p.importance);
            let pr = (4.0 + p.radius_scale * 2.8).clamp(4.5, 8.5);
            svg.push_str(&format!(
                "    <circle cx=\"{ux:.1}\" cy=\"{uy:.1}\" r=\"{r:.1}\" fill=\"none\" stroke=\"{INK_WHITE}\" stroke-opacity=\"0.14\" stroke-width=\"0.9\"/>\n"
            ));
            if p.has_rings {
                svg.push_str(&format!(
                    "    <ellipse cx=\"{px:.1}\" cy=\"{py:.1}\" rx=\"{rx:.1}\" ry=\"{ry:.1}\" transform=\"rotate({tilt:.1} {px:.1} {py:.1})\" fill=\"none\" stroke=\"{INK_WHITE}\" stroke-opacity=\"0.78\" stroke-width=\"1.3\"/>\n",
                    rx = pr * 1.9,
                    ry = pr * 0.65,
                    tilt = p.axial_tilt
                ));
            }
            svg.push_str(&format!(
                "    <circle cx=\"{px:.1}\" cy=\"{py:.1}\" r=\"{pr:.1}\" fill=\"{BG_OBSIDIAN}\" stroke=\"{pcol}\" stroke-width=\"1.8\"/>\n    <circle cx=\"{px:.1}\" cy=\"{py:.1}\" r=\"{ir:.1}\" fill=\"{pcol}\"/>\n",
                ir = pr * 0.45
            ));
        }

        // Universe nameplate underneath cluster
        let card_y = uy + 144.0;
        svg.push_str(&format!(
            "    <rect x=\"{cx0:.1}\" y=\"{card_y:.1}\" width=\"256\" height=\"52\" fill=\"{BG_OBSIDIAN}\" fill-opacity=\"0.92\" stroke=\"{accent}\" stroke-width=\"1.2\"/>\n    <text x=\"{ux:.1}\" y=\"{t1:.1}\" fill=\"{INK_WHITE}\" font-family=\"monospace\" font-size=\"13\" font-weight=\"bold\" text-anchor=\"middle\">{name}</text>\n    <text x=\"{ux:.1}\" y=\"{t2:.1}\" fill=\"{accent}\" font-family=\"monospace\" font-size=\"9.5\" text-anchor=\"middle\">{uid} · {pc} PLANETS · {role}</text>\n",
            cx0 = ux - 128.0,
            t1 = card_y + 21.0,
            t2 = card_y + 39.0,
            name = xml_escape(&u.name),
            uid = xml_escape(&u.id),
            pc = u.planets.len(),
            role = xml_escape(&u.role.to_uppercase()),
        ));
        svg.push_str("  </g>\n");
    }

    // Header & Footer
    let total_planets: usize = blueprint.universes.iter().map(|u| u.planets.len()).sum();
    svg.push_str(&format!(
        r##"  <g id="mv-header">
    <rect x="28" y="20" width="1344" height="46" fill="{BG_OBSIDIAN}" fill-opacity="0.90" stroke="{INK_WHITE}" stroke-opacity="0.20"/>
    <rect x="28" y="20" width="6" height="46" fill="{ACCENT_CYAN}"/>
    <text x="50" y="42" fill="{INK_WHITE}" font-family="monospace" font-size="17" font-weight="bold" letter-spacing="2.5">{mv_name} // MULTIVERSE CONSTELLATION</text>
    <text x="50" y="57" fill="{INK_WHITE}" fill-opacity="0.58" font-family="monospace" font-size="10.5">STATIC OFFLINE ASSET ATLAS — ZERO RUNTIME PROCEDURAL GENERATION</text>
    <text x="1352" y="42" fill="{ACCENT_VOLT}" font-family="monospace" font-size="12" font-weight="bold" text-anchor="end">{uc} UNIVERSES · {pc} PLANETS · {cc} WARP ROUTES</text>
    <text x="1352" y="57" fill="{ACCENT_CYAN}" font-family="monospace" font-size="10" text-anchor="end">HIGH 2048x1024 · MED 1024x512 · LOW 512x256</text>
  </g>
</svg>
"##,
        mv_name = xml_escape(&blueprint.name.to_uppercase()),
        uc = blueprint.universes.len(),
        pc = total_planets,
        cc = blueprint.connections.len(),
    ));

    fs::write(&path, &svg).map_err(|e| format!("Failed writing {}: {}", path.display(), e))?;
    Ok(svg.len() as u64)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MultiverseManifest {
    pub version: u32,
    pub generator: String,
    pub name: String,
    pub available_formats: Vec<String>,
    pub ktx2_encoder: String,
    pub multiverse_map_svg: String,
    pub stats: ManifestStats,
    pub universes: Vec<UniverseManifest>,
    pub connections: Vec<ConnectionConfig>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestStats {
    pub universe_count: usize,
    pub planet_count: usize,
    pub total_bytes: u64,
    pub tier_bytes: BTreeMap<String, TierSizeBreakdown>,
    pub sprites_bytes: u64,
    pub maps_bytes: u64,
}

#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TierSizeBreakdown {
    pub webp_bytes: u64,
    pub ktx2_bytes: u64,
    pub total_bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UniverseManifest {
    pub id: String,
    pub name: String,
    pub subtitle: String,
    pub role: String,
    pub seed: u64,
    pub position: crate::blueprint::Vec2Pos,
    pub star_color: String,
    pub accent_color: String,
    pub map_svg: String,
    pub planets: Vec<PlanetManifest>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanetManifest {
    pub id: String,
    pub name: String,
    pub route: String,
    pub importance: String,
    pub body_class: String,
    pub style_mode: String,
    pub seed: u64,
    pub has_rings: bool,
    pub has_clouds: bool,
    pub atmosphere_color: String,
    pub atmosphere_density: f64,
    pub axial_tilt: f64,
    pub orbit_radius: f64,
    pub orbit_angle: f64,
    pub radius_scale: f64,
    pub moons: Vec<crate::blueprint::MoonConfig>,
    pub sprite: String,
    pub sprite_bytes: u64,
    pub lods: BTreeMap<String, LodManifestEntry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LodManifestEntry {
    pub width: u32,
    pub height: u32,
    pub webp: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub ktx2: BTreeMap<String, String>,
    pub webp_bytes: u64,
    pub ktx2_bytes: u64,
}

pub fn write_manifest_json(
    blueprint: &MultiverseBlueprint,
    exports: &BTreeMap<(String, String), PlanetExportReport>,
    maps_bytes: u64,
    ktx_tool: KtxTool,
    out_root: &Path,
) -> Result<(ManifestStats, PathBuf), String> {
    let mut tier_bytes: BTreeMap<String, TierSizeBreakdown> = BTreeMap::new();
    for tier in ["high", "medium", "low"] {
        tier_bytes.insert(tier.to_string(), TierSizeBreakdown::default());
    }

    let mut sprites_bytes = 0u64;
    let mut any_ktx2 = false;
    let mut universe_manifests = Vec::with_capacity(blueprint.universes.len());

    for u in &blueprint.universes {
        let mut p_manifests = Vec::with_capacity(u.planets.len());
        for p in &u.planets {
            let key = (u.id.clone(), p.id.clone());
            let Some(exp) = exports.get(&key) else {
                continue;
            };
            sprites_bytes += exp.sprite_bytes;
            if exp.ktx2_generated {
                any_ktx2 = true;
            }

            let mut lods = BTreeMap::new();
            for (tier_name, (w, h)) in [
                ("high", (2048u32, 1024u32)),
                ("medium", (1024u32, 512u32)),
                ("low", (512u32, 256u32)),
            ] {
                if let Some(tr) = exp.tiers.get(tier_name) {
                    if let Some(agg) = tier_bytes.get_mut(tier_name) {
                        agg.webp_bytes += tr.webp_bytes;
                        agg.ktx2_bytes += tr.ktx2_bytes;
                        agg.total_bytes += tr.webp_bytes + tr.ktx2_bytes;
                    }
                    lods.insert(
                        tier_name.to_string(),
                        LodManifestEntry {
                            width: w,
                            height: h,
                            webp: tr.files.clone(),
                            ktx2: tr.ktx2_files.clone(),
                            webp_bytes: tr.webp_bytes,
                            ktx2_bytes: tr.ktx2_bytes,
                        },
                    );
                }
            }

            p_manifests.push(PlanetManifest {
                id: p.id.clone(),
                name: p.name.clone(),
                route: p.route.clone(),
                importance: p.importance.as_str().to_string(),
                body_class: p.body_class.as_str().to_string(),
                style_mode: p.style_mode.as_str().to_string(),
                seed: p.seed,
                has_rings: p.has_rings,
                has_clouds: p.body_class == crate::blueprint::BodyClass::EarthLike,
                atmosphere_color: p.atmosphere_color.clone(),
                atmosphere_density: p.atmosphere_density,
                axial_tilt: p.axial_tilt,
                orbit_radius: p.orbit_radius,
                orbit_angle: p.orbit_angle,
                radius_scale: p.radius_scale,
                moons: p.moons.clone(),
                sprite: exp.sprite_url.clone(),
                sprite_bytes: exp.sprite_bytes,
                lods,
            });
        }

        universe_manifests.push(UniverseManifest {
            id: u.id.clone(),
            name: u.name.clone(),
            subtitle: u.subtitle.clone(),
            role: u.role.clone(),
            seed: u.seed,
            position: u.position,
            star_color: u.star_color.clone(),
            accent_color: u.accent_color.clone(),
            map_svg: format!("/assets/universes/{}/map.svg", u.id),
            planets: p_manifests,
        });
    }

    let total_tier_bytes: u64 = tier_bytes.values().map(|t| t.total_bytes).sum();
    let planet_count: usize = universe_manifests.iter().map(|u| u.planets.len()).sum();
    let stats = ManifestStats {
        universe_count: universe_manifests.len(),
        planet_count,
        total_bytes: total_tier_bytes + sprites_bytes + maps_bytes,
        tier_bytes: tier_bytes.clone(),
        sprites_bytes,
        maps_bytes,
    };

    let mut available_formats = vec!["webp".to_string()];
    if any_ktx2 {
        available_formats.push("ktx2".to_string());
    }

    let manifest = MultiverseManifest {
        version: blueprint.version,
        generator: "planet-forge/0.1.0".to_string(),
        name: blueprint.name.clone(),
        available_formats,
        ktx2_encoder: ktx_tool.name().to_string(),
        multiverse_map_svg: "/assets/universes/multiverse-map.svg".to_string(),
        stats: ManifestStats {
            universe_count: stats.universe_count,
            planet_count: stats.planet_count,
            total_bytes: stats.total_bytes,
            tier_bytes: stats.tier_bytes.clone(),
            sprites_bytes: stats.sprites_bytes,
            maps_bytes: stats.maps_bytes,
        },
        universes: universe_manifests,
        connections: blueprint.connections.clone(),
    };

    let path = out_root.join("manifest.json");
    let json = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("Failed serializing manifest: {}", e))?;
    fs::write(&path, format!("{}\n", json))
        .map_err(|e| format!("Failed writing {}: {}", path.display(), e))?;

    Ok((stats, path))
}

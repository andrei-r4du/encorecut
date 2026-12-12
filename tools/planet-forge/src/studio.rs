use crate::blueprint::{
    default_atmosphere_color, default_palette_for, BodyClass, ConnectionConfig, Importance,
    MultiverseBlueprint, PlanetConfig, StyleMode, UniverseConfig, Vec2Pos,
};
use crate::export::{export_planet_assets, KtxTool};
use crate::maps::{write_manifest_json, write_multiverse_map_svg, write_universe_map_svg};
use crate::math::SplitMix64;
use crate::preview::{write_multiverse_overview, write_universe_contact_sheet, PreviewPlate};
use crate::raytracer;
use crate::sim::{self, RgbaBuffer};
use image::{ImageBuffer, ImageFormat, Rgba as ImgRgba};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::{BufRead, BufReader, Cursor, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Instant;

const STUDIO_HTML: &str = include_str!("studio.html");

struct StudioState {
    blueprint_path: PathBuf,
    out_root: PathBuf,
    previews_dir: PathBuf,
    ktx_tool: KtxTool,
    lock: Mutex<()>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BuildRequest {
    universe_id: Option<String>,
    planet_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AddUniverseReq {
    id: String,
    name: String,
    subtitle: Option<String>,
    role: Option<String>,
    seed: Option<u64>,
    planets: Option<usize>,
    connect_to: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AddPlanetReq {
    universe_id: String,
    id: String,
    name: String,
    body_class: BodyClass,
    style_mode: StyleMode,
    importance: Importance,
    has_rings: bool,
    seed: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteTargetReq {
    universe_id: String,
    planet_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BuildResponse {
    ok: bool,
    elapsed_sec: f64,
    planets_built: usize,
    total_mb: f64,
    high_mb: f64,
    medium_mb: f64,
    low_mb: f64,
    sprites_kb: f64,
    ktx2_encoder: String,
    message: String,
}

pub fn run_studio(
    blueprint_path: PathBuf,
    out_root: PathBuf,
    previews_dir: PathBuf,
    port: u16,
    launch_window: bool,
) -> Result<(), String> {
    let ktx_tool = KtxTool::detect();
    // Try requested port first; if already in use (e.g. second launch), grab any free OS port automatically
    let listener = TcpListener::bind(format!("127.0.0.1:{}", port))
        .or_else(|_| TcpListener::bind("127.0.0.1:0"))
        .map_err(|e| format!("Failed to bind Planet-Forge Studio: {}", e))?;
    let actual_port = listener
        .local_addr()
        .map(|a| a.port())
        .unwrap_or(port);
    let url = format!("http://127.0.0.1:{}", actual_port);

    println!("=========================================================================");
    println!("  ENCORECUT PLANET-FORGE STUDIO v0.1.0");
    println!("=========================================================================");
    println!("  Studio URL  : {}", url);
    println!("  Blueprint   : {}", blueprint_path.display());
    println!("  Assets Out  : {}", out_root.display());
    println!("  Previews    : {}", previews_dir.display());
    println!("  CPU Threads : {} (Rayon parallel)", rayon::current_num_threads());
    println!("  KTX2 Tool   : {}", ktx_tool.name());
    println!("=========================================================================");

    let state = Arc::new(StudioState {
        blueprint_path,
        out_root,
        previews_dir,
        ktx_tool,
        lock: Mutex::new(()),
    });

    if launch_window {
        let server_state = Arc::clone(&state);
        thread::spawn(move || {
            for incoming in listener.incoming() {
                match incoming {
                    Ok(stream) => {
                        let st = Arc::clone(&server_state);
                        thread::spawn(move || {
                            let _ = handle_connection(stream, &st);
                        });
                    }
                    Err(_) => break,
                }
            }
        });

        // Launch a standalone borderless Windows app window using Edge/Chrome --app mode
        if let Some(mut child) = spawn_desktop_app_window(&url) {
            println!("  Desktop App : Opened standalone window (close window to exit)");
            let _ = child.wait();
            return Ok(());
        } else {
            println!("  Desktop App : Opening default browser at {}", url);
            let _ = std::process::Command::new("cmd")
                .args(["/C", "start", "", &url])
                .spawn();
            // Keep server alive in foreground if browser couldn't be waited on directly
            loop {
                thread::sleep(std::time::Duration::from_secs(60));
            }
        }
    }

    for incoming in listener.incoming() {
        match incoming {
            Ok(stream) => {
                let st = Arc::clone(&state);
                thread::spawn(move || {
                    let _ = handle_connection(stream, &st);
                });
            }
            Err(e) => eprintln!("[studio] accept error: {}", e),
        }
    }

    Ok(())
}

fn spawn_desktop_app_window(url: &str) -> Option<std::process::Child> {
    let candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    ];
    let browser = candidates
        .iter()
        .find(|p| Path::new(p).is_file())
        .copied()?;

    let profile_dir = std::env::temp_dir().join(format!(
        "planet-forge-studio-profile-{}",
        std::process::id()
    ));
    let _ = fs::create_dir_all(&profile_dir);

    std::process::Command::new(browser)
        .arg(format!("--app={}", url))
        .arg("--window-size=1460,920")
        .arg("--new-window")
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        .arg(format!("--user-data-dir={}", profile_dir.display()))
        .spawn()
        .ok()
}

fn handle_connection(mut stream: TcpStream, state: &StudioState) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line)? == 0 {
        return Ok(());
    }
    let parts: Vec<&str> = request_line.split_whitespace().collect();
    if parts.len() < 2 {
        return Ok(());
    }
    let method = parts[0];
    let raw_target = parts[1];
    let path_only = raw_target.split('?').next().unwrap_or("/");

    let mut content_length = 0usize;
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line)?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse::<usize>().unwrap_or(0);
            }
        }
    }

    let mut body = vec![0u8; content_length.min(16 * 1024 * 1024)];
    if content_length > 0 && content_length <= 16 * 1024 * 1024 {
        reader.read_exact(&mut body)?;
    }

    match (method, path_only) {
        ("GET", "/") | ("GET", "/index.html") => {
            send_response(
                &mut stream,
                200,
                "OK",
                "text/html; charset=utf-8",
                STUDIO_HTML.as_bytes(),
            )?;
        }
        ("GET", "/api/blueprint") => {
            let _guard = state.lock.lock().unwrap();
            match MultiverseBlueprint::load(&state.blueprint_path) {
                Ok(bp) => {
                    let payload = serde_json::json!({
                        "blueprint": bp,
                        "meta": {
                            "threads": rayon::current_num_threads(),
                            "ktxTool": state.ktx_tool.name(),
                            "blueprintPath": state.blueprint_path.display().to_string(),
                            "outRoot": state.out_root.display().to_string(),
                        }
                    });
                    send_json(&mut stream, 200, &payload)?;
                }
                Err(e) => send_error(&mut stream, 500, &e)?,
            }
        }
        ("PUT", "/api/blueprint") => {
            let _guard = state.lock.lock().unwrap();
            match serde_json::from_slice::<MultiverseBlueprint>(&body) {
                Ok(bp) => match bp.save(&state.blueprint_path) {
                    Ok(()) => send_json(&mut stream, 200, &serde_json::json!({ "ok": true, "blueprint": bp }))?,
                    Err(e) => send_error(&mut stream, 500, &e)?,
                },
                Err(e) => send_error(&mut stream, 400, &format!("Invalid blueprint JSON: {}", e))?,
            }
        }
        ("POST", "/api/preview") => {
            match serde_json::from_slice::<PlanetConfig>(&body) {
                Ok(planet) => {
                    let t0 = Instant::now();
                    // Fast interactive 512x256 spherical simulation + 512x512 2x2 SSAA raytrace (~0.25-0.45s on 20 cores!)
                    let maps = sim::generate_planet_maps(&planet, 512, 256);
                    let rgba = raytracer::render_planet_rgba(&planet, &maps, 512, 2);
                    match encode_rgba_png(&rgba) {
                        Ok(png_bytes) => {
                            let ms = t0.elapsed().as_millis();
                            let headers = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Render-Ms: {}\r\nConnection: close\r\n\r\n",
                                png_bytes.len(),
                                ms
                            );
                            stream.write_all(headers.as_bytes())?;
                            stream.write_all(&png_bytes)?;
                        }
                        Err(e) => send_error(&mut stream, 500, &e)?,
                    }
                }
                Err(e) => send_error(&mut stream, 400, &format!("Invalid planet payload: {}", e))?,
            }
        }
        ("POST", "/api/add-universe") => {
            let _guard = state.lock.lock().unwrap();
            match serde_json::from_slice::<AddUniverseReq>(&body) {
                Ok(req) => match handle_add_universe(state, req) {
                    Ok(bp) => send_json(&mut stream, 200, &serde_json::json!({ "ok": true, "blueprint": bp }))?,
                    Err(e) => send_error(&mut stream, 400, &e)?,
                },
                Err(e) => send_error(&mut stream, 400, &format!("Invalid request: {}", e))?,
            }
        }
        ("POST", "/api/add-planet") => {
            let _guard = state.lock.lock().unwrap();
            match serde_json::from_slice::<AddPlanetReq>(&body) {
                Ok(req) => match handle_add_planet(state, req) {
                    Ok(bp) => send_json(&mut stream, 200, &serde_json::json!({ "ok": true, "blueprint": bp }))?,
                    Err(e) => send_error(&mut stream, 400, &e)?,
                },
                Err(e) => send_error(&mut stream, 400, &format!("Invalid request: {}", e))?,
            }
        }
        ("POST", "/api/delete") => {
            let _guard = state.lock.lock().unwrap();
            match serde_json::from_slice::<DeleteTargetReq>(&body) {
                Ok(req) => match handle_delete(state, req) {
                    Ok(bp) => send_json(&mut stream, 200, &serde_json::json!({ "ok": true, "blueprint": bp }))?,
                    Err(e) => send_error(&mut stream, 400, &e)?,
                },
                Err(e) => send_error(&mut stream, 400, &format!("Invalid request: {}", e))?,
            }
        }
        ("POST", "/api/build") => {
            let _guard = state.lock.lock().unwrap();
            let req = serde_json::from_slice::<BuildRequest>(&body).unwrap_or(BuildRequest {
                universe_id: None,
                planet_id: None,
            });
            match handle_build(state, req) {
                Ok(rep) => send_json(&mut stream, 200, &rep)?,
                Err(e) => send_error(&mut stream, 500, &e)?,
            }
        }
        ("GET", p) if p.starts_with("/assets/") => {
            let rel = &p["/assets/".len()..];
            serve_static_file(&mut stream, &state.out_root, rel)?;
        }
        ("GET", p) if p.starts_with("/previews/") => {
            let rel = &p["/previews/".len()..];
            serve_static_file(&mut stream, &state.previews_dir, rel)?;
        }
        _ => {
            send_error(&mut stream, 404, "Not Found")?;
        }
    }

    Ok(())
}

fn handle_add_universe(
    state: &StudioState,
    req: AddUniverseReq,
) -> Result<MultiverseBlueprint, String> {
    let id = sanitize_slug(&req.id);
    if id.is_empty() {
        return Err("Universe ID cannot be empty".into());
    }
    let mut bp = MultiverseBlueprint::load(&state.blueprint_path)?;
    if bp.universes.iter().any(|u| u.id == id) {
        return Err(format!("Universe '{}' already exists", id));
    }

    let u_seed = req
        .seed
        .unwrap_or_else(|| stable_hash(&id) % 899_999 + 100_000);
    let mut rng = SplitMix64::new(u_seed);
    let angle = (bp.universes.len() as f64) * 2.1 + 0.5;
    let pos = Vec2Pos {
        x: (angle.cos() * 1.25 * 100.0).round() / 100.0,
        y: (angle.sin() * 0.95 * 100.0).round() / 100.0,
    };

    let count = req.planets.unwrap_or(3).clamp(1, 6);
    let archetypes = [
        (BodyClass::EarthLike, StyleMode::IssRealistic, Importance::Primary, false),
        (BodyClass::GasGiant, StyleMode::HubbleVivid, Importance::Primary, true),
        (BodyClass::Dwarf, StyleMode::Balanced, Importance::Utility, false),
        (BodyClass::GasGiant, StyleMode::Balanced, Importance::Secondary, false),
    ];

    let mut planets = Vec::with_capacity(count);
    for i in 0..count {
        let (bc, sm, imp, rings) = archetypes[i % archetypes.len()];
        let p_seed = (rng.next_u64() % 899_999) + 100_000;
        let p_id = format!("{}-world-{:02}", id, i + 1);
        let p_name = format!("{} {:02}", req.name.trim().to_uppercase(), i + 1);
        let (atmo_col, atmo_den) = default_atmosphere_color(bc, sm);
        planets.push(PlanetConfig {
            id: p_id.clone(),
            name: p_name,
            route: format!("/?universe={}&planet={}", id, p_id),
            importance: imp,
            body_class: bc,
            style_mode: sm,
            seed: p_seed,
            palette: default_palette_for(bc, sm, p_seed),
            has_rings: rings,
            atmosphere_color: atmo_col,
            atmosphere_density: atmo_den,
            axial_tilt: (rng.range(6.0, 28.0) * 10.0).round() / 10.0,
            orbit_radius: 7.0 + (i as f64) * 3.8,
            orbit_angle: ((i as f64 * 112.0 + rng.range(10.0, 50.0)) % 360.0).round(),
            radius_scale: match bc {
                BodyClass::GasGiant => 1.28,
                BodyClass::EarthLike => 1.08,
                BodyClass::Dwarf => 0.88,
            },
            moons: vec![],
        });
    }

    let first_pid = planets[0].id.clone();
    bp.universes.push(UniverseConfig {
        id: id.clone(),
        name: req.name.trim().to_uppercase(),
        subtitle: req
            .subtitle
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Custom Forged Multiverse Sector".into()),
        role: req
            .role
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "showcase".into()),
        seed: u_seed,
        position: pos,
        star_color: "#E8F2FF".into(),
        accent_color: "#00E5FF".into(),
        planets,
    });

    if let Some(target_u) = req.connect_to.filter(|s| !s.trim().is_empty()) {
        if let Some(target) = bp.universes.iter().find(|u| u.id == target_u) {
            let target_planet = target
                .planets
                .first()
                .map(|p| p.id.clone())
                .unwrap_or_else(|| "capture".into());
            bp.connections.push(ConnectionConfig {
                id: format!("warp-{}-{}", target_u, id),
                from_universe: target_u,
                to_universe: id,
                from_planet: target_planet,
                to_planet: first_pid,
                label: format!("WARP // {}", req.name.trim().to_uppercase()),
                color: "#00E5FF".into(),
                bidirectional: true,
            });
        }
    }

    bp.save(&state.blueprint_path)?;
    Ok(bp)
}

fn handle_add_planet(
    state: &StudioState,
    req: AddPlanetReq,
) -> Result<MultiverseBlueprint, String> {
    let pid = sanitize_slug(&req.id);
    if pid.is_empty() {
        return Err("Planet ID cannot be empty".into());
    }
    let mut bp = MultiverseBlueprint::load(&state.blueprint_path)?;
    let u = bp
        .universes
        .iter_mut()
        .find(|u| u.id == req.universe_id)
        .ok_or_else(|| format!("Universe '{}' not found", req.universe_id))?;

    if u.planets.iter().any(|p| p.id == pid) {
        return Err(format!("Planet '{}' already exists in '{}'", pid, u.id));
    }

    let p_seed = req
        .seed
        .unwrap_or_else(|| stable_hash(&format!("{}:{}", u.id, pid)) % 899_999 + 100_000);
    let max_orbit = u
        .planets
        .iter()
        .map(|p| p.orbit_radius)
        .fold(4.0_f64, f64::max);
    let (atmo_col, atmo_den) = default_atmosphere_color(req.body_class, req.style_mode);

    u.planets.push(PlanetConfig {
        id: pid.clone(),
        name: req.name.trim().to_uppercase(),
        route: format!("/?universe={}&planet={}", u.id, pid),
        importance: req.importance,
        body_class: req.body_class,
        style_mode: req.style_mode,
        seed: p_seed,
        palette: default_palette_for(req.body_class, req.style_mode, p_seed),
        has_rings: req.has_rings,
        atmosphere_color: atmo_col,
        atmosphere_density: atmo_den,
        axial_tilt: if req.has_rings { 24.5 } else { 15.0 },
        orbit_radius: ((max_orbit + 3.4) * 10.0).round() / 10.0,
        orbit_angle: (((u.planets.len() as f64) * 97.0 + 35.0) % 360.0).round(),
        radius_scale: match req.body_class {
            BodyClass::GasGiant => 1.28,
            BodyClass::EarthLike => 1.08,
            BodyClass::Dwarf => 0.88,
        },
        moons: vec![],
    });

    bp.save(&state.blueprint_path)?;
    Ok(bp)
}

fn handle_delete(
    state: &StudioState,
    req: DeleteTargetReq,
) -> Result<MultiverseBlueprint, String> {
    let mut bp = MultiverseBlueprint::load(&state.blueprint_path)?;
    if let Some(pid) = req.planet_id {
        let u = bp
            .universes
            .iter_mut()
            .find(|u| u.id == req.universe_id)
            .ok_or_else(|| format!("Universe '{}' not found", req.universe_id))?;
        if u.planets.len() <= 1 {
            return Err("A universe must keep at least 1 planet".into());
        }
        u.planets.retain(|p| p.id != pid);
        bp.connections.retain(|c| {
            !(c.from_universe == req.universe_id && c.from_planet == pid)
                && !(c.to_universe == req.universe_id && c.to_planet == pid)
        });
    } else {
        if req.universe_id == "encore-core" {
            return Err("Cannot delete the primary active universe 'encore-core'".into());
        }
        bp.universes.retain(|u| u.id != req.universe_id);
        bp.connections
            .retain(|c| c.from_universe != req.universe_id && c.to_universe != req.universe_id);
    }
    bp.save(&state.blueprint_path)?;
    Ok(bp)
}

fn handle_build(state: &StudioState, req: BuildRequest) -> Result<BuildResponse, String> {
    let t0 = Instant::now();
    let bp = MultiverseBlueprint::load(&state.blueprint_path)?;

    // If building a single planet, still regenerate that planet + SVGs + manifest cleanly;
    // if building full multiverse or universe, regenerate matching planets + contact sheets!
    let mut exports = BTreeMap::new();
    let mut renders_800: BTreeMap<(String, String), RgbaBuffer> = BTreeMap::new();
    let mut maps_bytes = 0u64;
    let mut planets_built = 0usize;

    let filter_u = req.universe_id.as_deref();
    let filter_p = req.planet_id.as_deref();

    for u in &bp.universes {
        let u_match = filter_u.map(|f| f == u.id).unwrap_or(true);
        for p in &u.planets {
            let p_match = u_match && filter_p.map(|fp| fp == p.id).unwrap_or(true);
            if p_match {
                let high_maps = sim::generate_planet_maps(p, 2048, 1024);
                let sprite = raytracer::render_planet_rgba(p, &high_maps, 256, 4);
                let plate_800 = raytracer::render_planet_rgba(p, &high_maps, 800, 2);
                let rep = export_planet_assets(
                    &u.id,
                    p,
                    &high_maps,
                    &sprite,
                    &state.out_root,
                    state.ktx_tool,
                )?;
                exports.insert((u.id.clone(), p.id.clone()), rep);
                renders_800.insert((u.id.clone(), p.id.clone()), plate_800);
                planets_built += 1;
            } else {
                // Scan existing exported files on disk so manifest.json stays complete for all worlds
                let rep = scan_existing_planet_export(&state.out_root, &u.id, p);
                exports.insert((u.id.clone(), p.id.clone()), rep);
            }
        }

        maps_bytes += write_universe_map_svg(u, &bp.connections, &state.out_root)?;

        // Update contact sheet if every planet in this universe was rendered in this pass
        if u_match && filter_p.is_none() {
            let plates: Vec<PreviewPlate<'_>> = u
                .planets
                .iter()
                .filter_map(|p| {
                    renders_800
                        .get(&(u.id.clone(), p.id.clone()))
                        .map(|r| PreviewPlate {
                            universe: u,
                            planet: p,
                            render_800: r,
                        })
                })
                .collect();
            if !plates.is_empty() {
                let _ = write_universe_contact_sheet(u, &plates, &state.previews_dir);
            }
        }
    }

    maps_bytes += write_multiverse_map_svg(&bp, &state.out_root)?;

    if filter_u.is_none() && filter_p.is_none() {
        let mut all_plates = Vec::new();
        for u in &bp.universes {
            for p in &u.planets {
                if let Some(r) = renders_800.get(&(u.id.clone(), p.id.clone())) {
                    all_plates.push(PreviewPlate {
                        universe: u,
                        planet: p,
                        render_800: r,
                    });
                }
            }
        }
        if !all_plates.is_empty() {
            let _ = write_multiverse_overview(&all_plates, &state.previews_dir);
        }
    }

    let (stats, _) = write_manifest_json(
        &bp,
        &exports,
        maps_bytes,
        state.ktx_tool,
        &state.out_root,
    )?;

    let hi = stats.tier_bytes.get("high").map(|t| t.total_bytes).unwrap_or(0) as f64 / (1024.0 * 1024.0);
    let md = stats.tier_bytes.get("medium").map(|t| t.total_bytes).unwrap_or(0) as f64 / (1024.0 * 1024.0);
    let lo = stats.tier_bytes.get("low").map(|t| t.total_bytes).unwrap_or(0) as f64 / (1024.0 * 1024.0);
    let elapsed = t0.elapsed().as_secs_f64();

    Ok(BuildResponse {
        ok: true,
        elapsed_sec: (elapsed * 100.0).round() / 100.0,
        planets_built,
        total_mb: ((stats.total_bytes as f64 / (1024.0 * 1024.0)) * 100.0).round() / 100.0,
        high_mb: (hi * 100.0).round() / 100.0,
        medium_mb: (md * 100.0).round() / 100.0,
        low_mb: (lo * 100.0).round() / 100.0,
        sprites_kb: ((stats.sprites_bytes as f64 / 1024.0) * 10.0).round() / 10.0,
        ktx2_encoder: state.ktx_tool.name().to_string(),
        message: format!(
            "Forged {} planet{} in {:.2}s (Total atlas: {:.2} MB)",
            planets_built,
            if planets_built == 1 { "" } else { "s" },
            elapsed,
            stats.total_bytes as f64 / (1024.0 * 1024.0)
        ),
    })
}

fn scan_existing_planet_export(
    out_root: &Path,
    universe_id: &str,
    planet: &PlanetConfig,
) -> crate::export::PlanetExportReport {
    use crate::export::{PlanetExportReport, TierExportReport};

    let pdir = out_root.join(universe_id).join(&planet.id);
    let url_base = format!("/assets/universes/{}/{}", universe_id, planet.id);
    let sprite_bytes = fs::metadata(pdir.join("sprite.webp"))
        .map(|m| m.len())
        .unwrap_or(0);

    let mut report = PlanetExportReport {
        tiers: BTreeMap::new(),
        sprite_url: format!("{}/sprite.webp", url_base),
        sprite_bytes,
        ktx2_generated: false,
    };

    for tier in ["high", "medium", "low"] {
        let tdir = pdir.join(tier);
        let turl = format!("{}/{}", url_base, tier);
        let mut tr = TierExportReport::default();

        for key in ["albedo", "normal", "orm", "clouds", "rings"] {
            let wp = tdir.join(format!("{}.webp", key));
            if let Ok(m) = fs::metadata(&wp) {
                tr.webp_bytes += m.len();
                tr.files.insert(key.to_string(), format!("{}/{}.webp", turl, key));
            }
            let kp = tdir.join(format!("{}.ktx2", key));
            if let Ok(m) = fs::metadata(&kp) {
                tr.ktx2_bytes += m.len();
                tr.ktx2_files
                    .insert(key.to_string(), format!("{}/{}.ktx2", turl, key));
                report.ktx2_generated = true;
            }
        }
        report.tiers.insert(tier.to_string(), tr);
    }

    report
}

fn encode_rgba_png(buf: &RgbaBuffer) -> Result<Vec<u8>, String> {
    let img: ImageBuffer<ImgRgba<u8>, _> =
        ImageBuffer::from_raw(buf.width, buf.height, buf.data.clone())
            .ok_or_else(|| "Invalid RGBA preview buffer".to_string())?;
    let mut cursor = Cursor::new(Vec::new());
    img.write_to(&mut cursor, ImageFormat::Png)
        .map_err(|e| format!("PNG encode failed: {}", e))?;
    Ok(cursor.into_inner())
}

fn serve_static_file(stream: &mut TcpStream, root: &Path, rel: &str) -> std::io::Result<()> {
    // Strict path traversal sanitization
    if rel.contains("..") || rel.contains('\\') || rel.starts_with('/') {
        return send_error(stream, 400, "Invalid path");
    }
    let full = root.join(rel);
    if !full.is_file() {
        return send_error(stream, 404, "File not found");
    }
    let data = fs::read(&full)?;
    let mime = if rel.ends_with(".webp") {
        "image/webp"
    } else if rel.ends_with(".png") {
        "image/png"
    } else if rel.ends_with(".svg") {
        "image/svg+xml"
    } else if rel.ends_with(".json") {
        "application/json"
    } else {
        "application/octet-stream"
    };
    send_response(stream, 200, "OK", mime, &data)
}

fn send_json<T: Serialize>(stream: &mut TcpStream, code: u16, payload: &T) -> std::io::Result<()> {
    let body = serde_json::to_vec(payload).unwrap_or_else(|_| b"{}".to_vec());
    send_response(
        stream,
        code,
        if code == 200 { "OK" } else { "ERROR" },
        "application/json; charset=utf-8",
        &body,
    )
}

fn send_error(stream: &mut TcpStream, code: u16, msg: &str) -> std::io::Result<()> {
    let body = serde_json::json!({ "ok": false, "error": msg }).to_string();
    send_response(
        stream,
        code,
        if code == 404 { "Not Found" } else { "Error" },
        "application/json; charset=utf-8",
        body.as_bytes(),
    )
}

fn send_response(
    stream: &mut TcpStream,
    code: u16,
    reason: &str,
    content_type: &str,
    body: &[u8],
) -> std::io::Result<()> {
    let header = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
        code,
        reason,
        content_type,
        body.len()
    );
    stream.write_all(header.as_bytes())?;
    stream.write_all(body)?;
    Ok(())
}

fn sanitize_slug(raw: &str) -> String {
    raw.trim()
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

fn stable_hash(s: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

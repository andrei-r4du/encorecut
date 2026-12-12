mod blueprint;
mod export;
mod maps;
mod math;
mod preview;
mod raytracer;
mod sim;
mod studio;

use blueprint::{
    default_atmosphere_color, default_palette_for, BodyClass, ConnectionConfig, Importance,
    MultiverseBlueprint, PlanetConfig, StyleMode, UniverseConfig, Vec2Pos,
};
use clap::{Parser, Subcommand, ValueEnum};
use export::{export_planet_assets, KtxTool, PlanetExportReport};
use maps::{write_manifest_json, write_multiverse_map_svg, write_universe_map_svg};
use math::SplitMix64;
use preview::{write_multiverse_overview, write_universe_contact_sheet, PreviewPlate};
use sim::RgbaBuffer;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Instant;

#[derive(Parser)]
#[command(
    name = "planet-forge",
    version,
    about = "Standalone multi-threaded offline planetary simulation & multiverse asset generator for EncoreCut"
)]
struct Cli {
    /// Path to multiverse.json blueprint (auto-detected when omitted)
    #[arg(long, global = true)]
    blueprint: Option<PathBuf>,

    #[command(subcommand)]
    command: Option<Commands>,
}

#[derive(Clone, Copy, ValueEnum)]
enum CliImportance {
    Primary,
    Secondary,
    Utility,
}

impl From<CliImportance> for Importance {
    fn from(v: CliImportance) -> Self {
        match v {
            CliImportance::Primary => Importance::Primary,
            CliImportance::Secondary => Importance::Secondary,
            CliImportance::Utility => Importance::Utility,
        }
    }
}

#[derive(Clone, Copy, ValueEnum)]
enum CliBodyClass {
    EarthLike,
    GasGiant,
    Dwarf,
}

impl From<CliBodyClass> for BodyClass {
    fn from(v: CliBodyClass) -> Self {
        match v {
            CliBodyClass::EarthLike => BodyClass::EarthLike,
            CliBodyClass::GasGiant => BodyClass::GasGiant,
            CliBodyClass::Dwarf => BodyClass::Dwarf,
        }
    }
}

#[derive(Clone, Copy, ValueEnum)]
enum CliStyleMode {
    IssRealistic,
    HubbleVivid,
    Balanced,
}

impl From<CliStyleMode> for StyleMode {
    fn from(v: CliStyleMode) -> Self {
        match v {
            CliStyleMode::IssRealistic => StyleMode::IssRealistic,
            CliStyleMode::HubbleVivid => StyleMode::HubbleVivid,
            CliStyleMode::Balanced => StyleMode::Balanced,
        }
    }
}

#[derive(Subcommand)]
enum Commands {
    /// Generate multi-LOD WebP/KTX2 textures, 2D raytraced sprites, SVG maps, manifest, and contact sheets
    Build {
        /// Output directory for exported static assets
        #[arg(long, default_value = "../../public/assets/universes")]
        out: PathBuf,
        /// Directory for 800x800 contact sheets and multiverse overview
        #[arg(long, default_value = "previews")]
        previews: PathBuf,
        /// Optionally filter build to a single universe ID
        #[arg(long)]
        universe: Option<String>,
        /// Skip KTX2 encoding even if ktx/toktx is installed
        #[arg(long, default_value_t = false)]
        no_ktx: bool,
    },
    /// Add a new seeded universe (with contrasting planets and optional warp route) to multiverse.json
    AddUniverse {
        #[arg(long)]
        id: String,
        #[arg(long)]
        name: String,
        #[arg(long, default_value = "Procedural Multiverse Sector")]
        subtitle: String,
        #[arg(long, default_value = "showcase")]
        role: String,
        #[arg(long)]
        seed: Option<u64>,
        /// Number of contrasting worlds to seed in this universe (default 3)
        #[arg(long, default_value_t = 3)]
        planets: usize,
        /// Universe ID to connect via a warp corridor
        #[arg(long)]
        connect_to: Option<String>,
        /// Immediately run build after updating multiverse.json
        #[arg(long, default_value_t = false)]
        build: bool,
    },
    /// Add a single planet to an existing universe in multiverse.json
    AddPlanet {
        #[arg(long)]
        universe: String,
        #[arg(long)]
        id: String,
        #[arg(long)]
        name: String,
        #[arg(long)]
        route: Option<String>,
        #[arg(long, value_enum, default_value_t = CliBodyClass::EarthLike)]
        body_class: CliBodyClass,
        #[arg(long, value_enum, default_value_t = CliStyleMode::Balanced)]
        style_mode: CliStyleMode,
        #[arg(long, value_enum, default_value_t = CliImportance::Secondary)]
        importance: CliImportance,
        #[arg(long)]
        seed: Option<u64>,
        #[arg(long, default_value_t = false)]
        has_rings: bool,
        /// Immediately run build after updating multiverse.json
        #[arg(long, default_value_t = false)]
        build: bool,
    },
    /// List universes, planets, and warp connections defined in multiverse.json
    List,
    /// Launch standalone local visual Planet-Forge Studio desktop app (default when double-clicked)
    Studio {
        /// Local port to bind Planet-Forge Studio on (default 4141)
        #[arg(long, default_value_t = 4141)]
        port: u16,
        /// Output directory for exported static assets
        #[arg(long)]
        out: Option<PathBuf>,
        /// Directory for 800x800 contact sheets and multiverse overview
        #[arg(long)]
        previews: Option<PathBuf>,
        /// Run headless local HTTP server only without opening a desktop window
        #[arg(long, default_value_t = false)]
        no_window: bool,
    },
}

fn resolve_forge_dir(explicit_blueprint: Option<&Path>) -> (PathBuf, PathBuf) {
    if let Some(bp) = explicit_blueprint {
        let dir = bp
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        return (dir, bp.to_path_buf());
    }

    let mut candidates = vec![PathBuf::from(".")];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.to_path_buf());
            if let Some(p1) = dir.parent() {
                candidates.push(p1.to_path_buf());
                if let Some(p2) = p1.parent() {
                    candidates.push(p2.to_path_buf());
                }
            }
        }
    }
    candidates.push(PathBuf::from("tools/planet-forge"));

    for dir in candidates {
        let bp = dir.join("multiverse.json");
        if bp.is_file() {
            return (dir, bp);
        }
    }
    (PathBuf::from("."), PathBuf::from("multiverse.json"))
}

fn main() {
    let cli = Cli::parse();
    let (forge_dir, blueprint_path) = resolve_forge_dir(cli.blueprint.as_deref());
    let default_out = forge_dir.join("../../public/assets/universes");
    let default_previews = forge_dir.join("previews");

    let command = cli.command.unwrap_or(Commands::Studio {
        port: 4141,
        out: None,
        previews: None,
        no_window: false,
    });

    let res = match command {
        Commands::Build {
            out,
            previews,
            universe,
            no_ktx,
        } => cmd_build(&blueprint_path, &out, &previews, universe.as_deref(), no_ktx),
        Commands::AddUniverse {
            id,
            name,
            subtitle,
            role,
            seed,
            planets,
            connect_to,
            build,
        } => cmd_add_universe(
            &blueprint_path,
            &id,
            &name,
            &subtitle,
            &role,
            seed,
            planets,
            connect_to.as_deref(),
            build,
        ),
        Commands::AddPlanet {
            universe,
            id,
            name,
            route,
            body_class,
            style_mode,
            importance,
            seed,
            has_rings,
            build,
        } => cmd_add_planet(
            &blueprint_path,
            &universe,
            &id,
            &name,
            route.as_deref(),
            body_class.into(),
            style_mode.into(),
            importance.into(),
            seed,
            has_rings,
            build,
        ),
        Commands::List => cmd_list(&blueprint_path),
        Commands::Studio {
            port,
            out,
            previews,
            no_window,
        } => studio::run_studio(
            blueprint_path,
            out.unwrap_or(default_out),
            previews.unwrap_or(default_previews),
            port,
            !no_window,
        ),
    };

    if let Err(err) = res {
        eprintln!("[planet-forge] ERROR: {}", err);
        std::process::exit(1);
    }
}

fn cmd_list(blueprint_path: &Path) -> Result<(), String> {
    let bp = MultiverseBlueprint::load(blueprint_path)?;
    println!("Multiverse: {} (v{})", bp.name, bp.version);
    println!("Universes ({}):", bp.universes.len());
    for u in &bp.universes {
        println!(
            "  - {} [{}] ({}) — {} planets, seed {}",
            u.id,
            u.role,
            u.name,
            u.planets.len(),
            u.seed
        );
        for p in &u.planets {
            println!(
                "      * {:<16} {:<18} class={:<10} style={:<13} imp={:<9} rings={:<5} seed={}",
                p.id,
                p.name,
                p.body_class.as_str(),
                p.style_mode.as_str(),
                p.importance.as_str(),
                p.has_rings,
                p.seed
            );
        }
    }
    println!("Warp Connections ({}):", bp.connections.len());
    for c in &bp.connections {
        println!(
            "  - {} ({}:{} <-> {}:{}) [{}]",
            c.id, c.from_universe, c.from_planet, c.to_universe, c.to_planet, c.label
        );
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn cmd_add_universe(
    blueprint_path: &Path,
    id: &str,
    name: &str,
    subtitle: &str,
    role: &str,
    seed: Option<u64>,
    planet_count: usize,
    connect_to: Option<&str>,
    run_build: bool,
) -> Result<(), String> {
    let mut bp = MultiverseBlueprint::load(blueprint_path)?;
    if bp.universes.iter().any(|u| u.id == id) {
        return Err(format!("Universe '{}' already exists in blueprint", id));
    }

    let u_seed = seed.unwrap_or_else(|| stable_hash(id) % 900_000 + 100_000);
    let mut rng = SplitMix64::new(u_seed);

    let angle = (bp.universes.len() as f64) * 2.1 + 0.5;
    let pos = Vec2Pos {
        x: (angle.cos() * 1.25 * 100.0).round() / 100.0,
        y: (angle.sin() * 0.95 * 100.0).round() / 100.0,
    };

    let archetypes = [
        (BodyClass::EarthLike, StyleMode::IssRealistic, Importance::Primary, false),
        (BodyClass::GasGiant, StyleMode::HubbleVivid, Importance::Primary, true),
        (BodyClass::Dwarf, StyleMode::Balanced, Importance::Utility, false),
        (BodyClass::GasGiant, StyleMode::Balanced, Importance::Secondary, false),
    ];

    let mut planets = Vec::with_capacity(planet_count.max(1));
    for i in 0..planet_count.max(1) {
        let (bc, sm, imp, rings) = archetypes[i % archetypes.len()];
        let p_seed = (rng.next_u64() % 899_999) + 100_000;
        let p_id = format!("{}-world-{:02}", id, i + 1);
        let p_name = format!("{} {:02}", name.to_uppercase(), i + 1);
        let (atmo_col, atmo_den) = default_atmosphere_color(bc, sm);

        planets.push(PlanetConfig {
            id: p_id.clone(),
            name: p_name,
            route: format!("/universes/{}/{}", id, p_id),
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

    let first_planet_id = planets[0].id.clone();
    bp.universes.push(UniverseConfig {
        id: id.to_string(),
        name: name.to_uppercase(),
        subtitle: subtitle.to_string(),
        role: role.to_string(),
        seed: u_seed,
        position: pos,
        star_color: "#E8F2FF".to_string(),
        accent_color: "#00E5FF".to_string(),
        planets,
    });

    if let Some(target_u) = connect_to {
        let target = bp
            .universes
            .iter()
            .find(|u| u.id == target_u)
            .ok_or_else(|| format!("Target universe '{}' not found for warp connection", target_u))?;
        let target_planet = target
            .planets
            .first()
            .map(|p| p.id.clone())
            .unwrap_or_else(|| "origin".to_string());
        bp.connections.push(ConnectionConfig {
            id: format!("warp-{}-{}", target_u, id),
            from_universe: target_u.to_string(),
            to_universe: id.to_string(),
            from_planet: target_planet,
            to_planet: first_planet_id,
            label: format!("WARP // {}", name.to_uppercase()),
            color: "#00E5FF".to_string(),
            bidirectional: true,
        });
    }

    bp.save(blueprint_path)?;
    println!(
        "[planet-forge] Added universe '{}' ({} worlds, seed {}) to {}",
        id,
        planet_count.max(1),
        u_seed,
        blueprint_path.display()
    );

    if run_build {
        let out = PathBuf::from("../../public/assets/universes");
        let previews = PathBuf::from("previews");
        cmd_build(blueprint_path, &out, &previews, None, false)?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn cmd_add_planet(
    blueprint_path: &Path,
    universe_id: &str,
    id: &str,
    name: &str,
    route: Option<&str>,
    body_class: BodyClass,
    style_mode: StyleMode,
    importance: Importance,
    seed: Option<u64>,
    has_rings: bool,
    run_build: bool,
) -> Result<(), String> {
    let mut bp = MultiverseBlueprint::load(blueprint_path)?;
    let universe = bp
        .universes
        .iter_mut()
        .find(|u| u.id == universe_id)
        .ok_or_else(|| format!("Universe '{}' not found in blueprint", universe_id))?;

    if universe.planets.iter().any(|p| p.id == id) {
        return Err(format!(
            "Planet '{}' already exists in universe '{}'",
            id, universe_id
        ));
    }

    let p_seed = seed.unwrap_or_else(|| stable_hash(&format!("{}:{}", universe_id, id)) % 899_999 + 100_000);
    let max_orbit = universe
        .planets
        .iter()
        .map(|p| p.orbit_radius)
        .fold(4.0_f64, f64::max);
    let (atmo_col, atmo_den) = default_atmosphere_color(body_class, style_mode);

    universe.planets.push(PlanetConfig {
        id: id.to_string(),
        name: name.to_uppercase(),
        route: route
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("/universes/{}/{}", universe_id, id)),
        importance,
        body_class,
        style_mode,
        seed: p_seed,
        palette: default_palette_for(body_class, style_mode, p_seed),
        has_rings,
        atmosphere_color: atmo_col,
        atmosphere_density: atmo_den,
        axial_tilt: if has_rings { 24.5 } else { 15.0 },
        orbit_radius: ((max_orbit + 3.4) * 10.0).round() / 10.0,
        orbit_angle: (((universe.planets.len() as f64) * 97.0 + 35.0) % 360.0).round(),
        radius_scale: match body_class {
            BodyClass::GasGiant => 1.28,
            BodyClass::EarthLike => 1.08,
            BodyClass::Dwarf => 0.88,
        },
        moons: vec![],
    });

    bp.save(blueprint_path)?;
    println!(
        "[planet-forge] Added planet '{}' ({}, {}, seed {}) to universe '{}'",
        id,
        body_class.as_str(),
        style_mode.as_str(),
        p_seed,
        universe_id
    );

    if run_build {
        let out = PathBuf::from("../../public/assets/universes");
        let previews = PathBuf::from("previews");
        cmd_build(blueprint_path, &out, &previews, None, false)?;
    }
    Ok(())
}

fn cmd_build(
    blueprint_path: &Path,
    out_root: &Path,
    previews_dir: &Path,
    filter_universe: Option<&str>,
    no_ktx: bool,
) -> Result<(), String> {
    let t_start = Instant::now();
    let bp = MultiverseBlueprint::load(blueprint_path)?;
    let ktx_tool = if no_ktx {
        KtxTool::None
    } else {
        KtxTool::detect()
    };

    let threads = rayon::current_num_threads();
    println!("=========================================================================");
    println!("  ENCORECUT PLANET-FORGE v0.1.0 — OFFLINE MULTIVERSE GENERATOR");
    println!("=========================================================================");
    println!("  Blueprint   : {}", blueprint_path.display());
    println!("  Output Root : {}", out_root.display());
    println!("  Previews    : {}", previews_dir.display());
    println!("  CPU Threads : {} (Rayon parallel)", threads);
    println!("  KTX2 Tool   : {}", ktx_tool.name());
    println!("=========================================================================");

    let mut exports: BTreeMap<(String, String), PlanetExportReport> = BTreeMap::new();
    let mut renders_800: BTreeMap<(String, String), RgbaBuffer> = BTreeMap::new();
    let mut maps_bytes = 0u64;

    for u in &bp.universes {
        if let Some(f) = filter_universe {
            if u.id != f {
                continue;
            }
        }
        println!(
            "\n[UNIVERSE] {} ({}) — {} planets",
            u.id,
            u.name,
            u.planets.len()
        );

        for p in &u.planets {
            let tp = Instant::now();
            // 1. Offline 3D spherical simulation at High LOD (2048x1024)
            let high_maps = sim::generate_planet_maps(p, 2048, 1024);

            // 2. Raytrace 256x256 4x4 SSAA transparent sprite & 800x800 2x2 SSAA preview plate
            let sprite = raytracer::render_planet_rgba(p, &high_maps, 256, 4);
            let plate_800 = raytracer::render_planet_rgba(p, &high_maps, 800, 2);

            // 3. Export High / Medium / Low LODs (.webp + optional .ktx2) & sprite.webp
            let report = export_planet_assets(&u.id, p, &high_maps, &sprite, out_root, ktx_tool)?;

            let hi_kb = report.tiers.get("high").map(|t| t.webp_bytes + t.ktx2_bytes).unwrap_or(0) as f64 / 1024.0;
            let md_kb = report.tiers.get("medium").map(|t| t.webp_bytes + t.ktx2_bytes).unwrap_or(0) as f64 / 1024.0;
            let lo_kb = report.tiers.get("low").map(|t| t.webp_bytes + t.ktx2_bytes).unwrap_or(0) as f64 / 1024.0;
            let sp_kb = report.sprite_bytes as f64 / 1024.0;

            println!(
                "  ✓ {:<16} [{:<10} | {:<13}] {:>5.2}s | high {:>6.1} KB | med {:>5.1} KB | low {:>5.1} KB | sprite {:>4.1} KB",
                p.id,
                p.body_class.as_str(),
                p.style_mode.as_str(),
                tp.elapsed().as_secs_f64(),
                hi_kb,
                md_kb,
                lo_kb,
                sp_kb
            );

            exports.insert((u.id.clone(), p.id.clone()), report);
            renders_800.insert((u.id.clone(), p.id.clone()), plate_800);
        }

        // Write per-universe orbital SVG star-chart
        maps_bytes += write_universe_map_svg(u, &bp.connections, out_root)?;

        // Write per-universe 800x800 contact sheet PNG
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
        let sheet_path = write_universe_contact_sheet(u, &plates, previews_dir)?;
        println!("  → Contact sheet: {}", sheet_path.display());
    }

    // Write connected multiverse constellation SVG
    maps_bytes += write_multiverse_map_svg(&bp, out_root)?;

    // Write multiverse overview sheet (all planets side by side)
    let mut all_plates: Vec<PreviewPlate<'_>> = Vec::new();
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
    let overview_path = write_multiverse_overview(&all_plates, previews_dir)?;
    println!("\n[OVERVIEW] {}", overview_path.display());

    // Write manifest.json
    let (stats, manifest_path) =
        write_manifest_json(&bp, &exports, maps_bytes, ktx_tool, out_root)?;

    let elapsed = t_start.elapsed().as_secs_f64();
    println!("\n=========================================================================");
    println!("  BUILD COMPLETE in {:.2}s", elapsed);
    println!("=========================================================================");
    println!("  Manifest    : {}", manifest_path.display());
    println!(
        "  KTX2 Basis  : {}",
        if ktx_tool != KtxTool::None {
            format!("YES ({})", ktx_tool.name())
        } else {
            "NO (ktx/toktx not found on PATH — WebP exported for all tiers)".to_string()
        }
    );
    for tier in ["high", "medium", "low"] {
        if let Some(tb) = stats.tier_bytes.get(tier) {
            println!(
                "  Tier {:<6} : {:>7.2} MB ({:.1} KB WebP, {:.1} KB KTX2)",
                tier.to_uppercase(),
                tb.total_bytes as f64 / (1024.0 * 1024.0),
                tb.webp_bytes as f64 / 1024.0,
                tb.ktx2_bytes as f64 / 1024.0
            );
        }
    }
    println!(
        "  2D Sprites  : {:>7.1} KB ({} x 256x256 sprite.webp)",
        stats.sprites_bytes as f64 / 1024.0,
        stats.planet_count
    );
    println!("  SVG Maps    : {:>7.1} KB", stats.maps_bytes as f64 / 1024.0);
    println!(
        "  TOTAL DISK  : {:>7.2} MB",
        stats.total_bytes as f64 / (1024.0 * 1024.0)
    );
    println!("=========================================================================");

    Ok(())
}

fn stable_hash(s: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

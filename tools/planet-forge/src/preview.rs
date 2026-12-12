use crate::blueprint::{Importance, PlanetConfig, UniverseConfig};
use crate::math::SplitMix64;
use crate::sim::RgbaBuffer;
use image::{ImageBuffer, Rgb as ImgRgb};
use std::fs;
use std::path::{Path, PathBuf};

const TILE_RENDER: u32 = 800;
const LABEL_H: u32 = 148;
const PAD: u32 = 36;
const HEADER_H: u32 = 110;

pub struct PreviewPlate<'a> {
    pub universe: &'a UniverseConfig,
    pub planet: &'a PlanetConfig,
    pub render_800: &'a RgbaBuffer,
}

/// Write a per-universe contact sheet with `800x800` raytraced planet plates side by side.
pub fn write_universe_contact_sheet(
    universe: &UniverseConfig,
    plates: &[PreviewPlate<'_>],
    previews_dir: &Path,
) -> Result<PathBuf, String> {
    fs::create_dir_all(previews_dir)
        .map_err(|e| format!("Failed creating {}: {}", previews_dir.display(), e))?;

    let cols = if plates.len() <= 3 {
        plates.len().max(1) as u32
    } else if plates.len() == 4 {
        2
    } else {
        3
    };
    let rows = ((plates.len() as u32) + cols - 1) / cols;

    let canvas_w = PAD + cols * (TILE_RENDER + PAD);
    let canvas_h = HEADER_H + PAD + rows * (TILE_RENDER + LABEL_H + PAD);

    let mut img = ImageBuffer::from_pixel(canvas_w, canvas_h, ImgRgb([7u8, 7, 10]));
    draw_starfield_bg(&mut img, universe.seed ^ 0x9931_0A5B);

    // Header bar
    fill_rect(&mut img, PAD, 24, canvas_w - PAD * 2, 68, [14, 16, 22]);
    stroke_rect(&mut img, PAD, 24, canvas_w - PAD * 2, 68, [46, 52, 64]);
    fill_rect(&mut img, PAD, 24, 8, 68, [217, 255, 0]);
    draw_text(
        &mut img,
        PAD + 24,
        40,
        &format!("ENCORECUT PLANET-FORGE // {}", universe.name.to_uppercase()),
        3,
        [247, 247, 242],
    );
    draw_text(
        &mut img,
        PAD + 24,
        68,
        &format!(
            "UNIVERSE: {}  |  {} WORLDS  |  800X800 RAYTRACED INSPECTION SHEET",
            universe.id.to_uppercase(),
            plates.len()
        ),
        2,
        [0, 229, 255],
    );

    for (idx, plate) in plates.iter().enumerate() {
        let col = (idx as u32) % cols;
        let row = (idx as u32) / cols;
        let tx = PAD + col * (TILE_RENDER + PAD);
        let ty = HEADER_H + PAD + row * (TILE_RENDER + LABEL_H + PAD);
        draw_planet_tile(&mut img, tx, ty, plate, false);
    }

    let path = previews_dir.join(format!("{}-contact-sheet.png", universe.id));
    img.save(&path)
        .map_err(|e| format!("Failed saving {}: {}", path.display(), e))?;
    Ok(path)
}

/// Write a multiverse overview contact sheet with all `800x800` planet renders side by side.
pub fn write_multiverse_overview(
    plates: &[PreviewPlate<'_>],
    previews_dir: &Path,
) -> Result<PathBuf, String> {
    fs::create_dir_all(previews_dir)
        .map_err(|e| format!("Failed creating {}: {}", previews_dir.display(), e))?;

    let cols: u32 = if plates.len() <= 4 {
        plates.len().max(1) as u32
    } else {
        4
    };
    let rows = ((plates.len() as u32) + cols - 1) / cols;

    let canvas_w = PAD + cols * (TILE_RENDER + PAD);
    let canvas_h = HEADER_H + PAD + rows * (TILE_RENDER + LABEL_H + PAD);

    let mut img = ImageBuffer::from_pixel(canvas_w, canvas_h, ImgRgb([7u8, 7, 10]));
    draw_starfield_bg(&mut img, 0x2027_74D0);

    fill_rect(&mut img, PAD, 24, canvas_w - PAD * 2, 68, [14, 16, 22]);
    stroke_rect(&mut img, PAD, 24, canvas_w - PAD * 2, 68, [46, 52, 64]);
    fill_rect(&mut img, PAD, 24, 8, 68, [0, 229, 255]);
    draw_text(
        &mut img,
        PAD + 24,
        40,
        "ENCORECUT MULTIVERSE // FULL FLEET OVERVIEW (800X800 PLATES)",
        3,
        [247, 247, 242],
    );
    draw_text(
        &mut img,
        PAD + 24,
        68,
        &format!(
            "TOTAL WORLDS: {}  |  ISS-REALISTIC & HUBBLE-VIVID OFFLINE SIMULATION",
            plates.len()
        ),
        2,
        [217, 255, 0],
    );

    for (idx, plate) in plates.iter().enumerate() {
        let col = (idx as u32) % cols;
        let row = (idx as u32) / cols;
        let tx = PAD + col * (TILE_RENDER + PAD);
        let ty = HEADER_H + PAD + row * (TILE_RENDER + LABEL_H + PAD);
        draw_planet_tile(&mut img, tx, ty, plate, true);
    }

    let path = previews_dir.join("multiverse-overview.png");
    img.save(&path)
        .map_err(|e| format!("Failed saving {}: {}", path.display(), e))?;
    Ok(path)
}

fn draw_planet_tile(
    img: &mut ImageBuffer<ImgRgb<u8>, Vec<u8>>,
    tx: u32,
    ty: u32,
    plate: &PreviewPlate<'_>,
    show_universe: bool,
) {
    let p = plate.planet;
    let accent = match p.importance {
        Importance::Primary => [217u8, 255, 0],
        Importance::Secondary => [0u8, 229, 255],
        Importance::Utility => [255u8, 77, 28],
    };

    // Deep-space tile frame
    fill_rect(img, tx, ty, TILE_RENDER, TILE_RENDER, [6, 7, 11]);
    // Subtle per-tile starfield behind transparent raytraced planet
    let mut rng = SplitMix64::new(p.seed ^ 0x7711_3344);
    for _ in 0..95 {
        let sx = tx + (rng.next_f64() * (TILE_RENDER - 2) as f64) as u32 + 1;
        let sy = ty + (rng.next_f64() * (TILE_RENDER - 2) as f64) as u32 + 1;
        let b = (rng.range(45.0, 155.0)) as u8;
        img.put_pixel(sx, sy, ImgRgb([b, b, (b as u16 + 15).min(255) as u8]));
    }

    // Alpha-composite the 800x800 raytraced planet render onto the tile
    let r = plate.render_800;
    for py in 0..r.height.min(TILE_RENDER) {
        for px in 0..r.width.min(TILE_RENDER) {
            let idx = ((py * r.width + px) as usize) * 4;
            let sa = r.data[idx + 3] as f32 / 255.0;
            if sa > 0.001 {
                let bg = img.get_pixel(tx + px, ty + py).0;
                let inv = 1.0 - sa;
                let or = (r.data[idx] as f32 * sa + bg[0] as f32 * inv + 0.5) as u8;
                let og = (r.data[idx + 1] as f32 * sa + bg[1] as f32 * inv + 0.5) as u8;
                let ob = (r.data[idx + 2] as f32 * sa + bg[2] as f32 * inv + 0.5) as u8;
                img.put_pixel(tx + px, ty + py, ImgRgb([or, og, ob]));
            }
        }
    }

    // Technical corner brackets & subtle border
    stroke_rect(img, tx, ty, TILE_RENDER, TILE_RENDER + LABEL_H, [36, 40, 50]);
    fill_rect(img, tx, ty, 24, 3, accent);
    fill_rect(img, tx, ty, 3, 24, accent);
    fill_rect(img, tx + TILE_RENDER - 24, ty, 24, 3, accent);
    fill_rect(img, tx + TILE_RENDER - 3, ty, 3, 24, accent);

    // Label panel underneath render
    let ly = ty + TILE_RENDER;
    fill_rect(img, tx + 1, ly, TILE_RENDER - 2, LABEL_H - 1, [13, 15, 21]);
    fill_rect(img, tx + 1, ly, TILE_RENDER - 2, 2, [34, 38, 48]);
    fill_rect(img, tx + 1, ly, 6, LABEL_H - 1, accent);

    let max_x = tx + TILE_RENDER - 16;
    let title = if show_universe {
        format!("{} // {}", plate.universe.id.to_uppercase(), p.name.to_uppercase())
    } else {
        p.name.to_uppercase()
    };
    draw_text_clipped(img, tx + 22, ly + 16, max_x, &title, 3, [247, 247, 242]);

    let meta1 = format!(
        "{} | {} | {} | SEED {}",
        p.body_class.as_str().to_uppercase(),
        p.style_mode.as_str().to_uppercase(),
        p.importance.as_str().to_uppercase(),
        p.seed
    );
    draw_text_clipped(img, tx + 22, ly + 54, max_x, &meta1, 2, accent);

    let meta2 = format!("ROUTE: {}", p.route.to_uppercase());
    draw_text_clipped(img, tx + 22, ly + 84, max_x, &meta2, 2, [196, 204, 218]);

    let meta3 = format!(
        "RINGS: {} | TILT: {:.1} DEG | ORBIT: {:.1} | MOONS: {}",
        if p.has_rings { "YES" } else { "NO" },
        p.axial_tilt,
        p.orbit_radius,
        p.moons.len()
    );
    draw_text_clipped(img, tx + 22, ly + 112, max_x, &meta3, 2, [142, 150, 166]);
}

fn draw_starfield_bg(img: &mut ImageBuffer<ImgRgb<u8>, Vec<u8>>, seed: u64) {
    let mut rng = SplitMix64::new(seed);
    let w = img.width();
    let h = img.height();
    for _ in 0..420 {
        let x = (rng.next_f64() * w as f64) as u32;
        let y = (rng.next_f64() * h as f64) as u32;
        let b = rng.range(35.0, 120.0) as u8;
        if x < w && y < h {
            img.put_pixel(x, y, ImgRgb([b, b, (b as u16 + 12).min(255) as u8]));
        }
    }
}

fn fill_rect(
    img: &mut ImageBuffer<ImgRgb<u8>, Vec<u8>>,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    color: [u8; 3],
) {
    let max_x = (x + w).min(img.width());
    let max_y = (y + h).min(img.height());
    for py in y..max_y {
        for px in x..max_x {
            img.put_pixel(px, py, ImgRgb(color));
        }
    }
}

fn stroke_rect(
    img: &mut ImageBuffer<ImgRgb<u8>, Vec<u8>>,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    color: [u8; 3],
) {
    fill_rect(img, x, y, w, 1, color);
    fill_rect(img, x, y + h.saturating_sub(1), w, 1, color);
    fill_rect(img, x, y, 1, h, color);
    fill_rect(img, x + w.saturating_sub(1), y, 1, h, color);
}

/// Crisp embedded 5x7 uppercase telemetry bitmap font (zero external font dependencies)
fn draw_text(
    img: &mut ImageBuffer<ImgRgb<u8>, Vec<u8>>,
    x: u32,
    y: u32,
    text: &str,
    scale: u32,
    color: [u8; 3],
) {
    draw_text_clipped(img, x, y, img.width(), text, scale, color);
}

fn draw_text_clipped(
    img: &mut ImageBuffer<ImgRgb<u8>, Vec<u8>>,
    x: u32,
    y: u32,
    max_x: u32,
    text: &str,
    scale: u32,
    color: [u8; 3],
) {
    let mut cx = x;
    let adv = 6 * scale;
    for ch in text.chars() {
        if cx + 5 * scale > max_x {
            break;
        }
        let glyph = glyph_5x7(ch.to_ascii_uppercase());
        for (row, &bits) in glyph.iter().enumerate() {
            for col in 0..5 {
                if (bits >> (4 - col)) & 1 == 1 {
                    fill_rect(
                        img,
                        cx + col * scale,
                        y + (row as u32) * scale,
                        scale,
                        scale,
                        color,
                    );
                }
            }
        }
        cx += adv;
    }
}

fn glyph_5x7(c: char) -> [u8; 7] {
    match c {
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' => [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0C],
        'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'M' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F],
        '3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        '/' => [0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10],
        ':' => [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        '|' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        '&' => [0x0C, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0D],
        '?' => [0x0E, 0x11, 0x01, 0x06, 0x04, 0x00, 0x04],
        '=' => [0x00, 0x00, 0x1F, 0x00, 0x1F, 0x00, 0x00],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        _ => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
    }
}

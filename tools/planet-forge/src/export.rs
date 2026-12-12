use crate::blueprint::{Importance, PlanetConfig};
use crate::math::{linear_to_srgb, srgb_to_linear, Vec3};
use crate::sim::{PlanetMaps, RgbBuffer, RgbaBuffer};
use image::{ImageBuffer, Rgb as ImgRgb, Rgba as ImgRgba};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use zenwebp::{EncodeRequest, LossyConfig, PixelLayout};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KtxTool {
    KtxCli, // Khronos KTX-Software v4.3+ (`ktx create`)
    Toktx,  // Legacy `toktx`
    None,
}

impl KtxTool {
    pub fn detect() -> Self {
        if Command::new("ktx")
            .arg("--version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
        {
            return KtxTool::KtxCli;
        }
        if Command::new("toktx")
            .arg("--version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
        {
            return KtxTool::Toktx;
        }
        KtxTool::None
    }

    pub fn name(&self) -> &'static str {
        match self {
            KtxTool::KtxCli => "ktx",
            KtxTool::Toktx => "toktx",
            KtxTool::None => "none",
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct LodTierSpec {
    pub name: &'static str,
    pub albedo_q: f32,
    pub normal_q: f32,
    pub orm_q: f32,
    pub clouds_q: f32,
}

pub const LOD_TIERS: [LodTierSpec; 3] = [
    LodTierSpec {
        name: "high",
        albedo_q: 86.0,
        normal_q: 93.0,
        orm_q: 91.0,
        clouds_q: 86.0,
    },
    LodTierSpec {
        name: "medium",
        albedo_q: 84.0,
        normal_q: 91.0,
        orm_q: 89.0,
        clouds_q: 84.0,
    },
    LodTierSpec {
        name: "low",
        albedo_q: 82.0,
        normal_q: 88.0,
        orm_q: 86.0,
        clouds_q: 82.0,
    },
];

#[derive(Debug, Clone, Default)]
pub struct TierExportReport {
    pub files: BTreeMap<String, String>, // map key -> public URL path
    pub ktx2_files: BTreeMap<String, String>,
    pub webp_bytes: u64,
    pub ktx2_bytes: u64,
}

#[derive(Debug, Clone, Default)]
pub struct PlanetExportReport {
    pub tiers: BTreeMap<String, TierExportReport>,
    pub sprite_url: String,
    pub sprite_bytes: u64,
    pub ktx2_generated: bool,
}

#[derive(Debug, Clone, Copy)]
enum KtxProfile {
    UastcLinear, // Normal & ORM maps
    UastcSrgb,   // Primary hero albedo maps
    Etc1sSrgb,   // Secondary/utility albedo, clouds, rings
}

pub fn export_planet_assets(
    universe_id: &str,
    planet: &PlanetConfig,
    high_maps: &PlanetMaps,
    sprite_rgba: &RgbaBuffer,
    out_root: &Path,
    ktx_tool: KtxTool,
) -> Result<PlanetExportReport, String> {
    let planet_dir = out_root.join(universe_id).join(&planet.id);
    fs::create_dir_all(&planet_dir)
        .map_err(|e| format!("Failed creating {}: {}", planet_dir.display(), e))?;

    let url_base = format!("/assets/universes/{}/{}", universe_id, planet.id);

    // Export 256x256 transparent raytraced 2D sprite (`sprite.webp`)
    let sprite_path = planet_dir.join("sprite.webp");
    let sprite_bytes = write_webp_rgba(sprite_rgba, &sprite_path, 90.0)?;

    // Prepare medium and low LOD buffers via physically-accurate downsampling
    let med_albedo = downsample_rgb_srgb(&high_maps.albedo);
    let med_normal = downsample_normal(&high_maps.normal);
    let med_orm = downsample_rgb_linear(&high_maps.orm);
    let med_clouds = high_maps.clouds.as_ref().map(downsample_rgba_srgb);
    let med_rings = high_maps.rings.as_ref().map(downsample_rgba_srgb);

    let low_albedo = downsample_rgb_srgb(&med_albedo);
    let low_normal = downsample_normal(&med_normal);
    let low_orm = downsample_rgb_linear(&med_orm);
    let low_clouds = med_clouds.as_ref().map(downsample_rgba_srgb);
    let low_rings = med_rings.as_ref().map(downsample_rgba_srgb);

    let tier_data: [(&LodTierSpec, &RgbBuffer, &RgbBuffer, &RgbBuffer, Option<&RgbaBuffer>, Option<&RgbaBuffer>); 3] = [
        (
            &LOD_TIERS[0],
            &high_maps.albedo,
            &high_maps.normal,
            &high_maps.orm,
            high_maps.clouds.as_ref(),
            high_maps.rings.as_ref(),
        ),
        (
            &LOD_TIERS[1],
            &med_albedo,
            &med_normal,
            &med_orm,
            med_clouds.as_ref(),
            med_rings.as_ref(),
        ),
        (
            &LOD_TIERS[2],
            &low_albedo,
            &low_normal,
            &low_orm,
            low_clouds.as_ref(),
            low_rings.as_ref(),
        ),
    ];

    let albedo_ktx_profile = if planet.importance == Importance::Primary {
        KtxProfile::UastcSrgb
    } else {
        KtxProfile::Etc1sSrgb
    };

    let mut report = PlanetExportReport {
        tiers: BTreeMap::new(),
        sprite_url: format!("{}/sprite.webp", url_base),
        sprite_bytes,
        ktx2_generated: false,
    };

    for (spec, alb, nrm, orm, cld, rng) in tier_data {
        let tier_dir = planet_dir.join(spec.name);
        fs::create_dir_all(&tier_dir)
            .map_err(|e| format!("Failed creating {}: {}", tier_dir.display(), e))?;
        let tier_url = format!("{}/{}", url_base, spec.name);
        let mut t_rep = TierExportReport::default();

        // 1. Albedo
        export_rgb_map(
            "albedo",
            alb,
            &tier_dir,
            &tier_url,
            spec.albedo_q,
            ktx_tool,
            albedo_ktx_profile,
            &mut t_rep,
        )?;
        // 2. Normal
        export_rgb_map(
            "normal",
            nrm,
            &tier_dir,
            &tier_url,
            spec.normal_q,
            ktx_tool,
            KtxProfile::UastcLinear,
            &mut t_rep,
        )?;
        // 3. ORM
        export_rgb_map(
            "orm",
            orm,
            &tier_dir,
            &tier_url,
            spec.orm_q,
            ktx_tool,
            KtxProfile::UastcLinear,
            &mut t_rep,
        )?;
        // 4. Optional clouds
        if let Some(c_buf) = cld {
            export_rgba_map(
                "clouds",
                c_buf,
                &tier_dir,
                &tier_url,
                spec.clouds_q,
                ktx_tool,
                KtxProfile::Etc1sSrgb,
                &mut t_rep,
            )?;
        }
        // 5. Optional rings
        if let Some(r_buf) = rng {
            export_rgba_map(
                "rings",
                r_buf,
                &tier_dir,
                &tier_url,
                90.0,
                ktx_tool,
                KtxProfile::Etc1sSrgb,
                &mut t_rep,
            )?;
        }

        if t_rep.ktx2_bytes > 0 {
            report.ktx2_generated = true;
        }
        report.tiers.insert(spec.name.to_string(), t_rep);
    }

    Ok(report)
}

#[allow(clippy::too_many_arguments)]
fn export_rgb_map(
    key: &str,
    buf: &RgbBuffer,
    tier_dir: &Path,
    tier_url: &str,
    quality: f32,
    ktx_tool: KtxTool,
    ktx_profile: KtxProfile,
    rep: &mut TierExportReport,
) -> Result<(), String> {
    let webp_path = tier_dir.join(format!("{}.webp", key));
    let sz = write_webp_rgb(buf, &webp_path, quality)?;
    rep.webp_bytes += sz;
    rep.files
        .insert(key.to_string(), format!("{}/{}.webp", tier_url, key));

    if ktx_tool != KtxTool::None {
        let ktx_path = tier_dir.join(format!("{}.ktx2", key));
        if let Some(ksz) = encode_ktx2_rgb(buf, &ktx_path, ktx_tool, ktx_profile)? {
            rep.ktx2_bytes += ksz;
            rep.ktx2_files
                .insert(key.to_string(), format!("{}/{}.ktx2", tier_url, key));
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn export_rgba_map(
    key: &str,
    buf: &RgbaBuffer,
    tier_dir: &Path,
    tier_url: &str,
    quality: f32,
    ktx_tool: KtxTool,
    ktx_profile: KtxProfile,
    rep: &mut TierExportReport,
) -> Result<(), String> {
    let webp_path = tier_dir.join(format!("{}.webp", key));
    let sz = write_webp_rgba(buf, &webp_path, quality)?;
    rep.webp_bytes += sz;
    rep.files
        .insert(key.to_string(), format!("{}/{}.webp", tier_url, key));

    if ktx_tool != KtxTool::None {
        let ktx_path = tier_dir.join(format!("{}.ktx2", key));
        if let Some(ksz) = encode_ktx2_rgba(buf, &ktx_path, ktx_tool, ktx_profile)? {
            rep.ktx2_bytes += ksz;
            rep.ktx2_files
                .insert(key.to_string(), format!("{}/{}.ktx2", tier_url, key));
        }
    }
    Ok(())
}

fn write_webp_rgb(buf: &RgbBuffer, path: &Path, quality: f32) -> Result<u64, String> {
    let cfg = LossyConfig::new().with_quality(quality);
    let bytes = EncodeRequest::lossy(&cfg, &buf.data, PixelLayout::Rgb8, buf.width, buf.height)
        .encode()
        .map_err(|e| format!("WebP RGB encode failed for {}: {:?}", path.display(), e))?;
    fs::write(path, &bytes).map_err(|e| format!("Failed writing {}: {}", path.display(), e))?;
    Ok(bytes.len() as u64)
}

fn write_webp_rgba(buf: &RgbaBuffer, path: &Path, quality: f32) -> Result<u64, String> {
    let cfg = LossyConfig::new().with_quality(quality);
    let bytes = EncodeRequest::lossy(&cfg, &buf.data, PixelLayout::Rgba8, buf.width, buf.height)
        .encode()
        .map_err(|e| format!("WebP RGBA encode failed for {}: {:?}", path.display(), e))?;
    fs::write(path, &bytes).map_err(|e| format!("Failed writing {}: {}", path.display(), e))?;
    Ok(bytes.len() as u64)
}

fn encode_ktx2_rgb(
    buf: &RgbBuffer,
    out_ktx: &Path,
    tool: KtxTool,
    profile: KtxProfile,
) -> Result<Option<u64>, String> {
    let tmp_png = temp_png_path(out_ktx);
    let img: ImageBuffer<ImgRgb<u8>, _> =
        ImageBuffer::from_raw(buf.width, buf.height, buf.data.clone())
            .ok_or_else(|| "Invalid RGB buffer dimensions".to_string())?;
    img.save(&tmp_png)
        .map_err(|e| format!("Failed saving temp PNG {}: {}", tmp_png.display(), e))?;
    let res = run_ktx_encoder(&tmp_png, out_ktx, tool, profile, false);
    let _ = fs::remove_file(&tmp_png);
    res
}

fn encode_ktx2_rgba(
    buf: &RgbaBuffer,
    out_ktx: &Path,
    tool: KtxTool,
    profile: KtxProfile,
) -> Result<Option<u64>, String> {
    let tmp_png = temp_png_path(out_ktx);
    let img: ImageBuffer<ImgRgba<u8>, _> =
        ImageBuffer::from_raw(buf.width, buf.height, buf.data.clone())
            .ok_or_else(|| "Invalid RGBA buffer dimensions".to_string())?;
    img.save(&tmp_png)
        .map_err(|e| format!("Failed saving temp PNG {}: {}", tmp_png.display(), e))?;
    let res = run_ktx_encoder(&tmp_png, out_ktx, tool, profile, true);
    let _ = fs::remove_file(&tmp_png);
    res
}

fn temp_png_path(out_ktx: &Path) -> PathBuf {
    let mut s = out_ktx.as_os_str().to_os_string();
    s.push(".tmp.png");
    PathBuf::from(s)
}

fn run_ktx_encoder(
    src_png: &Path,
    out_ktx: &Path,
    tool: KtxTool,
    profile: KtxProfile,
    has_alpha: bool,
) -> Result<Option<u64>, String> {
    let status = match tool {
        KtxTool::KtxCli => {
            let mut cmd = Command::new("ktx");
            cmd.arg("create").arg("--generate-mipmap");
            match profile {
                KtxProfile::UastcLinear => {
                    cmd.args([
                        "--format",
                        if has_alpha { "R8G8B8A8_UNORM" } else { "R8G8B8_UNORM" },
                        "--encode",
                        "uastc",
                        "--uastc-quality",
                        "2",
                        "--zstd",
                        "18",
                        "--assign-tf",
                        "linear",
                    ]);
                }
                KtxProfile::UastcSrgb => {
                    cmd.args([
                        "--format",
                        if has_alpha { "R8G8B8A8_SRGB" } else { "R8G8B8_SRGB" },
                        "--encode",
                        "uastc",
                        "--uastc-quality",
                        "2",
                        "--zstd",
                        "18",
                        "--assign-tf",
                        "srgb",
                    ]);
                }
                KtxProfile::Etc1sSrgb => {
                    cmd.args([
                        "--format",
                        if has_alpha { "R8G8B8A8_SRGB" } else { "R8G8B8_SRGB" },
                        "--encode",
                        "basis-lz",
                        "--clevel",
                        "2",
                        "--qlevel",
                        "192",
                        "--assign-tf",
                        "srgb",
                    ]);
                }
            }
            cmd.arg(src_png).arg(out_ktx);
            cmd.status()
        }
        KtxTool::Toktx => {
            let mut cmd = Command::new("toktx");
            cmd.args(["--t2", "--genmipmap"]);
            match profile {
                KtxProfile::UastcLinear => {
                    cmd.args(["--encode", "uastc", "--uastc_quality", "2", "--zcmp", "18", "--assign_oetf", "linear"]);
                }
                KtxProfile::UastcSrgb => {
                    cmd.args(["--encode", "uastc", "--uastc_quality", "2", "--zcmp", "18", "--assign_oetf", "srgb"]);
                }
                KtxProfile::Etc1sSrgb => {
                    cmd.args(["--encode", "etc1s", "--clevel", "2", "--qlevel", "192", "--assign_oetf", "srgb"]);
                }
            }
            cmd.arg(out_ktx).arg(src_png);
            cmd.status()
        }
        KtxTool::None => return Ok(None),
    };

    match status {
        Ok(st) if st.success() => {
            let meta = fs::metadata(out_ktx)
                .map_err(|e| format!("Failed reading KTX2 metadata {}: {}", out_ktx.display(), e))?;
            Ok(Some(meta.len()))
        }
        Ok(st) => Err(format!(
            "KTX2 encoder ({}) exited with status {} for {}",
            tool.name(),
            st,
            out_ktx.display()
        )),
        Err(e) => Err(format!("Failed spawning {}: {}", tool.name(), e)),
    }
}

/// Gamma-correct 2x2 downsample for sRGB RGB albedo textures
pub fn downsample_rgb_srgb(src: &RgbBuffer) -> RgbBuffer {
    let nw = (src.width / 2).max(1);
    let nh = (src.height / 2).max(1);
    let mut dst = RgbBuffer::new(nw, nh);

    for y in 0..nh {
        let sy0 = y * 2;
        let sy1 = (sy0 + 1).min(src.height - 1);
        for x in 0..nw {
            let sx0 = x * 2;
            let sx1 = (sx0 + 1).min(src.width - 1);
            let mut r = 0.0;
            let mut g = 0.0;
            let mut b = 0.0;
            for (sx, sy) in [(sx0, sy0), (sx1, sy0), (sx0, sy1), (sx1, sy1)] {
                let c = src.get_rgb(sx, sy);
                r += srgb_to_linear(c.r);
                g += srgb_to_linear(c.g);
                b += srgb_to_linear(c.b);
            }
            let idx = ((y * nw + x) as usize) * 3;
            dst.data[idx] = (linear_to_srgb(r * 0.25) * 255.0 + 0.5) as u8;
            dst.data[idx + 1] = (linear_to_srgb(g * 0.25) * 255.0 + 0.5) as u8;
            dst.data[idx + 2] = (linear_to_srgb(b * 0.25) * 255.0 + 0.5) as u8;
        }
    }
    dst
}

/// Linear 2x2 downsample for ORM textures
pub fn downsample_rgb_linear(src: &RgbBuffer) -> RgbBuffer {
    let nw = (src.width / 2).max(1);
    let nh = (src.height / 2).max(1);
    let mut dst = RgbBuffer::new(nw, nh);

    for y in 0..nh {
        let sy0 = y * 2;
        let sy1 = (sy0 + 1).min(src.height - 1);
        for x in 0..nw {
            let sx0 = x * 2;
            let sx1 = (sx0 + 1).min(src.width - 1);
            let mut r = 0u32;
            let mut g = 0u32;
            let mut b = 0u32;
            for (sx, sy) in [(sx0, sy0), (sx1, sy0), (sx0, sy1), (sx1, sy1)] {
                let sidx = ((sy * src.width + sx) as usize) * 3;
                r += src.data[sidx] as u32;
                g += src.data[sidx + 1] as u32;
                b += src.data[sidx + 2] as u32;
            }
            let idx = ((y * nw + x) as usize) * 3;
            dst.data[idx] = ((r + 2) / 4) as u8;
            dst.data[idx + 1] = ((g + 2) / 4) as u8;
            dst.data[idx + 2] = ((b + 2) / 4) as u8;
        }
    }
    dst
}

/// Vector-renormalized 2x2 downsample for tangent-space normal maps
pub fn downsample_normal(src: &RgbBuffer) -> RgbBuffer {
    let nw = (src.width / 2).max(1);
    let nh = (src.height / 2).max(1);
    let mut dst = RgbBuffer::new(nw, nh);

    for y in 0..nh {
        let sy0 = y * 2;
        let sy1 = (sy0 + 1).min(src.height - 1);
        for x in 0..nw {
            let sx0 = x * 2;
            let sx1 = (sx0 + 1).min(src.width - 1);
            let mut acc = Vec3::new(0.0, 0.0, 0.0);
            for (sx, sy) in [(sx0, sy0), (sx1, sy0), (sx0, sy1), (sx1, sy1)] {
                let c = src.get_rgb(sx, sy);
                acc = acc.add(Vec3::new(c.r * 2.0 - 1.0, c.g * 2.0 - 1.0, c.b * 2.0 - 1.0));
            }
            let n = acc.normalize();
            let idx = ((y * nw + x) as usize) * 3;
            dst.data[idx] = ((n.x * 0.5 + 0.5).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            dst.data[idx + 1] = ((n.y * 0.5 + 0.5).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            dst.data[idx + 2] = ((n.z * 0.5 + 0.5).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
        }
    }
    dst
}

/// Premultiplied linear-space 2x2 downsample for sRGB RGBA clouds & rings
pub fn downsample_rgba_srgb(src: &RgbaBuffer) -> RgbaBuffer {
    let nw = (src.width / 2).max(1);
    let nh = (src.height / 2).max(1);
    let mut dst = RgbaBuffer::new(nw, nh);

    for y in 0..nh {
        let sy0 = y * 2;
        let sy1 = (sy0 + 1).min(src.height - 1);
        for x in 0..nw {
            let sx0 = x * 2;
            let sx1 = (sx0 + 1).min(src.width - 1);
            let mut r = 0.0;
            let mut g = 0.0;
            let mut b = 0.0;
            let mut a = 0.0;
            for (sx, sy) in [(sx0, sy0), (sx1, sy0), (sx0, sy1), (sx1, sy1)] {
                let (c, alpha) = src.get_rgba(sx, sy);
                r += srgb_to_linear(c.r) * alpha;
                g += srgb_to_linear(c.g) * alpha;
                b += srgb_to_linear(c.b) * alpha;
                a += alpha;
            }
            let avg_a = (a * 0.25).clamp(0.0, 1.0);
            let idx = ((y * nw + x) as usize) * 4;
            if a > 1e-6 {
                dst.data[idx] = (linear_to_srgb((r / a).clamp(0.0, 1.0)) * 255.0 + 0.5) as u8;
                dst.data[idx + 1] = (linear_to_srgb((g / a).clamp(0.0, 1.0)) * 255.0 + 0.5) as u8;
                dst.data[idx + 2] = (linear_to_srgb((b / a).clamp(0.0, 1.0)) * 255.0 + 0.5) as u8;
            } else {
                dst.data[idx] = 255;
                dst.data[idx + 1] = 255;
                dst.data[idx + 2] = 255;
            }
            dst.data[idx + 3] = (avg_a * 255.0 + 0.5) as u8;
        }
    }
    dst
}

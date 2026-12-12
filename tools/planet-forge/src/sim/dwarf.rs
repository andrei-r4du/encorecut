use crate::blueprint::PlanetConfig;
use crate::math::{
    encode_normal, equirect_to_sphere_frame, lerp, smoothstep, Noise3D, Rgb, SplitMix64, Vec3,
};
use crate::sim::{lift_shadow_floor, PlanetMaps, RgbBuffer};
use rayon::prelude::*;
use std::f64::consts::PI;

struct Crater {
    center: Vec3,
    radius: f64,       // angular chord radius in radians
    depth: f64,
    rim_height: f64,
    flat_floor: f64,
    central_peak: f64,
    ray_strength: f64,
    ray_freq: f64,
    ray_phase: f64,
    tangent_u: Vec3,
    tangent_v: Vec3,
}

/// Cube-face spatial grid accelerating 3D spherical crater lookups (~30x faster with zero seams)
const GRID_N: usize = 10;

struct CraterField {
    craters: Vec<Crater>,
    cells: Vec<Vec<u16>>, // 6 * GRID_N * GRID_N
}

impl CraterField {
    fn new(seed: u64, is_icy: bool) -> Self {
        let mut rng = SplitMix64::new(seed ^ 0x9C15_7E21);
        let mut craters = Vec::with_capacity(380);

        let mut push_tier = |count: usize,
                             r_lo: f64,
                             r_hi: f64,
                             depth_scale: f64,
                             has_peak: bool,
                             ray_prob: f64| {
            for _ in 0..count {
                let center = rng.unit_sphere();
                let radius = rng.range(r_lo, r_hi);
                let depth = radius * depth_scale * rng.range(0.82, 1.18);
                let rim_height = depth * rng.range(0.24, 0.36);
                let flat_floor = if radius > 0.10 {
                    rng.range(0.42, 0.58)
                } else {
                    rng.range(0.15, 0.30)
                };
                let central_peak = if has_peak && rng.next_f64() < 0.72 {
                    depth * rng.range(0.22, 0.36)
                } else {
                    0.0
                };
                let ray_strength = if rng.next_f64() < ray_prob {
                    rng.range(0.22, 0.65)
                } else {
                    0.0
                };
                let ray_freq = rng.range(7.0, 15.0).round();
                let ray_phase = rng.range(0.0, 2.0 * PI);

                // Local orthonormal basis around crater center for radial rays
                let up = if center.y.abs() < 0.9 {
                    Vec3::new(0.0, 1.0, 0.0)
                } else {
                    Vec3::new(1.0, 0.0, 0.0)
                };
                let tangent_u = up.cross(center).normalize();
                let tangent_v = center.cross(tangent_u).normalize();

                craters.push(Crater {
                    center,
                    radius,
                    depth,
                    rim_height,
                    flat_floor,
                    central_peak,
                    ray_strength,
                    ray_freq,
                    ray_phase,
                    tangent_u,
                    tangent_v,
                });
            }
        };

        // 4-tier realistic impact population (fewer dense craters on resurfaced icy dwarfs)
        if is_icy {
            push_tier(3, 0.18, 0.32, 0.24, true, 0.75);
            push_tier(16, 0.065, 0.14, 0.30, false, 0.45);
            push_tier(55, 0.028, 0.062, 0.34, false, 0.22);
            push_tier(140, 0.011, 0.026, 0.36, false, 0.0);
        } else {
            push_tier(4, 0.22, 0.38, 0.34, true, 0.40);
            push_tier(24, 0.075, 0.17, 0.40, true, 0.35);
            push_tier(85, 0.030, 0.072, 0.44, false, 0.18);
            push_tier(250, 0.011, 0.028, 0.46, false, 0.0);
        }

        // Index craters into cube-face grid cells
        let mut cells = vec![Vec::<u16>::new(); 6 * GRID_N * GRID_N];
        let cell_diag = (2.0_f64 / GRID_N as f64) * 0.88;

        for face in 0..6 {
            for cy in 0..GRID_N {
                for cx in 0..GRID_N {
                    let u = ((cx as f64 + 0.5) / GRID_N as f64) * 2.0 - 1.0;
                    let v = ((cy as f64 + 0.5) / GRID_N as f64) * 2.0 - 1.0;
                    let cell_dir = cube_to_sphere(face, u, v);
                    let cell_idx = (face * GRID_N + cy) * GRID_N + cx;

                    for (ci, c) in craters.iter().enumerate() {
                        let influence = if c.ray_strength > 0.0 {
                            c.radius * 3.2
                        } else {
                            c.radius * 1.9
                        };
                        // Quick chord distance bound
                        let dist = cell_dir.sub(c.center).len();
                        if dist <= influence + cell_diag {
                            cells[cell_idx].push(ci as u16);
                        }
                    }
                }
            }
        }

        Self { craters, cells }
    }

    #[inline]
    fn cell_index(p: Vec3) -> usize {
        let ax = p.x.abs();
        let ay = p.y.abs();
        let az = p.z.abs();

        let (face, u, v) = if ax >= ay && ax >= az {
            if p.x >= 0.0 {
                (0, -p.z / ax, p.y / ax)
            } else {
                (1, p.z / ax, p.y / ax)
            }
        } else if ay >= ax && ay >= az {
            if p.y >= 0.0 {
                (2, p.x / ay, -p.z / ay)
            } else {
                (3, p.x / ay, p.z / ay)
            }
        } else if p.z >= 0.0 {
            (4, p.x / az, p.y / az)
        } else {
            (5, -p.x / az, p.y / az)
        };

        let cx = (((u * 0.5 + 0.5) * GRID_N as f64).floor() as isize).clamp(0, GRID_N as isize - 1) as usize;
        let cy = (((v * 0.5 + 0.5) * GRID_N as f64).floor() as isize).clamp(0, GRID_N as isize - 1) as usize;
        (face * GRID_N + cy) * GRID_N + cx
    }

    /// Returns (delta_height, crater_ao_darken, ejecta_ray_brightness, rim_exposure)
    #[inline]
    fn evaluate(&self, p: Vec3, rim_noise: f64) -> (f64, f64, f64, f64) {
        let idx = Self::cell_index(p);
        let mut h = 0.0;
        let mut bowl_ao = 0.0_f64;
        let mut rays = 0.0_f64;
        let mut rim_exp = 0.0_f64;

        for &ci in &self.cells[idx] {
            let c = &self.craters[ci as usize];
            let diff = p.sub(c.center);
            let dist_sq = diff.len_sq();
            let max_r = if c.ray_strength > 0.0 {
                c.radius * 3.1
            } else {
                c.radius * 1.85
            };
            if dist_sq > max_r * max_r {
                continue;
            }

            let dist = dist_sq.sqrt();
            // Slightly organic non-perfect circularity from regolith geology
            let rn = (dist / c.radius) * (1.0 + rim_noise * 0.055);

            if rn < 1.85 {
                if rn < 1.0 {
                    // Bowl depression + flat terraced floor + optional central rebound peak
                    let bowl = rn * rn - 1.0; // -1 at center, 0 at rim
                    let floor = -1.0 + c.flat_floor;
                    let shape = bowl.max(floor);
                    let mut delta = shape * c.depth;

                    if c.central_peak > 0.0 && rn < 0.34 {
                        let pt = 1.0 - (rn / 0.34);
                        delta += pt * pt * (3.0 - 2.0 * pt) * c.central_peak;
                    }

                    // Smooth inner rim lip
                    let inner_lip = smoothstep(0.76, 1.0, rn) * c.rim_height;
                    h += delta + inner_lip;

                    // Bowl AO darkening
                    let ao_d = (1.0 - smoothstep(0.68, 1.02, rn)) * (c.depth * 3.2).clamp(0.08, 0.36);
                    bowl_ao = bowl_ao.max(ao_d);
                    rim_exp = rim_exp.max(smoothstep(0.82, 1.0, rn) * 0.65);
                } else {
                    // Outer ejecta rim uplift with smooth exponential ramp decay
                    let t = (rn - 1.0) / 0.85;
                    let rim = (1.0 - t).powi(3) * c.rim_height;
                    h += rim;
                    rim_exp = rim_exp.max((1.0 - t).powi(2) * 0.55);
                }
            }

            // Faint radial ejecta rays around young fresh impacts
            if c.ray_strength > 0.0 && rn > 0.85 && rn < 3.05 {
                let lx = diff.dot(c.tangent_u);
                let ly = diff.dot(c.tangent_v);
                let angle = ly.atan2(lx);
                let ray_wave = (angle * c.ray_freq + c.ray_phase).cos() * 0.5 + 0.5;
                let ray_wave2 = (angle * (c.ray_freq * 1.7 + 3.0) - c.ray_phase * 1.3).sin() * 0.5 + 0.5;
                let angular = (ray_wave * 0.65 + ray_wave2 * 0.35).powf(2.6);
                let radial_fade = (1.0 - smoothstep(0.95, 3.0, rn)) * smoothstep(0.82, 1.08, rn);
                rays = rays.max(angular * radial_fade * c.ray_strength);
            }
        }

        (h, bowl_ao, rays, rim_exp)
    }
}

#[inline]
fn cube_to_sphere(face: usize, u: f64, v: f64) -> Vec3 {
    let p = match face {
        0 => Vec3::new(1.0, v, -u),
        1 => Vec3::new(-1.0, v, u),
        2 => Vec3::new(u, 1.0, -v),
        3 => Vec3::new(u, -1.0, v),
        4 => Vec3::new(u, v, 1.0),
        _ => Vec3::new(-u, v, -1.0),
    };
    p.normalize()
}

struct DwarfParams {
    is_icy: bool,
    is_volcanic_mineral: bool,
    c_primary: Rgb,
    c_secondary: Rgb,
    c_tertiary: Rgb,
    c_accent: Rgb,
    c_highlight: Rgb,
    c_deep: Rgb,
}

impl DwarfParams {
    fn from_planet(planet: &PlanetConfig) -> Self {
        let p = &planet.palette;
        let is_icy = planet.id.contains("europa") || planet.id.contains("cryo") || planet.id.contains("ice");
        let is_volcanic_mineral = planet.id.contains("pyro") || planet.id.contains("caldera");
        Self {
            is_icy,
            is_volcanic_mineral,
            c_primary: Rgb::from_hex(&p.primary).to_linear(),
            c_secondary: Rgb::from_hex(&p.secondary).to_linear(),
            c_tertiary: Rgb::from_hex(&p.tertiary).to_linear(),
            c_accent: Rgb::from_hex(&p.accent).to_linear(),
            c_highlight: Rgb::from_hex(&p.highlight).to_linear(),
            c_deep: Rgb::from_hex(&p.deep).to_linear(),
        }
    }
}

struct DwarfNoise {
    regolith: Noise3D,
    fracture: Noise3D,
    detail: Noise3D,
    craters: CraterField,
}

impl DwarfNoise {
    fn new(seed: u64, is_icy: bool) -> Self {
        Self {
            regolith: Noise3D::new(seed ^ 0x51C3_8B49),
            fracture: Noise3D::new(seed ^ 0xA47E_2F11),
            detail: Noise3D::new(seed ^ 0xF829_61D3),
            craters: CraterField::new(seed, is_icy),
        }
    }

    /// Evaluate total height, fracture intensity, crater AO, ejecta rays, and rim exposure
    #[inline]
    fn sample_surface(&self, p: Vec3, params: &DwarfParams) -> (f64, f64, f64, f64, f64, f64) {
        // Large-scale mare/highland crustal basins
        let macro_crust = self.regolith.fbm(p.scale(2.1), 5, 2.08, 0.50);
        let rim_noise = self.detail.fbm(p.scale(14.0), 3, 2.1, 0.48);

        // Tectonic rilles / graben / icy Europa lineae fractures
        let w = self.fracture.warp_vec(p.scale(2.6), 2);
        let pw = p.add(w.scale(0.18)).normalize();
        let lineae_raw = self.fracture.ridged(pw.scale(if params.is_icy { 5.8 } else { 4.2 }), 4, 2.15, 0.52);
        let fracture_groove = smoothstep(0.76, 0.96, lineae_raw);

        // Multi-scale craters
        let (crater_h, crater_ao, rays, rim_exp) = self.craters.evaluate(p, rim_noise);

        // Micro regolith roughness
        let micro = self.detail.fbm(p.scale(28.0), 4, 2.18, 0.48);

        let height = macro_crust * 0.085
            + crater_h * 0.85
            - fracture_groove * (if params.is_icy { 0.028 } else { 0.042 })
            + micro * 0.014;

        (height, macro_crust, fracture_groove, crater_ao, rays, rim_exp)
    }
}

pub fn generate(planet: &PlanetConfig, width: u32, height: u32) -> PlanetMaps {
    let params = DwarfParams::from_planet(planet);
    let noise = DwarfNoise::new(planet.seed, params.is_icy);

    let mut albedo = RgbBuffer::new(width, height);
    let mut normal = RgbBuffer::new(width, height);
    let mut orm = RgbBuffer::new(width, height);

    let eps = (PI / height as f64) * 1.1;
    let normal_strength = if params.is_icy { 4.2 } else { 6.4 }; // Crisp raking relief
    let row_len = (width as usize) * 3;

    albedo
        .data
        .par_chunks_mut(row_len)
        .zip(normal.data.par_chunks_mut(row_len))
        .zip(orm.data.par_chunks_mut(row_len))
        .enumerate()
        .for_each(|(py, ((alb_row, nrm_row), orm_row))| {
            let v = (py as f64 + 0.5) / height as f64;
            for px in 0..width as usize {
                let u = (px as f64 + 0.5) / width as f64;
                let (p, east, north) = equirect_to_sphere_frame(u, v);

                let (h_c, macro_crust, fracture_groove, crater_ao, rays, rim_exp) =
                    noise.sample_surface(p, &params);

                // Base regolith / ice albedo across mare basins and bright highlands
                let highland_t = smoothstep(-0.32, 0.36, macro_crust);
                let mut col = params.c_secondary.lerp(params.c_primary, highland_t);
                col = col.lerp(params.c_tertiary, smoothstep(0.18, 0.58, macro_crust) * 0.62);

                // Dark shadowed mare floors
                let mare_t = 1.0 - smoothstep(-0.45, -0.08, macro_crust);
                col = col.lerp(params.c_deep, mare_t * 0.55);

                // Tectonic fracture mineral/ochre/ember veins
                let vein_strength = if params.is_icy {
                    0.74
                } else if params.is_volcanic_mineral {
                    0.54
                } else {
                    0.48
                };
                col = col.lerp(params.c_accent, fracture_groove * vein_strength);

                // Bright freshly excavated crater rims & faint radial ejecta rays
                col = col.lerp(params.c_highlight, (rim_exp * 0.34 + rays * 0.68).clamp(0.0, 0.85));

                // Subtle dust darkening inside ancient deep impact bowls
                col = col.lerp(params.c_deep, crater_ao * 0.55);

                // Crisp granular regolith micro-variation
                let grit = 0.89 + 0.22 * (noise.detail.fbm(p.scale(34.0), 3, 2.2, 0.5) * 0.5 + 0.5);
                col = col.scale(grit).clamp01();

                // Soft toe so shadowed crater floors & mare basins keep readable regolith texture
                col = lift_shadow_floor(col, 0.0075, 0.070);

                // Crisp spherical tangent-space finite-difference normal map
                let h_e = noise
                    .sample_surface(p.add(east.scale(eps)).normalize(), &params)
                    .0;
                let h_w = noise
                    .sample_surface(p.sub(east.scale(eps)).normalize(), &params)
                    .0;
                let h_n = noise
                    .sample_surface(p.add(north.scale(eps)).normalize(), &params)
                    .0;
                let h_s = noise
                    .sample_surface(p.sub(north.scale(eps)).normalize(), &params)
                    .0;

                let d_east = (h_e - h_w) / (2.0 * eps);
                let d_north = (h_n - h_s) / (2.0 * eps);
                let nrm_u8 = encode_normal(
                    -d_east * normal_strength * 0.032,
                    -d_north * normal_strength * 0.032,
                    1.0,
                );

                // ORM: R = AO (deep crater bowls & fractures), G = matte dusty regolith roughness, B = mineral/ice specular
                let ao = (1.0 - crater_ao * 0.85 - fracture_groove * 0.30 + (h_c * 0.6).clamp(-0.08, 0.08))
                    .clamp(0.32, 1.0);
                let roughness = if params.is_icy {
                    lerp(0.56, 0.80, fracture_groove * 0.6 + crater_ao * 0.4)
                } else {
                    lerp(0.95, 0.72, fracture_groove * 0.55 + rim_exp * 0.25)
                };
                let specular = if params.is_icy {
                    lerp(0.46, 0.22, fracture_groove)
                } else {
                    lerp(0.10, 0.26, fracture_groove * 0.7 + rim_exp * 0.3)
                };

                let alb_u8 = col.to_srgb().to_u8();
                let i3 = px * 3;
                alb_row[i3] = alb_u8[0];
                alb_row[i3 + 1] = alb_u8[1];
                alb_row[i3 + 2] = alb_u8[2];

                nrm_row[i3] = nrm_u8[0];
                nrm_row[i3 + 1] = nrm_u8[1];
                nrm_row[i3 + 2] = nrm_u8[2];

                orm_row[i3] = (ao * 255.0 + 0.5) as u8;
                orm_row[i3 + 1] = (roughness.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                orm_row[i3 + 2] = (specular.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            }
        });

    PlanetMaps {
        albedo,
        normal,
        orm,
        clouds: None,
        rings: None,
    }
}

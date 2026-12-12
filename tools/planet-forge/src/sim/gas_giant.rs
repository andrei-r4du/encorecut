use crate::blueprint::{PlanetConfig, StyleMode};
use crate::math::{
    encode_normal, equirect_to_sphere_frame, lerp, smoothstep, Noise3D, Rgb, SplitMix64, Vec3,
};
use crate::sim::{lift_shadow_floor, PlanetMaps, RgbBuffer};
use rayon::prelude::*;
use std::f64::consts::PI;

struct StormOval {
    center_lon: f64,
    center_lat: f64,
    radius_lon: f64,
    radius_lat: f64,
    spin: f64,
    is_accent: bool,
}

struct GasGiantParams {
    c_deep: Rgb,
    c_primary: Rgb,
    c_secondary: Rgb,
    c_tertiary: Rgb,
    c_accent: Rgb,
    c_highlight: Rgb,
    band_freq: f64,
    turbulence_amp: f64,
    vivid_boost: f64,
    storms: Vec<StormOval>,
}

impl GasGiantParams {
    fn from_planet(planet: &PlanetConfig) -> Self {
        let p = &planet.palette;
        let mut rng = SplitMix64::new(planet.seed ^ 0x5A3E_91D7);

        let is_juno = planet.id.contains("juno") || planet.style_mode == StyleMode::HubbleVivid;
        let is_ice_giant = planet.id.contains("cryo");

        let band_freq = if is_ice_giant {
            6.5
        } else if is_juno {
            11.5
        } else {
            9.2
        };

        let turbulence_amp = if is_ice_giant {
            0.055
        } else if is_juno {
            0.115
        } else {
            0.085
        };

        let vivid_boost = match planet.style_mode {
            StyleMode::HubbleVivid => 1.16,
            StyleMode::Balanced => 1.04,
            StyleMode::IssRealistic => 0.98,
        };

        // Generate 1 hero anticyclonic oval (like Great Red Spot) positioned on the sunlit Hubble hemisphere
        let mut storms = Vec::with_capacity(4);
        storms.push(StormOval {
            center_lon: rng.range(0.92, 1.38),
            center_lat: rng.range(-0.36, -0.14),
            radius_lon: if is_ice_giant { 0.24 } else { 0.30 },
            radius_lat: if is_ice_giant { 0.12 } else { 0.15 },
            spin: 3.1,
            is_accent: true,
        });

        for i in 0..3 {
            storms.push(StormOval {
                center_lon: rng.range(-PI, PI),
                center_lat: if i % 2 == 0 {
                    rng.range(0.16, 0.56)
                } else {
                    rng.range(-0.62, -0.25)
                },
                radius_lon: rng.range(0.10, 0.17),
                radius_lat: rng.range(0.055, 0.095),
                spin: if i % 2 == 0 { -2.1 } else { 2.2 },
                is_accent: i == 1,
            });
        }

        Self {
            c_deep: Rgb::from_hex(&p.deep).to_linear(),
            c_primary: Rgb::from_hex(&p.primary).to_linear(),
            c_secondary: Rgb::from_hex(&p.secondary).to_linear(),
            c_tertiary: Rgb::from_hex(&p.tertiary).to_linear(),
            c_accent: Rgb::from_hex(&p.accent).to_linear(),
            c_highlight: Rgb::from_hex(&p.highlight).to_linear(),
            band_freq,
            turbulence_amp,
            vivid_boost,
            storms,
        }
    }
}

struct GasNoise {
    flow: Noise3D,
    eddy: Noise3D,
    detail: Noise3D,
    band_jitter: Noise3D,
}

impl GasNoise {
    fn new(seed: u64) -> Self {
        Self {
            flow: Noise3D::new(seed ^ 0x33F1_A019),
            eddy: Noise3D::new(seed ^ 0x89C4_2E73),
            detail: Noise3D::new(seed ^ 0xD107_6B4F),
            band_jitter: Noise3D::new(seed ^ 0x62B8_94C5),
        }
    }

    /// Evaluate sheared latitudinal jet-stream state and cloud-deck height at unit sphere point p.
    #[inline]
    fn sample_atmosphere(&self, p: Vec3, params: &GasGiantParams) -> (Rgb, f64, f64) {
        let lat = p.y.clamp(-1.0, 1.0).asin(); // [-PI/2, PI/2]
        let lon = p.z.atan2(p.x);
        let abs_lat = lat.abs() / (PI * 0.5); // [0, 1]

        // Jet-stream zonal wind profile: alternating eastward/westward jets with latitude
        let jet_vel = (lat * params.band_freq).sin() * 0.65
            + (lat * params.band_freq * 2.15 + 0.7).cos() * 0.35;

        // Advect point around the spin axis proportional to jet velocity (creates stretched eddies!)
        let shear_angle = jet_vel * 0.42;
        let p_sheared = p.rotate_y(shear_angle);

        // Anisotropic fluid domain warp: compress latitude slightly to stretch filaments along longitude
        let aniso = Vec3::new(p_sheared.x * 1.4, p_sheared.y * 4.4, p_sheared.z * 1.4);
        let w1 = self.flow.warp_vec(aniso.scale(1.25), 3);
        let aniso_w = aniso.add(Vec3::new(w1.x * 0.55, w1.y * 0.34, w1.z * 0.55));

        let eddy_large = self.eddy.fbm(aniso_w.scale(1.6), 5, 2.08, 0.52);
        let festoons = self.eddy.ridged(aniso_w.scale(3.6), 4, 2.15, 0.50);
        let fine_streaks = self.detail.fbm(
            Vec3::new(p_sheared.x * 4.0, p_sheared.y * 16.0, p_sheared.z * 4.0),
            4,
            2.12,
            0.48,
        );

        // Warp effective latitude by turbulent eddies & Kelvin-Helmholtz boundary waves
        let kh_wave = (lon * 9.0 + lat * 12.0 + eddy_large * 3.0).sin() * 0.014 * (1.0 - abs_lat * 0.7);
        let lat_eff = lat + eddy_large * params.turbulence_amp + kh_wave + fine_streaks * 0.022;

        // Multi-harmonic zonal banding function in [0, 1]
        let band_a = (lat_eff * params.band_freq).sin() * 0.5 + 0.5;
        let band_b = (lat_eff * params.band_freq * 1.92 + 1.15).cos() * 0.5 + 0.5;
        let band_c = self.band_jitter.sample(Vec3::new(0.2, lat_eff * 5.2, 0.7)) * 0.5 + 0.5;

        let zone_signal = (band_a * 0.52 + band_b * 0.28 + band_c * 0.20).clamp(0.0, 1.0);

        // Compose realistic banded color palette from deep troughs -> primary belts -> tertiary -> bright zones
        let mut col = if zone_signal < 0.28 {
            params.c_deep.lerp(params.c_primary, zone_signal / 0.28)
        } else if zone_signal < 0.56 {
            params
                .c_primary
                .lerp(params.c_tertiary, (zone_signal - 0.28) / 0.28)
        } else if zone_signal < 0.82 {
            params
                .c_tertiary
                .lerp(params.c_secondary, (zone_signal - 0.56) / 0.26)
        } else {
            params
                .c_secondary
                .lerp(params.c_highlight, (zone_signal - 0.82) / 0.18)
        };

        // Filamentous festoons & high-altitude ammonia cloud marbling
        let filament_t = smoothstep(0.55, 0.92, festoons) * (1.0 - abs_lat * 0.45);
        col = col.lerp(params.c_highlight, filament_t * 0.34);

        // Subtle dark cyclone barge streaks at shear boundaries
        let barge_t = smoothstep(0.22, 0.65, -eddy_large) * (1.0 - smoothstep(0.15, 0.55, (zone_signal - 0.5).abs()));
        col = col.lerp(params.c_deep, barge_t * 0.32);

        // Polar vortex hood (Cassini Saturn / Juno Jupiter bluish-slate polar cyclones)
        let hex_wave = (lon * 6.0 + eddy_large * 1.8).cos() * 0.025;
        let polar_hood = smoothstep(0.68, 0.94, abs_lat + hex_wave);
        let polar_col = params.c_deep.lerp(params.c_primary, 0.42);
        col = col.lerp(polar_col, polar_hood * 0.75);

        // Smooth cloud deck height (exclude fine_streaks so gas giant terminator stays velvety smooth!)
        let mut cloud_height = zone_signal * 0.68 + filament_t * 0.18;

        // Anticyclonic Storm Ovals (Great Red Spot & companion white/ochre ovals)
        for storm in &params.storms {
            // Wrap longitude difference to [-PI, PI]
            let mut dlon = lon - storm.center_lon;
            if dlon > PI {
                dlon -= 2.0 * PI;
            } else if dlon < -PI {
                dlon += 2.0 * PI;
            }
            let dlat = lat - storm.center_lat;

            let nx = dlon / storm.radius_lon;
            let ny = dlat / storm.radius_lat;
            let r2 = nx * nx + ny * ny;

            if r2 < 2.25 {
                let r = r2.sqrt();
                // Trailing turbulent wake east/west of the storm
                let collar = smoothstep(1.35, 0.82, r) * smoothstep(0.52, 0.88, r);
                let inside = 1.0 - smoothstep(0.72, 1.04, r);

                if inside > 0.001 || collar > 0.001 {
                    let theta = ny.atan2(nx);
                    let spiral_angle = theta + (1.0 - r.min(1.0)) * storm.spin * 2.2;
                    let spiral_p = Vec3::new(
                        spiral_angle.cos() * r * 3.5,
                        spiral_angle.sin() * r * 3.5,
                        storm.center_lat * 5.0 + r * 2.5,
                    );
                    let swirl = self.eddy.fbm(spiral_p, 4, 2.05, 0.52) * 0.5 + 0.5;
                    let spiral_bands = (spiral_angle * 2.0 + swirl * 3.2).sin() * 0.5 + 0.5;

                    let storm_core = if storm.is_accent {
                        params
                            .c_accent
                            .lerp(params.c_deep, 0.25 * (1.0 - spiral_bands))
                            .lerp(params.c_highlight, 0.28 * smoothstep(0.65, 1.0, spiral_bands))
                    } else {
                        params
                            .c_highlight
                            .lerp(params.c_secondary, 0.35 * (1.0 - spiral_bands))
                    };

                    // Bright high-altitude collar surrounding the storm eye
                    col = col.lerp(params.c_highlight, collar * 0.42 * swirl);
                    col = col.lerp(storm_core, inside * (0.78 + 0.22 * swirl));

                    // Anticyclones tower slightly above surrounding cloud decks
                    cloud_height += inside * (0.28 + 0.14 * spiral_bands) + collar * 0.08;
                }
            }
        }

        // Subtle micro-detail grain
        let grain = 0.96 + 0.08 * (fine_streaks * 0.5 + 0.5);
        col = col.scale(grain);

        // Style-mode vibrancy boost
        if (params.vivid_boost - 1.0).abs() > 0.001 {
            let luma = 0.2126 * col.r + 0.7152 * col.g + 0.0722 * col.b;
            col = Rgb::new(
                luma + (col.r - luma) * params.vivid_boost,
                luma + (col.g - luma) * params.vivid_boost,
                luma + (col.b - luma) * params.vivid_boost,
            );
        }

        // Soft toe so dark belt troughs & polar hoods keep readable color under WebGL lighting
        let col = lift_shadow_floor(col, 0.0090, 0.080);

        let roughness = lerp(0.76, 0.56, cloud_height.clamp(0.0, 1.0));
        (col, cloud_height, roughness)
    }
}

pub fn generate(planet: &PlanetConfig, width: u32, height: u32) -> PlanetMaps {
    let params = GasGiantParams::from_planet(planet);
    let noise = GasNoise::new(planet.seed);

    let mut albedo = RgbBuffer::new(width, height);
    let mut normal = RgbBuffer::new(width, height);
    let mut orm = RgbBuffer::new(width, height);

    let eps = (PI / height as f64) * 2.2;
    let normal_strength = 0.16; // Velvety smooth Hubble/Cassini atmospheric cloud tops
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

                let (col_lin, h_center, roughness) = noise.sample_atmosphere(p, &params);

                // Subtle spherical tangent-space normals for thick cloud-deck relief
                let h_e = noise
                    .sample_atmosphere(p.add(east.scale(eps)).normalize(), &params)
                    .1;
                let h_w = noise
                    .sample_atmosphere(p.sub(east.scale(eps)).normalize(), &params)
                    .1;
                let h_n = noise
                    .sample_atmosphere(p.add(north.scale(eps)).normalize(), &params)
                    .1;
                let h_s = noise
                    .sample_atmosphere(p.sub(north.scale(eps)).normalize(), &params)
                    .1;

                let d_east = (h_e - h_w) / (2.0 * eps);
                let d_north = (h_n - h_s) / (2.0 * eps);
                let nrm_u8 = encode_normal(
                    -d_east * normal_strength * 0.015,
                    -d_north * normal_strength * 0.015,
                    1.0,
                );

                // ORM: R = subtle belt-trough AO, G = silky cloud-top roughness, B = atmospheric scatter mask
                let ao = lerp(0.84, 1.0, smoothstep(0.15, 0.85, h_center));
                let spec_mask = lerp(0.22, 0.42, h_center.clamp(0.0, 1.0));

                let alb_u8 = col_lin.to_srgb().to_u8();
                let i3 = px * 3;
                alb_row[i3] = alb_u8[0];
                alb_row[i3 + 1] = alb_u8[1];
                alb_row[i3 + 2] = alb_u8[2];

                nrm_row[i3] = nrm_u8[0];
                nrm_row[i3 + 1] = nrm_u8[1];
                nrm_row[i3 + 2] = nrm_u8[2];

                orm_row[i3] = (ao.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                orm_row[i3 + 1] = (roughness.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                orm_row[i3 + 2] = (spec_mask.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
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

use crate::blueprint::{PlanetConfig, StyleMode};
use crate::math::{
    encode_normal, equirect_to_sphere_frame, lerp, smoothstep, Noise3D, Rgb, Vec3,
};
use crate::sim::{lift_shadow_floor, PlanetMaps, RgbBuffer, RgbaBuffer};
use rayon::prelude::*;
use std::f64::consts::PI;

struct EarthParams {
    sea_level: f64,
    vivid_boost: f64,
    cloud_coverage: f64,
    ice_lat_start: f64,
    arid_strength: f64,
    c_deep: Rgb,
    c_ocean: Rgb,
    c_shelf: Rgb,
    c_forest: Rgb,
    c_desert: Rgb,
    c_rock: Rgb,
    c_snow: Rgb,
    c_clouds: Rgb,
}

impl EarthParams {
    fn from_planet(planet: &PlanetConfig) -> Self {
        let p = &planet.palette;
        let is_arid_world = planet.id.contains("solstice");
        let is_oceanic_world = planet.style_mode == StyleMode::HubbleVivid;

        let sea_level = if is_oceanic_world {
            0.13 // Vast archipelago ocean (~75% water)
        } else if is_arid_world {
            -0.16 // Mostly continental deserts with polar inland seas
        } else {
            0.035 // ~66% Earth-like ocean fraction
        };

        let vivid_boost = match planet.style_mode {
            StyleMode::HubbleVivid => 1.15,
            StyleMode::Balanced => 1.05,
            StyleMode::IssRealistic => 1.0,
        };

        let cloud_coverage = if is_arid_world {
            0.22
        } else if is_oceanic_world {
            0.39
        } else {
            0.35
        };

        let ice_lat_start = if is_arid_world { 0.84 } else { 0.76 };
        let arid_strength = if is_arid_world { 1.35 } else { 1.0 };

        Self {
            sea_level,
            vivid_boost,
            cloud_coverage,
            ice_lat_start,
            arid_strength,
            c_deep: Rgb::from_hex(&p.deep).to_linear(),
            c_ocean: Rgb::from_hex(&p.primary).to_linear(),
            c_shelf: Rgb::from_hex(&p.accent).to_linear(),
            c_forest: Rgb::from_hex(&p.secondary).to_linear(),
            c_desert: Rgb::from_hex(&p.tertiary).to_linear(),
            c_rock: Rgb::from_hex("#5E5B55").to_linear(),
            c_snow: Rgb::from_hex(&p.highlight).to_linear(),
            c_clouds: Rgb::from_hex(&p.clouds).to_linear(),
        }
    }
}

struct EarthNoise {
    cont: Noise3D,
    warp: Noise3D,
    mountain: Noise3D,
    moisture: Noise3D,
    detail: Noise3D,
    cloud_main: Noise3D,
    cloud_warp: Noise3D,
}

impl EarthNoise {
    fn new(seed: u64) -> Self {
        Self {
            cont: Noise3D::new(seed ^ 0x11A3_9B27),
            warp: Noise3D::new(seed ^ 0x4C71_E831),
            mountain: Noise3D::new(seed ^ 0x9F25_3D19),
            moisture: Noise3D::new(seed ^ 0xB6E1_7043),
            detail: Noise3D::new(seed ^ 0xE389_5A6D),
            cloud_main: Noise3D::new(seed ^ 0x714F_C295),
            cloud_warp: Noise3D::new(seed ^ 0x2D93_6F51),
        }
    }

    /// Evaluate continental elevation (negative = ocean depth, positive = land altitude)
    /// and tectonic ridge intensity in [0, 1].
    #[inline]
    fn elevation(&self, p: Vec3, params: &EarthParams) -> (f64, f64, f64) {
        // Double domain-warped tectonic plates on unit sphere
        let w1 = self.warp.warp_vec(p.scale(1.65), 3);
        let pw1 = p.add(w1.scale(0.32)).normalize();
        let w2 = self.warp.warp_vec(pw1.scale(3.4), 2);
        let pw2 = pw1.add(w2.scale(0.11)).normalize();

        let macro_plate = self.cont.fbm(pw2.scale(1.85), 6, 2.08, 0.51);
        let coast_detail = self.detail.fbm(pw2.scale(7.5), 4, 2.15, 0.48) * 0.14;
        let base_elev = macro_plate + coast_detail - params.sea_level;

        // Ridged tectonic mountain chains focused on continental interiors & active margins
        let ridge_raw = self.mountain.ridged(pw1.scale(4.2), 5, 2.12, 0.52);
        let ridge_mask = smoothstep(0.01, 0.24, base_elev);
        let mountain_lift = ridge_raw.powf(1.65) * 0.46 * ridge_mask;

        // Micro-terrain roughness for high-res normal relief
        let micro = self.detail.fbm(p.scale(22.0), 3, 2.2, 0.45) * 0.025;

        let elev = if base_elev > 0.0 {
            base_elev + mountain_lift + micro
        } else {
            // Subtle bathymetric ridges on seafloor
            let sea_ridge = self.mountain.ridged(pw1.scale(3.2), 3, 2.0, 0.5) * 0.08;
            base_elev + sea_ridge * smoothstep(-0.5, -0.04, base_elev)
        };

        (elev, ridge_raw * ridge_mask, micro)
    }

    /// Evaluate realistic ISS swirling cloud alpha in [0, 1] and local optical density.
    #[inline]
    fn sample_clouds(&self, p: Vec3, params: &EarthParams) -> f64 {
        let lat = p.y.clamp(-1.0, 1.0);
        let abs_lat = lat.abs();

        // Coriolis zonal stretching: trade winds near equator, westerlies mid-latitudes
        let zonal_shear = (lat * 2.4).sin() * 0.42 + (lat * 5.1).cos() * 0.14;
        let sheared = Vec3::new(
            p.x * zonal_shear.cos() - p.z * zonal_shear.sin(),
            p.y,
            p.x * zonal_shear.sin() + p.z * zonal_shear.cos(),
        );

        // Cyclonic eddy domain warp
        let cw1 = self.cloud_warp.warp_vec(sheared.scale(2.4), 3);
        let p_c1 = sheared.add(cw1.scale(0.38)).normalize();
        let cw2 = self.cloud_warp.warp_vec(p_c1.scale(6.2), 2);
        let p_c2 = p_c1.add(cw2.scale(0.16)).normalize();

        let macro_clouds = self.cloud_main.fbm(p_c2.scale(2.8), 5, 2.08, 0.54) * 0.5 + 0.5;
        let wisps = self.cloud_main.ridged(p_c2.scale(6.8), 4, 2.15, 0.5);
        let fine_puff = self.detail.fbm(p_c2.scale(18.0), 3, 2.1, 0.48) * 0.5 + 0.5;

        // ITCZ equatorial convergence + mid-latitude storm tracks (~45 deg), clearer subtropics (~24 deg)
        let itcz = (-((abs_lat - 0.05) / 0.14).powi(2)).exp() * 0.14;
        let storm_track = (-((abs_lat - 0.68) / 0.22).powi(2)).exp() * 0.16;
        let subtropic_clear = (-((abs_lat - 0.36) / 0.16).powi(2)).exp() * 0.12;

        let combined = macro_clouds * 0.62 + wisps * 0.26 + fine_puff * 0.12
            + itcz
            + storm_track
            - subtropic_clear;

        let threshold = 1.0 - params.cloud_coverage;
        let density = smoothstep(threshold - 0.06, threshold + 0.30, combined);

        // Delicate wispy ISS cloud edges so continents & ocean shelves shine cleanly through
        (density.powf(1.38) * 0.90).clamp(0.0, 1.0)
    }
}

pub fn generate(planet: &PlanetConfig, width: u32, height: u32) -> PlanetMaps {
    let params = EarthParams::from_planet(planet);
    let noise = EarthNoise::new(planet.seed);

    let mut albedo = RgbBuffer::new(width, height);
    let mut normal = RgbBuffer::new(width, height);
    let mut orm = RgbBuffer::new(width, height);
    let mut clouds = RgbaBuffer::new(width, height);

    // Texel angular step on unit sphere for crisp, uniform tangent-space normals
    let eps = (PI / height as f64) * 1.15;
    let normal_strength = 2.15;

    let row_len_rgb = (width as usize) * 3;
    let row_len_rgba = (width as usize) * 4;

    albedo
        .data
        .par_chunks_mut(row_len_rgb)
        .zip(normal.data.par_chunks_mut(row_len_rgb))
        .zip(orm.data.par_chunks_mut(row_len_rgb))
        .zip(clouds.data.par_chunks_mut(row_len_rgba))
        .enumerate()
        .for_each(|(py, (((alb_row, nrm_row), orm_row), cld_row))| {
            let v = (py as f64 + 0.5) / height as f64;

            for px in 0..width as usize {
                let u = (px as f64 + 0.5) / width as f64;
                let (p, east, north) = equirect_to_sphere_frame(u, v);

                let (elev, ridge, micro) = noise.elevation(p, &params);
                let abs_lat = p.y.abs();

                // Moisture & temperature fields on sphere
                let moisture = (noise.moisture.fbm(p.scale(3.1), 4, 2.05, 0.5) * 0.5 + 0.5)
                    .clamp(0.0, 1.0);
                let ice_edge_noise = noise.detail.fbm(p.scale(6.5), 3, 2.1, 0.5) * 0.09;
                let polar_ice = smoothstep(
                    params.ice_lat_start - 0.05,
                    params.ice_lat_start + 0.09,
                    abs_lat + ice_edge_noise,
                );

                // Biome albedo + physical ORM properties
                let (surface_lin, roughness, specular, ao);

                if elev <= 0.0 {
                    // Ocean bathymetry: deep abyssal -> pelagic -> turquoise continental shelf
                    let depth = (-elev).clamp(0.0, 0.85);
                    let shelf_t = 1.0 - smoothstep(0.0, 0.075, depth);
                    let deep_t = smoothstep(0.10, 0.55, depth);

                    let mut water = params.c_ocean.lerp(params.c_deep, deep_t);
                    water = water.lerp(params.c_shelf, shelf_t * 0.82);

                    // Subtle underwater bathymetry modulation
                    let bathy_var = 0.94 + 0.12 * (micro * 16.0 + 0.5).clamp(0.0, 1.0);
                    water = water.scale(bathy_var);

                    // Sea-ice shelves at extreme poles
                    let sea_ice = smoothstep(0.32, 0.72, polar_ice);
                    let sea_ice_col = params.c_snow.lerp(params.c_shelf, 0.12);

                    surface_lin = water.lerp(sea_ice_col, sea_ice);
                    // Razor-sharp ISS water glint roughness (0.10..0.16) vs frosted sea ice (0.50)
                    let swell_var = (noise.detail.sample(p.scale(32.0)) * 0.5 + 0.5) * 0.04;
                    roughness = lerp(0.105 + shelf_t * 0.045 + swell_var, 0.52, sea_ice);
                    specular = lerp(0.92, 0.42, sea_ice);
                    ao = lerp(1.0, 0.96, sea_ice);
                } else {
                    // Land biomes driven by latitude, elevation, and moisture
                    // Subtropical arid belt peaks around 20-32 deg latitude (sin ~ 0.34..0.53)
                    let desert_lat = (-((abs_lat - 0.40) / 0.21).powi(2)).exp();
                    let aridity = ((1.0 - moisture) * 0.65 + desert_lat * 0.55) * params.arid_strength;
                    let desert_t = smoothstep(0.46, 0.78, aridity);

                    // Lush equatorial/temperate forest -> olive savanna -> warm desert ochre
                    let lush_forest = params.c_forest.scale(0.76 + 0.32 * moisture);
                    let savanna = params.c_forest.lerp(params.c_desert, 0.45);
                    let veg_base = savanna.lerp(lush_forest, smoothstep(0.32, 0.72, moisture));
                    let mut land = veg_base.lerp(params.c_desert, desert_t);

                    // Subtle coastline sandy/coastal margin
                    let coast_t = 1.0 - smoothstep(0.0, 0.028, elev);
                    let coast_sand = params.c_desert.lerp(params.c_rock, 0.35);
                    land = land.lerp(coast_sand, coast_t * 0.45);

                    // Highland alpine rock & tectonic ridges
                    let highland_t = smoothstep(0.16, 0.42, elev + ridge * 0.18);
                    let alpine_rock = params.c_rock.lerp(params.c_desert, 0.22 * desert_t);
                    land = land.lerp(alpine_rock, highland_t * 0.85);

                    // Snow-capped mountain peaks + polar ice caps
                    let peak_snow = smoothstep(0.34, 0.52, elev + ridge * 0.12 + abs_lat * 0.16);
                    let snow_t = peak_snow.max(polar_ice);
                    land = land.lerp(params.c_snow, snow_t);

                    // Micro-albedo texture so continents look like crisp satellite photography
                    let micro_tex = 0.90 + 0.20 * (noise.detail.fbm(p.scale(26.0), 3, 2.2, 0.5) * 0.5 + 0.5);
                    surface_lin = land.scale(micro_tex);

                    // Matte continents (0.78..0.95) vs snow/glacier (0.48..0.58)
                    let base_rough = lerp(0.84, 0.94, desert_t * 0.6 + highland_t * 0.4);
                    roughness = lerp(base_rough, 0.50, snow_t);
                    specular = lerp(0.14, 0.38, snow_t);
                    // Ambient occlusion darker inside deep mountain valleys & gullies
                    let valley_ao = (1.0 - (1.0 - ridge) * highland_t * 0.28).clamp(0.65, 1.0);
                    ao = lerp(valley_ao, 0.98, snow_t * 0.7);
                }

                // Style-mode vibrancy adjustment (kept physically grounded)
                let graded_lin = if (params.vivid_boost - 1.0).abs() > 0.001 {
                    let luma = 0.2126 * surface_lin.r + 0.7152 * surface_lin.g + 0.0722 * surface_lin.b;
                    Rgb::new(
                        luma + (surface_lin.r - luma) * params.vivid_boost,
                        luma + (surface_lin.g - luma) * params.vivid_boost,
                        luma + (surface_lin.b - luma) * params.vivid_boost,
                    )
                } else {
                    surface_lin
                };
                // Soft toe so abyssal oceans keep readable blue bathymetry instead of crushing to black
                let final_srgb = lift_shadow_floor(graded_lin, 0.0085, 0.075).to_srgb();

                // Finite-difference spherical tangent-space normal
                let nrm_rgb = if elev <= -0.005 {
                    // Calm ocean with subtle wind capillary normal shimmer
                    let n_e = noise.detail.sample(p.add(east.scale(eps)).normalize().scale(36.0));
                    let n_w = noise.detail.sample(p.sub(east.scale(eps)).normalize().scale(36.0));
                    let n_n = noise.detail.sample(p.add(north.scale(eps)).normalize().scale(36.0));
                    let n_s = noise.detail.sample(p.sub(north.scale(eps)).normalize().scale(36.0));
                    let gx = (n_e - n_w) * 0.035;
                    let gy = (n_n - n_s) * 0.035;
                    encode_normal(-gx, -gy, 1.0)
                } else {
                    let p_e = p.add(east.scale(eps)).normalize();
                    let p_w = p.sub(east.scale(eps)).normalize();
                    let p_n = p.add(north.scale(eps)).normalize();
                    let p_s = p.sub(north.scale(eps)).normalize();

                    let h_e = noise.elevation(p_e, &params).0.max(0.0);
                    let h_w = noise.elevation(p_w, &params).0.max(0.0);
                    let h_n = noise.elevation(p_n, &params).0.max(0.0);
                    let h_s = noise.elevation(p_s, &params).0.max(0.0);

                    let d_east = (h_e - h_w) / (2.0 * eps);
                    let d_north = (h_n - h_s) / (2.0 * eps);
                    encode_normal(
                        -d_east * normal_strength * 0.028,
                        -d_north * normal_strength * 0.028,
                        1.0,
                    )
                };

                // Swirling clouds RGBA map
                let cloud_alpha = noise.sample_clouds(p, &params);
                // Subtle self-shading tint in thickest convective storm tops
                let cloud_shade = lerp(0.86, 1.0, smoothstep(0.15, 0.85, cloud_alpha));
                let cloud_srgb = params.c_clouds.scale(cloud_shade).to_srgb().to_u8();

                let i3 = px * 3;
                let alb_u8 = final_srgb.to_u8();
                alb_row[i3] = alb_u8[0];
                alb_row[i3 + 1] = alb_u8[1];
                alb_row[i3 + 2] = alb_u8[2];

                nrm_row[i3] = nrm_rgb[0];
                nrm_row[i3 + 1] = nrm_rgb[1];
                nrm_row[i3 + 2] = nrm_rgb[2];

                // ORM: R = AO, G = Roughness, B = Specular/Water Glint Mask
                orm_row[i3] = (ao.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                orm_row[i3 + 1] = (roughness.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                orm_row[i3 + 2] = (specular.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;

                let i4 = px * 4;
                cld_row[i4] = cloud_srgb[0];
                cld_row[i4 + 1] = cloud_srgb[1];
                cld_row[i4 + 2] = cloud_srgb[2];
                cld_row[i4 + 3] = (cloud_alpha.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            }
        });

    PlanetMaps {
        albedo,
        normal,
        orm,
        clouds: Some(clouds),
        rings: None,
    }
}

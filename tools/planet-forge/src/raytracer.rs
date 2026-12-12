use crate::blueprint::{BodyClass, PlanetConfig};
use crate::math::{
    equirect_to_sphere_frame, lerp, smoothstep, sphere_to_equirect, Rgb, Vec3,
};
use crate::sim::{PlanetMaps, RgbaBuffer};
use rayon::prelude::*;
use std::f64::consts::PI;

pub const RING_INNER_RADIUS: f64 = 1.32;
pub const RING_OUTER_RADIUS: f64 = 2.26;

struct RenderCamera {
    cam_pos: Vec3,
    half_extent: f64,
    light_dir: Vec3,
    tilt_rad: f64,
    pitch_rad: f64,
    spin_yaw: f64,
    atmo_col: Rgb,
    atmo_density: f64,
    is_earth: bool,
    is_gas: bool,
    has_rings: bool,
}

impl RenderCamera {
    fn for_planet(planet: &PlanetConfig) -> Self {
        // Choose dramatic camera pitch/roll so rings and continents/storms read clearly
        let tilt_rad = (planet.axial_tilt.clamp(-32.0, 32.0)).to_radians();
        let pitch_rad = if planet.has_rings {
            21.0_f64.to_radians()
        } else {
            11.0_f64.to_radians()
        };
        // Slight deterministic yaw so each planet shows an engaging hero face
        let spin_yaw = ((planet.seed % 360) as f64).to_radians() * 0.25 - 0.35;

        // Telephoto camera for realistic Hubble / ISS orthographic-like perspective
        let cam_z = 5.4;
        // Compute tight framing half-extent at z=0
        let half_extent = if planet.has_rings { 2.38 } else { 1.18 };

        // Dramatic 3/4 gibbous starlight (upper-left-front)
        let light_dir = Vec3::new(-0.72, 0.34, 0.60).normalize();

        Self {
            cam_pos: Vec3::new(0.0, 0.0, cam_z),
            half_extent,
            light_dir,
            tilt_rad,
            pitch_rad,
            spin_yaw,
            atmo_col: Rgb::from_hex(&planet.atmosphere_color).to_linear(),
            atmo_density: planet.atmosphere_density.clamp(0.0, 1.0),
            is_earth: planet.body_class == BodyClass::EarthLike,
            is_gas: planet.body_class == BodyClass::GasGiant,
            has_rings: planet.has_rings,
        }
    }

    /// Transform world vector into planet-local frame (undoing axial roll, camera pitch, and spin yaw)
    #[inline]
    fn world_to_local(&self, v: Vec3) -> Vec3 {
        v.rotate_z(-self.tilt_rad)
            .rotate_x(-self.pitch_rad)
            .rotate_y(-self.spin_yaw)
    }

    /// Transform planet-local vector back into world frame
    #[inline]
    fn local_to_world(&self, v: Vec3) -> Vec3 {
        v.rotate_y(self.spin_yaw)
            .rotate_x(self.pitch_rad)
            .rotate_z(self.tilt_rad)
    }
}

/// Raytrace a square transparent RGBA image of the planet + atmosphere + rings.
/// `ssaa` = supersamples per axis (e.g., 4 for 256x256 sprites, 2 for 800x800 previews).
pub fn render_planet_rgba(
    planet: &PlanetConfig,
    maps: &PlanetMaps,
    size: u32,
    ssaa: u32,
) -> RgbaBuffer {
    let cam = RenderCamera::for_planet(planet);
    let mut out = RgbaBuffer::new(size, size);
    let row_bytes = (size as usize) * 4;

    let inv_size = 1.0 / size as f64;
    let ss = ssaa.max(1);
    let inv_ss = 1.0 / ss as f64;
    let inv_samples = 1.0 / (ss * ss) as f64;

    out.data
        .par_chunks_mut(row_bytes)
        .enumerate()
        .for_each(|(py, row)| {
            for px in 0..size as usize {
                let mut acc_r = 0.0;
                let mut acc_g = 0.0;
                let mut acc_b = 0.0;
                let mut acc_a = 0.0;

                for sy in 0..ss {
                    let fy = (py as f64 + (sy as f64 + 0.5) * inv_ss) * inv_size;
                    let ndc_y = (0.5 - fy) * 2.0 * cam.half_extent;

                    for sx in 0..ss {
                        let fx = (px as f64 + (sx as f64 + 0.5) * inv_ss) * inv_size;
                        let ndc_x = (fx - 0.5) * 2.0 * cam.half_extent;

                        let target = Vec3::new(ndc_x, ndc_y, 0.0);
                        let ray_dir = target.sub(cam.cam_pos).normalize();

                        let (col, alpha) = trace_ray(&cam, maps, cam.cam_pos, ray_dir);
                        // Premultiplied accumulation for clean anti-aliased silhouettes
                        acc_r += col.r * alpha;
                        acc_g += col.g * alpha;
                        acc_b += col.b * alpha;
                        acc_a += alpha;
                    }
                }

                let a = (acc_a * inv_samples).clamp(0.0, 1.0);
                let (r, g, b) = if a > 1e-5 {
                    let unpremul = Rgb::new(
                        (acc_r * inv_samples) / a,
                        (acc_g * inv_samples) / a,
                        (acc_b * inv_samples) / a,
                    );
                    // Gentle filmic tone-curve (ACES-lite) to keep specular highlights crisp without clipping
                    let mapped = aces_filmic(unpremul).to_srgb();
                    (mapped.r, mapped.g, mapped.b)
                } else {
                    (0.0, 0.0, 0.0)
                };

                let idx = px * 4;
                row[idx] = (r.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                row[idx + 1] = (g.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                row[idx + 2] = (b.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                row[idx + 3] = (a * 255.0 + 0.5) as u8;
            }
        });

    out
}

#[inline]
fn aces_filmic(c: Rgb) -> Rgb {
    #[inline]
    fn curve(x: f64) -> f64 {
        let x = x.max(0.0);
        let a = 2.51;
        let b = 0.03;
        let c = 2.43;
        let d = 0.59;
        let e = 0.14;
        ((x * (a * x + b)) / (x * (c * x + d) + e)).clamp(0.0, 1.0)
    }
    Rgb::new(curve(c.r), curve(c.g), curve(c.b))
}

#[inline]
fn trace_ray(cam: &RenderCamera, maps: &PlanetMaps, ro: Vec3, rd: Vec3) -> (Rgb, f64) {
    // 1. Ray-sphere intersection (unit sphere centered at origin)
    let b = ro.dot(rd);
    let c = ro.dot(ro) - 1.0;
    let disc = b * b - c;
    let hit_sphere = if disc >= 0.0 {
        let t = -b - disc.sqrt();
        if t > 0.0 { Some(t) } else { None }
    } else {
        None
    };

    // Closest distance from ray to sphere center (for thin outer Rayleigh limb halo)
    let t_closest = (-b).max(0.0);
    let closest_pt = ro.add(rd.scale(t_closest));
    let closest_r = closest_pt.len();

    // 2. Ray-ring-plane intersection in planet local space (plane y = 0)
    let ring_hit = if cam.has_rings {
        if let Some(ref ring_buf) = maps.rings {
            let ro_l = cam.world_to_local(ro);
            let rd_l = cam.world_to_local(rd);
            if rd_l.y.abs() > 1e-6 {
                let t_ring = -ro_l.y / rd_l.y;
                if t_ring > 0.0 {
                    let hit_l = ro_l.add(rd_l.scale(t_ring));
                    let r = (hit_l.x * hit_l.x + hit_l.z * hit_l.z).sqrt();
                    if r >= RING_INNER_RADIUS && r <= RING_OUTER_RADIUS {
                        let u = (r - RING_INNER_RADIUS) / (RING_OUTER_RADIUS - RING_INNER_RADIUS);
                        let az = hit_l.z.atan2(hit_l.x) / (2.0 * PI) + 0.5;
                        let (rc_srgb, ra) = ring_buf.sample_bilinear(u, az, false);
                        if ra > 0.002 {
                            let hit_w = ro.add(rd.scale(t_ring));
                            let shadow = planet_shadow_on_ring(hit_w, cam.light_dir);
                            // Physically grounded icy ring albedo + eclipse shadow
                            let ring_lit = rc_srgb
                                .to_linear()
                                .scale(0.038 + 0.92 * shadow);
                            Some((t_ring, ring_lit, ra))
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        }
    } else {
        None
    };

    // Start with premultiplied RGBA accumulator (back-to-front compositing)
    let mut out_col = Rgb::new(0.0, 0.0, 0.0);
    let mut out_a = 0.0;

    // Back ring (behind sphere)
    if let Some((t_r, r_col, r_a)) = ring_hit {
        let is_behind = match hit_sphere {
            Some(t_s) => t_r > t_s,
            None => true,
        };
        if is_behind {
            out_col = r_col.scale(r_a);
            out_a = r_a;
        }
    }

    // Sphere surface + clouds + atmospheric limb
    if let Some(t_s) = hit_sphere {
        let hit_w = ro.add(rd.scale(t_s));
        let sphere_col = shade_sphere(cam, maps, hit_w, rd.scale(-1.0));
        // Opaque planet replaces background cleanly
        out_col = sphere_col;
        out_a = 1.0;
    } else if cam.atmo_density > 0.05 && closest_r > 1.0 && closest_r < 1.12 {
        // Thin physically-inspired Rayleigh outer limb glow (strictly on the lit limb!)
        let limb_dir = closest_pt.normalize();
        let sun_limb = smoothstep(-0.14, 0.42, limb_dir.dot(cam.light_dir));
        if sun_limb > 0.001 {
            let h = closest_r - 1.0;
            let scale_h = lerp(0.014, 0.034, cam.atmo_density);
            let glow_alpha = (-h / scale_h).exp() * cam.atmo_density * 0.52 * sun_limb;
            let glow_col = cam.atmo_col.scale(1.35 * sun_limb);
            // Over-composite atmospheric veil on top of back ring
            out_col = glow_col.scale(glow_alpha).add(out_col.scale(1.0 - glow_alpha));
            out_a = (glow_alpha + out_a * (1.0 - glow_alpha)).clamp(0.0, 1.0);
        }
    }

    // Front ring (in front of sphere)
    if let Some((t_r, r_col, r_a)) = ring_hit {
        if let Some(t_s) = hit_sphere {
            if t_r < t_s {
                out_col = r_col.scale(r_a).add(out_col.scale(1.0 - r_a));
                out_a = (r_a + out_a * (1.0 - r_a)).clamp(0.0, 1.0);
            }
        }
    }

    if out_a > 1e-6 {
        (out_col.scale(1.0 / out_a), out_a)
    } else {
        (Rgb::new(0.0, 0.0, 0.0), 0.0)
    }
}

/// Soft umbral + penumbral eclipse shadow cast by the unit sphere onto its ring plane
#[inline]
fn planet_shadow_on_ring(ring_pt_w: Vec3, light_dir: Vec3) -> f64 {
    let proj = ring_pt_w.dot(light_dir);
    if proj >= 0.0 {
        return 1.0; // Ring point is on the sunward side of the planet
    }
    let perp = ring_pt_w.sub(light_dir.scale(proj));
    let dist = perp.len();
    // Smooth penumbral edge (~2.5% of planetary radius)
    smoothstep(0.975, 1.028, dist)
}

/// Shadow transmittance cast by rings onto a surface point on the planet sphere
#[inline]
fn ring_shadow_on_planet(cam: &RenderCamera, maps: &PlanetMaps, hit_w: Vec3) -> f64 {
    if !cam.has_rings {
        return 1.0;
    }
    let Some(ref ring_buf) = maps.rings else {
        return 1.0;
    };
    let p_l = cam.world_to_local(hit_w);
    let l_l = cam.world_to_local(cam.light_dir);
    if l_l.y.abs() < 1e-6 {
        return 1.0;
    }
    let t = -p_l.y / l_l.y;
    if t <= 0.0 {
        return 1.0;
    }
    let hit_r = p_l.add(l_l.scale(t));
    let r = (hit_r.x * hit_r.x + hit_r.z * hit_r.z).sqrt();
    if r < RING_INNER_RADIUS || r > RING_OUTER_RADIUS {
        return 1.0;
    }
    let u = (r - RING_INNER_RADIUS) / (RING_OUTER_RADIUS - RING_INNER_RADIUS);
    let az = hit_r.z.atan2(hit_r.x) / (2.0 * PI) + 0.5;
    let (_, alpha) = ring_buf.sample_bilinear(u, az, false);
    (1.0 - alpha * 0.88).clamp(0.10, 1.0)
}

#[inline]
fn shade_sphere(cam: &RenderCamera, maps: &PlanetMaps, hit_w: Vec3, view_w: Vec3) -> Rgb {
    let n_geom = hit_w.normalize();
    let p_local = cam.world_to_local(n_geom).normalize();
    let (u, v) = sphere_to_equirect(p_local);

    // Sample PBR maps
    let albedo = maps.albedo.sample_bilinear_srgb(u, v).to_linear();
    let nrm_sample = maps.normal.sample_bilinear_linear(u, v);
    let orm = maps.orm.sample_bilinear_linear(u, v);

    let ao = orm.r;
    let roughness = orm.g.clamp(0.06, 0.99);
    let spec_mask = orm.b;

    // Reconstruct world-space perturbed normal using spherical tangent frame
    let (_, east_l, north_l) = equirect_to_sphere_frame(u, v);
    let tn_x = nrm_sample.r * 2.0 - 1.0;
    let tn_y = nrm_sample.g * 2.0 - 1.0;
    let tn_z = (nrm_sample.b * 2.0 - 1.0).max(0.05);
    let n_local = east_l
        .scale(tn_x)
        .add(north_l.scale(tn_y))
        .add(p_local.scale(tn_z))
        .normalize();
    let n_world = cam.local_to_world(n_local).normalize();

    let n_dot_l_geom = n_geom.dot(cam.light_dir);
    let n_dot_l = n_world.dot(cam.light_dir).max(0.0);
    let n_dot_v = n_geom.dot(view_w).max(0.001);

    // Soft terminator guard so bumped normals cannot light deep inside the night side
    let terminator_guard = smoothstep(-0.08, 0.14, n_dot_l_geom);
    let ring_vis = ring_shadow_on_planet(cam, maps, hit_w);

    // Cloud shadow on terrain/oceans (Earth-like worlds)
    let mut cloud_shadow = 1.0;
    let mut cloud_sample: Option<(Rgb, f64)> = None;
    if let Some(ref cld_buf) = maps.clouds {
        let (cc_srgb, ca) = cld_buf.sample_bilinear(u, v, true);
        cloud_sample = Some((cc_srgb.to_linear(), ca));

        // Offset along light direction at cloud altitude ~0.015 R to project crisp soft cloud shadows
        let shadow_pt_l = cam
            .world_to_local(hit_w.add(cam.light_dir.scale(0.018)))
            .normalize();
        let (su, sv) = sphere_to_equirect(shadow_pt_l);
        let (_, shadow_ca) = cld_buf.sample_bilinear(su, sv, true);
        cloud_shadow = 1.0 - shadow_ca * 0.62;
    }

    // Physically grounded diffuse response:
    // Gas giants & dusty dwarfs exhibit softer limb darkening (Lommel-Seeliger / Minnaert blend)
    let diffuse_term = if cam.is_gas {
        n_dot_l.powf(0.82) * 1.14
    } else if cam.is_earth {
        n_dot_l * 1.18
    } else {
        // Rocky airless dwarf: crisp Lommel-Seeliger-like grazing relief
        let ls = n_dot_l / (n_dot_l + n_dot_v * 0.35 + 0.08);
        lerp(n_dot_l * 1.15, ls * 1.25, 0.35)
    };

    let sun_energy = diffuse_term * terminator_guard * ring_vis * cloud_shadow;

    // GGX specular glint (dramatic crisp ISS sun glint on oceans!)
    let half_vec = cam.light_dir.add(view_w).normalize();
    let n_dot_h = n_world.dot(half_vec).max(0.0);
    let a = roughness * roughness;
    let a2 = a * a;
    let denom = n_dot_h * n_dot_h * (a2 - 1.0) + 1.0;
    let ggx_d = a2 / (PI * denom * denom + 1e-6);
    let v_dot_h = view_w.dot(half_vec).max(0.0);
    let f0 = lerp(0.025, 0.095, spec_mask);
    let fresnel_spec = f0 + (1.0 - f0) * (1.0 - v_dot_h).powi(5);
    let spec_strength = if cam.is_earth {
        // Crisp ISS orbital solar glint over low-roughness oceans
        (ggx_d * fresnel_spec * spec_mask * 1.55).min(3.4)
    } else {
        (ggx_d * fresnel_spec * spec_mask * 0.14).min(0.30)
    };
    let sun_spec_col = Rgb::new(1.0, 0.97, 0.91).scale(spec_strength * terminator_guard * ring_vis * cloud_shadow * n_dot_l.sqrt());

    // Gentle deep-space ambient fill so the night side & dark oceans stay legible in small HUD icons
    // (soft wrap toward the terminator so the fill fades in smoothly instead of a flat floor)
    let ambient_wrap = lerp(0.022, 0.034, smoothstep(-0.6, 0.15, n_dot_l_geom));
    let ambient = albedo.scale(ambient_wrap * ao);
    let sun_tint = Rgb::new(1.04, 1.01, 0.96);
    let mut color = ambient
        .add(albedo.mul(sun_tint).scale(sun_energy * ao))
        .add(sun_spec_col);

    // Composite elevated cloud deck on top of surface
    if let Some((cloud_lin, ca)) = cloud_sample {
        if ca > 0.002 {
            // Clouds wrap slightly softer over the terminator and catch faint warm twilight blush
            let cld_lit = smoothstep(-0.10, 0.95, n_dot_l_geom).powf(0.88) * 1.16 * ring_vis;
            let twilight = (-((n_dot_l_geom - 0.04) / 0.14).powi(2)).exp() * 0.22;
            let cld_tint = Rgb::new(1.02 + twilight * 0.65, 1.00 + twilight * 0.12, 0.97 - twilight * 0.35);
            let cld_col = cloud_lin.mul(cld_tint).scale(cld_lit).add(cloud_lin.scale(0.020));
            color = color.lerp(cld_col, ca);
        }
    }

    // Thin Rayleigh atmospheric scattering veil & Fresnel limb on the sunlit hemisphere
    if cam.atmo_density > 0.04 {
        let fresnel = (1.0 - n_dot_v).powf(3.6);
        let sun_scatter = smoothstep(-0.14, 0.45, n_dot_l_geom);
        // Subtle blue-sky aerial perspective near grazing angles (just like ISS limb photos)
        let limb_intensity = fresnel * cam.atmo_density * 0.78 * sun_scatter;
        let haze_veil = (0.045 * cam.atmo_density) * sun_scatter * (1.0 - n_dot_v).powf(1.4);
        let twilight_band = (-((n_dot_l_geom - 0.01) / 0.11).powi(2)).exp() * cam.atmo_density * 0.16 * fresnel;
        let twilight_col = Rgb::new(0.95, 0.38, 0.14);

        color = color
            .add(cam.atmo_col.scale(limb_intensity + haze_veil))
            .add(twilight_col.scale(twilight_band));
    }

    color
}

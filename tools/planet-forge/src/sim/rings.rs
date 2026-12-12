use crate::blueprint::PlanetConfig;
use crate::math::{lerp, smoothstep, Noise3D, Rgb, SplitMix64, Vec3};
use crate::sim::{lift_shadow_floor, RgbaBuffer};
use std::f64::consts::PI;

/// Generates a Cassini-inspired 1D radial RGBA ring strip (u = radial 0..1 from inner to outer edge,
/// v = subtle seamlessly periodic azimuthal density modulation).
pub fn generate(planet: &PlanetConfig, width: u32, height: u32) -> RgbaBuffer {
    let mut rng = SplitMix64::new(planet.seed ^ 0xC455_1711);
    let noise = Noise3D::new(planet.seed ^ 0xA831_5E29);

    let c_inner = Rgb::from_hex(&planet.palette.ring_inner).to_linear();
    let c_outer = Rgb::from_hex(&planet.palette.ring_outer).to_linear();
    let c_accent = Rgb::from_hex(&planet.palette.accent).to_linear();
    let c_hi = Rgb::from_hex(&planet.palette.highlight).to_linear();

    // Seeded resonant division positions (Cassini-like main gap + Encke-like outer gap)
    let cassini_pos = rng.range(0.56, 0.65);
    let cassini_w = rng.range(0.042, 0.068);
    let encke_pos = rng.range(0.82, 0.88);
    let encke_w = rng.range(0.012, 0.022);
    let inner_gap_pos = rng.range(0.24, 0.30);
    let inner_gap_w = rng.range(0.012, 0.020);
    let phase1 = rng.range(0.0, 2.0 * PI);
    let phase2 = rng.range(0.0, 2.0 * PI);

    let mut buf = RgbaBuffer::new(width, height);

    for px in 0..width {
        let r = (px as f64 + 0.5) / width as f64; // [0, 1] radial

        // Soft inner edge and crisp outer F-ring shepherd thread
        let inner_fade = smoothstep(0.0, 0.06, r);
        let outer_fade = 1.0 - smoothstep(0.92, 0.99, r);

        // C-ring (translucent inner crepe), B-ring (dense bright core), A-ring (structured outer)
        let c_ring = smoothstep(0.02, 0.14, r) * (1.0 - smoothstep(0.22, 0.28, r)) * 0.36;
        let b_ring = smoothstep(0.24, 0.32, r) * (1.0 - smoothstep(cassini_pos - cassini_w, cassini_pos, r)) * 0.92;
        let a_ring = smoothstep(cassini_pos + cassini_w * 0.5, cassini_pos + cassini_w * 1.1, r)
            * (1.0 - smoothstep(0.89, 0.94, r))
            * 0.68;
        // Narrow outer F-ring shepherd filament
        let f_ring = (-((r - 0.965) / 0.0075).powi(2)).exp() * 0.52;

        // Multi-scale concentric density wavelets
        let w_coarse = noise.fbm(Vec3::new(r * 14.0, phase1, 1.3), 4, 2.1, 0.52) * 0.5 + 0.5;
        let w_fine = (r * 145.0 + phase1).sin() * 0.5 + 0.5;
        let w_micro = (r * 370.0 + phase2).cos() * 0.5 + 0.5;
        let ringlets = 0.52 + 0.30 * w_coarse + 0.12 * w_fine + 0.06 * w_micro;

        let mut alpha = (c_ring + b_ring + a_ring) * ringlets + f_ring;
        alpha *= inner_fade * outer_fade;

        // Carve crisp resonant gaps (zero optical depth)
        let cassini_cut = 1.0 - (-((r - cassini_pos) / (cassini_w * 0.55)).powi(6)).exp();
        let encke_cut = 1.0 - (-((r - encke_pos) / (encke_w * 0.6)).powi(4)).exp();
        let inner_cut = 1.0 - (-((r - inner_gap_pos) / (inner_gap_w * 0.6)).powi(4)).exp();
        alpha *= cassini_cut * encke_cut * inner_cut;
        alpha = alpha.clamp(0.0, 0.95);

        // Radial mineral & water-ice albedo variation
        let mut base_col = c_inner.lerp(c_outer, smoothstep(0.18, 0.88, r));
        base_col = base_col.lerp(c_hi, (w_fine * 0.45 + w_coarse * 0.35) * 0.36);
        base_col = base_col.lerp(c_accent, smoothstep(0.65, 0.95, w_coarse) * 0.16);
        // Inner C-ring is slightly dustier/darker
        base_col = base_col.scale(lerp(0.68, 1.04, smoothstep(0.12, 0.34, r)));
        // Soft toe so the dusty C-ring keeps a readable tint instead of a muddy near-black band
        base_col = lift_shadow_floor(base_col, 0.010, 0.090);

        for py in 0..height {
            let theta = (py as f64 / height as f64) * 2.0 * PI;
            // Seamlessly periodic azimuthal micro-clumping
            let clumping = noise.sample(Vec3::new(r * 28.0, theta.cos() * 1.4, theta.sin() * 1.4)) * 0.06;
            let row_col = base_col.scale(1.0 + clumping).to_srgb().to_u8();
            let row_alpha = ((alpha * (1.0 + clumping * 0.8)).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;

            let idx = ((py * width + px) as usize) * 4;
            buf.data[idx] = row_col[0];
            buf.data[idx + 1] = row_col[1];
            buf.data[idx + 2] = row_col[2];
            buf.data[idx + 3] = row_alpha;
        }
    }

    buf
}

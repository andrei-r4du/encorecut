pub mod dwarf;
pub mod earth;
pub mod gas_giant;
pub mod rings;

use crate::blueprint::{BodyClass, PlanetConfig};
use crate::math::{lerp, Rgb};

#[derive(Clone)]
pub struct RgbBuffer {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl RgbBuffer {
    pub fn new(width: u32, height: u32) -> Self {
        Self {
            width,
            height,
            data: vec![0u8; (width as usize) * (height as usize) * 3],
        }
    }

    #[inline]
    pub fn sample_bilinear_srgb(&self, u: f64, v: f64) -> Rgb {
        let w = self.width as f64;
        let h = self.height as f64;
        let fx = u.rem_euclid(1.0) * w - 0.5;
        let fy = v.clamp(0.0, 1.0) * h - 0.5;

        let x0 = (fx.floor() as i64).rem_euclid(self.width as i64) as u32;
        let x1 = (x0 + 1) % self.width;
        let y0 = (fy.floor() as i64).clamp(0, self.height as i64 - 1) as u32;
        let y1 = (y0 + 1).min(self.height - 1);

        let tx = fx - fx.floor();
        let ty = fy - fy.floor();

        let c00 = self.get_rgb(x0, y0);
        let c10 = self.get_rgb(x1, y0);
        let c01 = self.get_rgb(x0, y1);
        let c11 = self.get_rgb(x1, y1);

        let top = c00.lerp(c10, tx);
        let bot = c01.lerp(c11, tx);
        top.lerp(bot, ty)
    }

    #[inline]
    pub fn sample_bilinear_linear(&self, u: f64, v: f64) -> Rgb {
        let w = self.width as f64;
        let h = self.height as f64;
        let fx = u.rem_euclid(1.0) * w - 0.5;
        let fy = v.clamp(0.0, 1.0) * h - 0.5;

        let x0 = (fx.floor() as i64).rem_euclid(self.width as i64) as u32;
        let x1 = (x0 + 1) % self.width;
        let y0 = (fy.floor() as i64).clamp(0, self.height as i64 - 1) as u32;
        let y1 = (y0 + 1).min(self.height - 1);

        let tx = fx - fx.floor();
        let ty = fy - fy.floor();

        let c00 = self.get_rgb(x0, y0);
        let c10 = self.get_rgb(x1, y0);
        let c01 = self.get_rgb(x0, y1);
        let c11 = self.get_rgb(x1, y1);

        let top = c00.lerp(c10, tx);
        let bot = c01.lerp(c11, tx);
        top.lerp(bot, ty)
    }

    #[inline]
    pub fn get_rgb(&self, x: u32, y: u32) -> Rgb {
        let idx = ((y * self.width + x) as usize) * 3;
        Rgb::new(
            self.data[idx] as f64 / 255.0,
            self.data[idx + 1] as f64 / 255.0,
            self.data[idx + 2] as f64 / 255.0,
        )
    }
}

#[derive(Clone)]
pub struct RgbaBuffer {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl RgbaBuffer {
    pub fn new(width: u32, height: u32) -> Self {
        Self {
            width,
            height,
            data: vec![0u8; (width as usize) * (height as usize) * 4],
        }
    }

    #[inline]
    pub fn sample_bilinear(&self, u: f64, v: f64, wrap_u: bool) -> (Rgb, f64) {
        let w = self.width as f64;
        let h = self.height as f64;
        let fx = if wrap_u {
            u.rem_euclid(1.0) * w - 0.5
        } else {
            u.clamp(0.0, 1.0) * w - 0.5
        };
        let fy = v.clamp(0.0, 1.0) * h - 0.5;

        let (x0, x1) = if wrap_u {
            let a = (fx.floor() as i64).rem_euclid(self.width as i64) as u32;
            (a, (a + 1) % self.width)
        } else {
            let a = (fx.floor() as i64).clamp(0, self.width as i64 - 1) as u32;
            (a, (a + 1).min(self.width - 1))
        };
        let y0 = (fy.floor() as i64).clamp(0, self.height as i64 - 1) as u32;
        let y1 = (y0 + 1).min(self.height - 1);

        let tx = (fx - fx.floor()).clamp(0.0, 1.0);
        let ty = (fy - fy.floor()).clamp(0.0, 1.0);

        let (c00, a00) = self.get_rgba(x0, y0);
        let (c10, a10) = self.get_rgba(x1, y0);
        let (c01, a01) = self.get_rgba(x0, y1);
        let (c11, a11) = self.get_rgba(x1, y1);

        let top_c = c00.lerp(c10, tx);
        let bot_c = c01.lerp(c11, tx);
        let top_a = lerp(a00, a10, tx);
        let bot_a = lerp(a01, a11, tx);

        (top_c.lerp(bot_c, ty), lerp(top_a, bot_a, ty))
    }

    #[inline]
    pub fn get_rgba(&self, x: u32, y: u32) -> (Rgb, f64) {
        let idx = ((y * self.width + x) as usize) * 4;
        (
            Rgb::new(
                self.data[idx] as f64 / 255.0,
                self.data[idx + 1] as f64 / 255.0,
                self.data[idx + 2] as f64 / 255.0,
            ),
            self.data[idx + 3] as f64 / 255.0,
        )
    }
}

/// Hue-preserving soft "toe" lift of the darkest linear-albedo luminance.
///
/// Luminance below `knee` is raised by up to `floor` (at L = 0) along a quadratic toe that
/// meets the identity curve at `knee` with matching slope (C1-continuous, strictly monotonic
/// when `floor < knee / 2`), so deep oceans, crater floors, and gas-giant troughs keep readable
/// color & texture under WebGL lighting while mid-tones and highlights are untouched.
#[inline]
pub fn lift_shadow_floor(col: Rgb, floor: f64, knee: f64) -> Rgb {
    let c = col.clamp01();
    let luma = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    if luma >= knee {
        return c;
    }
    let t = 1.0 - luma / knee;
    let lifted = luma + floor * t * t;
    if luma > 1e-4 {
        // Scale chroma with luminance (capped so near-black pixels don't explode in saturation)
        let ratio = (lifted / luma).min(4.0);
        let scaled = c.scale(ratio);
        let scaled_luma = luma * ratio;
        // Make up any remaining shortfall with a neutral fill
        let residual = (lifted - scaled_luma).max(0.0);
        scaled.add(Rgb::new(residual, residual, residual)).clamp01()
    } else {
        Rgb::new(lifted, lifted, lifted)
    }
}

pub struct PlanetMaps {
    pub albedo: RgbBuffer,
    pub normal: RgbBuffer,
    pub orm: RgbBuffer,
    pub clouds: Option<RgbaBuffer>,
    pub rings: Option<RgbaBuffer>,
}

pub fn generate_planet_maps(planet: &PlanetConfig, width: u32, height: u32) -> PlanetMaps {
    let mut maps = match planet.body_class {
        BodyClass::EarthLike => earth::generate(planet, width, height),
        BodyClass::GasGiant => gas_giant::generate(planet, width, height),
        BodyClass::Dwarf => dwarf::generate(planet, width, height),
    };

    if planet.has_rings {
        maps.rings = Some(rings::generate(planet, 1024, 32));
    }

    maps
}

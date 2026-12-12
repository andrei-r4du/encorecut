use std::f64::consts::PI;

#[derive(Debug, Clone, Copy, Default)]
pub struct Vec3 {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

impl Vec3 {
    #[inline]
    pub const fn new(x: f64, y: f64, z: f64) -> Self {
        Self { x, y, z }
    }

    #[inline]
    pub fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y, self.z + o.z)
    }

    #[inline]
    pub fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y, self.z - o.z)
    }

    #[inline]
    pub fn scale(self, s: f64) -> Self {
        Self::new(self.x * s, self.y * s, self.z * s)
    }

    #[inline]
    pub fn dot(self, o: Self) -> f64 {
        self.x * o.x + self.y * o.y + self.z * o.z
    }

    #[inline]
    pub fn cross(self, o: Self) -> Self {
        Self::new(
            self.y * o.z - self.z * o.y,
            self.z * o.x - self.x * o.z,
            self.x * o.y - self.y * o.x,
        )
    }

    #[inline]
    pub fn len_sq(self) -> f64 {
        self.dot(self)
    }

    #[inline]
    pub fn len(self) -> f64 {
        self.len_sq().sqrt()
    }

    #[inline]
    pub fn normalize(self) -> Self {
        let l = self.len();
        if l > 1e-12 {
            self.scale(1.0 / l)
        } else {
            Self::new(0.0, 1.0, 0.0)
        }
    }

    #[inline]
    pub fn rotate_x(self, rad: f64) -> Self {
        let (s, c) = rad.sin_cos();
        Self::new(self.x, self.y * c - self.z * s, self.y * s + self.z * c)
    }

    #[inline]
    pub fn rotate_y(self, rad: f64) -> Self {
        let (s, c) = rad.sin_cos();
        Self::new(self.x * c + self.z * s, self.y, -self.x * s + self.z * c)
    }

    #[inline]
    pub fn rotate_z(self, rad: f64) -> Self {
        let (s, c) = rad.sin_cos();
        Self::new(self.x * c - self.y * s, self.x * s + self.y * c, self.z)
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct Rgb {
    pub r: f64,
    pub g: f64,
    pub b: f64,
}

impl Rgb {
    #[inline]
    pub const fn new(r: f64, g: f64, b: f64) -> Self {
        Self { r, g, b }
    }

    pub fn from_hex(hex: &str) -> Self {
        let h = hex.trim().trim_start_matches('#');
        if h.len() != 6 {
            return Self::new(0.5, 0.5, 0.5);
        }
        let r = u8::from_str_radix(&h[0..2], 16).unwrap_or(128) as f64 / 255.0;
        let g = u8::from_str_radix(&h[2..4], 16).unwrap_or(128) as f64 / 255.0;
        let b = u8::from_str_radix(&h[4..6], 16).unwrap_or(128) as f64 / 255.0;
        Self::new(r, g, b)
    }

    #[inline]
    pub fn to_linear(self) -> Self {
        Self::new(
            srgb_to_linear(self.r),
            srgb_to_linear(self.g),
            srgb_to_linear(self.b),
        )
    }

    #[inline]
    pub fn to_srgb(self) -> Self {
        Self::new(
            linear_to_srgb(self.r),
            linear_to_srgb(self.g),
            linear_to_srgb(self.b),
        )
    }

    #[inline]
    pub fn lerp(self, o: Self, t: f64) -> Self {
        let t = t.clamp(0.0, 1.0);
        Self::new(
            self.r + (o.r - self.r) * t,
            self.g + (o.g - self.g) * t,
            self.b + (o.b - self.b) * t,
        )
    }

    #[inline]
    pub fn add(self, o: Self) -> Self {
        Self::new(self.r + o.r, self.g + o.g, self.b + o.b)
    }

    #[inline]
    pub fn mul(self, o: Self) -> Self {
        Self::new(self.r * o.r, self.g * o.g, self.b * o.b)
    }

    #[inline]
    pub fn scale(self, s: f64) -> Self {
        Self::new(self.r * s, self.g * s, self.b * s)
    }

    #[inline]
    pub fn clamp01(self) -> Self {
        Self::new(
            self.r.clamp(0.0, 1.0),
            self.g.clamp(0.0, 1.0),
            self.b.clamp(0.0, 1.0),
        )
    }

    #[inline]
    pub fn to_u8(self) -> [u8; 3] {
        [
            (self.r.clamp(0.0, 1.0) * 255.0 + 0.5) as u8,
            (self.g.clamp(0.0, 1.0) * 255.0 + 0.5) as u8,
            (self.b.clamp(0.0, 1.0) * 255.0 + 0.5) as u8,
        ]
    }
}

#[inline]
pub fn srgb_to_linear(c: f64) -> f64 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

#[inline]
pub fn linear_to_srgb(c: f64) -> f64 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.0031308 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

#[inline]
pub fn smoothstep(edge0: f64, edge1: f64, x: f64) -> f64 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline]
pub fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

/// Convert equirectangular pixel center (u, v) in [0, 1]^2 to unit sphere point and orthonormal
/// tangent frame (east = +u, north = -v).
#[inline]
pub fn equirect_to_sphere_frame(u: f64, v: f64) -> (Vec3, Vec3, Vec3) {
    let lon = (u - 0.5) * 2.0 * PI;
    let lat = (0.5 - v) * PI;
    let (sin_lon, cos_lon) = lon.sin_cos();
    let (sin_lat, cos_lat) = lat.sin_cos();

    let p = Vec3::new(cos_lat * cos_lon, sin_lat, cos_lat * sin_lon);
    // Tangent along increasing longitude (+u / East)
    let east = Vec3::new(-sin_lon, 0.0, cos_lon);
    // Tangent along increasing latitude (-v / North), exact unit length everywhere
    let north = Vec3::new(-sin_lat * cos_lon, cos_lat, -sin_lat * sin_lon);
    (p, east, north)
}

/// Inverse mapping from unit sphere point p to equirectangular (u, v) in [0, 1]^2.
#[inline]
pub fn sphere_to_equirect(p: Vec3) -> (f64, f64) {
    let lon = p.z.atan2(p.x); // [-PI, PI]
    let lat = p.y.clamp(-1.0, 1.0).asin(); // [-PI/2, PI/2]
    let u = (lon / (2.0 * PI) + 0.5).rem_euclid(1.0);
    let v = (0.5 - lat / PI).clamp(0.0, 1.0);
    (u, v)
}

/// Fast deterministic PRNG (SplitMix64)
#[derive(Debug, Clone)]
pub struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    pub fn new(seed: u64) -> Self {
        Self {
            state: seed ^ 0x9E37_79B9_7F4A_7C15,
        }
    }

    #[inline]
    pub fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    #[inline]
    pub fn next_f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 * (1.0 / ((1u64 << 53) as f64))
    }

    #[inline]
    pub fn range(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.next_f64()
    }

    /// Uniform random unit vector on S^2
    pub fn unit_sphere(&mut self) -> Vec3 {
        let z = self.range(-1.0, 1.0);
        let a = self.range(0.0, 2.0 * PI);
        let r = (1.0 - z * z).max(0.0).sqrt();
        Vec3::new(r * a.cos(), z, r * a.sin())
    }
}

/// Fast 3D Gradient Noise (quintic Perlin on infinite 3D lattice, zero directional bias)
#[derive(Clone)]
pub struct Noise3D {
    perm: [u8; 512],
}

impl Noise3D {
    pub fn new(seed: u64) -> Self {
        let mut rng = SplitMix64::new(seed);
        let mut p = [0u8; 256];
        for (i, slot) in p.iter_mut().enumerate() {
            *slot = i as u8;
        }
        for i in (1..256).rev() {
            let j = (rng.next_u64() as usize) % (i + 1);
            p.swap(i, j);
        }
        let mut perm = [0u8; 512];
        for i in 0..512 {
            perm[i] = p[i & 255];
        }
        Self { perm }
    }

    #[inline]
    fn fade(t: f64) -> f64 {
        t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
    }

    #[inline]
    fn grad(hash: u8, x: f64, y: f64, z: f64) -> f64 {
        // 12 edges of a cube (Ken Perlin's improved gradients)
        match hash & 15 {
            0 => x + y,
            1 => -x + y,
            2 => x - y,
            3 => -x - y,
            4 => x + z,
            5 => -x + z,
            6 => x - z,
            7 => -x - z,
            8 => y + z,
            9 => -y + z,
            10 => y - z,
            11 => -y - z,
            12 => y + x,
            13 => -y + z,
            14 => y - x,
            _ => -y - z,
        }
    }

    /// Returns smooth gradient noise approximately in [-1.0, 1.0]
    #[inline]
    pub fn sample(&self, p: Vec3) -> f64 {
        let xi = p.x.floor() as i32;
        let yi = p.y.floor() as i32;
        let zi = p.z.floor() as i32;

        let xf = p.x - xi as f64;
        let yf = p.y - yi as f64;
        let zf = p.z - zi as f64;

        let u = Self::fade(xf);
        let v = Self::fade(yf);
        let w = Self::fade(zf);

        let x0 = (xi & 255) as usize;
        let y0 = (yi & 255) as usize;
        let z0 = (zi & 255) as usize;

        let a = self.perm[x0] as usize + y0;
        let aa = self.perm[a] as usize + z0;
        let ab = self.perm[a + 1] as usize + z0;
        let b = self.perm[x0 + 1] as usize + y0;
        let ba = self.perm[b] as usize + z0;
        let bb = self.perm[b + 1] as usize + z0;

        let x1 = lerp(
            Self::grad(self.perm[aa], xf, yf, zf),
            Self::grad(self.perm[ba], xf - 1.0, yf, zf),
            u,
        );
        let x2 = lerp(
            Self::grad(self.perm[ab], xf, yf - 1.0, zf),
            Self::grad(self.perm[bb], xf - 1.0, yf - 1.0, zf),
            u,
        );
        let y1 = lerp(x1, x2, v);

        let x3 = lerp(
            Self::grad(self.perm[aa + 1], xf, yf, zf - 1.0),
            Self::grad(self.perm[ba + 1], xf - 1.0, yf, zf - 1.0),
            u,
        );
        let x4 = lerp(
            Self::grad(self.perm[ab + 1], xf, yf - 1.0, zf - 1.0),
            Self::grad(self.perm[bb + 1], xf - 1.0, yf - 1.0, zf - 1.0),
            u,
        );
        let y2 = lerp(x3, x4, v);

        lerp(y1, y2, w)
    }

    /// Standard Fractional Brownian Motion in approximately [-1, 1]
    #[inline]
    pub fn fbm(&self, p: Vec3, octaves: usize, lacunarity: f64, gain: f64) -> f64 {
        let mut amp = 0.5;
        let mut freq = 1.0;
        let mut sum = 0.0;
        let mut norm = 0.0;
        for i in 0..octaves {
            // Subtle irrational offset per octave breaks lattice alignment
            let offset = Vec3::new(i as f64 * 17.13, i as f64 * 31.71, i as f64 * 47.29);
            sum += amp * self.sample(p.scale(freq).add(offset));
            norm += amp;
            freq *= lacunarity;
            amp *= gain;
        }
        if norm > 0.0 {
            sum / norm
        } else {
            0.0
        }
    }

    /// Ridged multifractal noise in [0, 1] — ideal for tectonic mountains, scarps, & cloud filaments
    #[inline]
    pub fn ridged(&self, p: Vec3, octaves: usize, lacunarity: f64, gain: f64) -> f64 {
        let mut amp = 0.5;
        let mut freq = 1.0;
        let mut weight = 1.0;
        let mut sum = 0.0;
        let mut norm = 0.0;
        for i in 0..octaves {
            let offset = Vec3::new(i as f64 * 23.41, i as f64 * 11.83, i as f64 * 37.97);
            let mut n = 1.0 - self.sample(p.scale(freq).add(offset)).abs();
            n = n * n * weight;
            weight = (n * 1.85).clamp(0.15, 1.0);
            sum += n * amp;
            norm += amp;
            freq *= lacunarity;
            amp *= gain;
        }
        if norm > 0.0 {
            (sum / norm).clamp(0.0, 1.0)
        } else {
            0.0
        }
    }

    /// 3D domain-warp displacement vector
    #[inline]
    pub fn warp_vec(&self, p: Vec3, octaves: usize) -> Vec3 {
        let wx = self.fbm(p.add(Vec3::new(5.2, 1.3, 8.7)), octaves, 2.04, 0.5);
        let wy = self.fbm(p.add(Vec3::new(19.4, 7.8, 2.1)), octaves, 2.04, 0.5);
        let wz = self.fbm(p.add(Vec3::new(11.1, 27.6, 14.3)), octaves, 2.04, 0.5);
        Vec3::new(wx, wy, wz)
    }
}

/// Encode a tangent-space normal (nx, ny, nz) to RGB8 [0..255]
#[inline]
pub fn encode_normal(nx: f64, ny: f64, nz: f64) -> [u8; 3] {
    let n = Vec3::new(nx, ny, nz).normalize();
    [
        ((n.x * 0.5 + 0.5).clamp(0.0, 1.0) * 255.0 + 0.5) as u8,
        ((n.y * 0.5 + 0.5).clamp(0.0, 1.0) * 255.0 + 0.5) as u8,
        ((n.z * 0.5 + 0.5).clamp(0.0, 1.0) * 255.0 + 0.5) as u8,
    ]
}

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MultiverseBlueprint {
    pub version: u32,
    pub name: String,
    pub universes: Vec<UniverseConfig>,
    #[serde(default)]
    pub connections: Vec<ConnectionConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UniverseConfig {
    pub id: String,
    pub name: String,
    pub subtitle: String,
    pub role: String,
    pub seed: u64,
    pub position: Vec2Pos,
    pub star_color: String,
    pub accent_color: String,
    pub planets: Vec<PlanetConfig>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Vec2Pos {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Importance {
    Primary,
    Secondary,
    Utility,
}

impl Importance {
    pub fn as_str(&self) -> &'static str {
        match self {
            Importance::Primary => "primary",
            Importance::Secondary => "secondary",
            Importance::Utility => "utility",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BodyClass {
    EarthLike,
    GasGiant,
    Dwarf,
}

impl BodyClass {
    pub fn as_str(&self) -> &'static str {
        match self {
            BodyClass::EarthLike => "earth-like",
            BodyClass::GasGiant => "gas-giant",
            BodyClass::Dwarf => "dwarf",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum StyleMode {
    IssRealistic,
    HubbleVivid,
    Balanced,
}

impl StyleMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            StyleMode::IssRealistic => "iss-realistic",
            StyleMode::HubbleVivid => "hubble-vivid",
            StyleMode::Balanced => "balanced",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteConfig {
    pub primary: String,
    pub secondary: String,
    pub tertiary: String,
    pub accent: String,
    pub highlight: String,
    pub deep: String,
    #[serde(default = "default_clouds_hex")]
    pub clouds: String,
    #[serde(default = "default_ring_inner_hex")]
    pub ring_inner: String,
    #[serde(default = "default_ring_outer_hex")]
    pub ring_outer: String,
}

fn default_clouds_hex() -> String {
    "#F4F7FA".to_string()
}

fn default_ring_inner_hex() -> String {
    "#DDD0BC".to_string()
}

fn default_ring_outer_hex() -> String {
    "#96AAB8".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoonConfig {
    pub id: String,
    pub name: String,
    pub route: String,
    pub orbit_radius: f64,
    pub orbit_angle: f64,
    pub radius_scale: f64,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanetConfig {
    pub id: String,
    pub name: String,
    pub route: String,
    pub importance: Importance,
    pub body_class: BodyClass,
    pub style_mode: StyleMode,
    pub seed: u64,
    pub palette: PaletteConfig,
    pub has_rings: bool,
    pub atmosphere_color: String,
    pub atmosphere_density: f64,
    pub axial_tilt: f64,
    pub orbit_radius: f64,
    pub orbit_angle: f64,
    pub radius_scale: f64,
    #[serde(default)]
    pub moons: Vec<MoonConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionConfig {
    pub id: String,
    pub from_universe: String,
    pub to_universe: String,
    pub from_planet: String,
    pub to_planet: String,
    pub label: String,
    pub color: String,
    #[serde(default = "default_true")]
    pub bidirectional: bool,
}

fn default_true() -> bool {
    true
}

impl MultiverseBlueprint {
    pub fn load(path: &Path) -> Result<Self, String> {
        let raw = fs::read_to_string(path)
            .map_err(|e| format!("Failed to read blueprint {}: {}", path.display(), e))?;
        serde_json::from_str(&raw)
            .map_err(|e| format!("Failed to parse blueprint {}: {}", path.display(), e))
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        let serialized = serde_json::to_string_pretty(self)
            .map_err(|e| format!("Failed to serialize blueprint: {}", e))?;
        fs::write(path, format!("{}\n", serialized))
            .map_err(|e| format!("Failed to write blueprint {}: {}", path.display(), e))
    }
}

pub fn default_palette_for(body_class: BodyClass, style_mode: StyleMode, seed: u64) -> PaletteConfig {
    let variant = (seed % 3) as usize;
    match (body_class, style_mode) {
        (BodyClass::EarthLike, StyleMode::HubbleVivid) => PaletteConfig {
            primary: "#0B4D70".into(),
            secondary: "#1F6D56".into(),
            tertiary: "#A8744A".into(),
            accent: "#24BEC2".into(),
            highlight: "#EAF6FA".into(),
            deep: "#031528".into(),
            clouds: "#F2FAFC".into(),
            ring_inner: "#B8E2EC".into(),
            ring_outer: "#5E9CB0".into(),
        },
        (BodyClass::EarthLike, _) => match variant {
            0 => PaletteConfig {
                primary: "#0A2B52".into(),
                secondary: "#2B542E".into(),
                tertiary: "#B89364".into(),
                accent: "#1B6F87".into(),
                highlight: "#EEF3F8".into(),
                deep: "#030E22".into(),
                clouds: "#F5F8FC".into(),
                ring_inner: "#D8CCB8".into(),
                ring_outer: "#9EB3C2".into(),
            },
            1 => PaletteConfig {
                primary: "#10354F".into(),
                secondary: "#5B5B3B".into(),
                tertiary: "#C48A5A".into(),
                accent: "#287480".into(),
                highlight: "#ECEAE2".into(),
                deep: "#071826".into(),
                clouds: "#F4F1EA".into(),
                ring_inner: "#D8C8B2".into(),
                ring_outer: "#9E8B75".into(),
            },
            _ => PaletteConfig {
                primary: "#0C3A5E".into(),
                secondary: "#275A44".into(),
                tertiary: "#C2A170".into(),
                accent: "#218C91".into(),
                highlight: "#F0F5FA".into(),
                deep: "#041628".into(),
                clouds: "#F7FAFC".into(),
                ring_inner: "#DCD2C0".into(),
                ring_outer: "#95ACB8".into(),
            },
        },
        (BodyClass::GasGiant, StyleMode::HubbleVivid) => match variant {
            0 => PaletteConfig {
                primary: "#184F90".into(),
                secondary: "#38B8DF".into(),
                tertiary: "#E8D6B8".into(),
                accent: "#DC5E2C".into(),
                highlight: "#C2ECF7".into(),
                deep: "#0B1936".into(),
                clouds: "#E2F6FC".into(),
                ring_inner: "#DFD4C0".into(),
                ring_outer: "#70C8DF".into(),
            },
            1 => PaletteConfig {
                primary: "#B85E33".into(),
                secondary: "#EADCC6".into(),
                tertiary: "#34608C".into(),
                accent: "#D44824".into(),
                highlight: "#F6EFE2".into(),
                deep: "#282238".into(),
                clouds: "#F2E9DB".into(),
                ring_inner: "#E5D5BC".into(),
                ring_outer: "#9A8066".into(),
            },
            _ => PaletteConfig {
                primary: "#265E94".into(),
                secondary: "#8AD4EC".into(),
                tertiary: "#CCEBF5".into(),
                accent: "#4890CE".into(),
                highlight: "#EEF8FC".into(),
                deep: "#0E2144".into(),
                clouds: "#E4F6FC".into(),
                ring_inner: "#D8EFF7".into(),
                ring_outer: "#7CB0CC".into(),
            },
        },
        (BodyClass::GasGiant, _) => PaletteConfig {
            primary: "#9C553A".into(),
            secondary: "#E6D7BE".into(),
            tertiary: "#C48C68".into(),
            accent: "#DC743C".into(),
            highlight: "#F5EDE0".into(),
            deep: "#42231A".into(),
            clouds: "#EFE5D5".into(),
            ring_inner: "#E8DAC2".into(),
            ring_outer: "#A68C74".into(),
        },
        (BodyClass::Dwarf, _) => match variant {
            0 => PaletteConfig {
                primary: "#5A5E68".into(),
                secondary: "#353842".into(),
                tertiary: "#9095A0".into(),
                accent: "#9C4C2F".into(),
                highlight: "#BAC0C8".into(),
                deep: "#1A1C22".into(),
                clouds: "#C8CCD4".into(),
                ring_inner: "#7D818C".into(),
                ring_outer: "#4A4D56".into(),
            },
            1 => PaletteConfig {
                primary: "#BACAD6".into(),
                secondary: "#7B94A8".into(),
                tertiary: "#DCE8F0".into(),
                accent: "#9E5E44".into(),
                highlight: "#F2F7FA".into(),
                deep: "#4A6073".into(),
                clouds: "#E6F0F5".into(),
                ring_inner: "#C8D8E4".into(),
                ring_outer: "#8DA4B5".into(),
            },
            _ => PaletteConfig {
                primary: "#4C3B34".into(),
                secondary: "#271F1E".into(),
                tertiary: "#926846".into(),
                accent: "#D96628".into(),
                highlight: "#C6A278".into(),
                deep: "#151111".into(),
                clouds: "#C8A688".into(),
                ring_inner: "#9C7B5C".into(),
                ring_outer: "#5E483A".into(),
            },
        },
    }
}

pub fn default_atmosphere_color(body_class: BodyClass, style_mode: StyleMode) -> (String, f64) {
    match (body_class, style_mode) {
        (BodyClass::EarthLike, StyleMode::HubbleVivid) => ("#2BE2EA".into(), 0.90),
        (BodyClass::EarthLike, _) => ("#5EB6FF".into(), 0.84),
        (BodyClass::GasGiant, StyleMode::HubbleVivid) => ("#5EC8FF".into(), 0.78),
        (BodyClass::GasGiant, _) => ("#F0BA82".into(), 0.68),
        (BodyClass::Dwarf, _) => ("#9EAAC0".into(), 0.14),
    }
}

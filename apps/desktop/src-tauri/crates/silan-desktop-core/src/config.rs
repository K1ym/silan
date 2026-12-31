use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::security::{validate_shortcut_accelerator, DEFAULT_QUICK_SUMMON_SHORTCUT};

pub const DEFAULT_DAEMON_HOST: &str = "127.0.0.1";
pub const DEFAULT_DAEMON_PORT: u16 = 4731;
pub const PORT_FALLBACK_SCAN_SPAN: u16 = 20;
pub const RUNTIME_VERSION_MARKER_FILE: &str = "desktop-runtime-version.json";
pub const DESKTOP_SETTINGS_FILE: &str = "desktop-settings.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSettings {
    pub quick_summon_shortcut: String,
    pub preferred_port: u16,
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            quick_summon_shortcut: DEFAULT_QUICK_SUMMON_SHORTCUT.to_string(),
            preferred_port: DEFAULT_DAEMON_PORT,
        }
    }
}

impl DesktopSettings {
    /// Loads settings from `<dataDir>/desktop-settings.json`, applying environment variable overrides.
    pub fn load(data_dir: &Path) -> Self {
        let mut settings = Self::default();
        let path = data_dir.join(DESKTOP_SETTINGS_FILE);
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(sc) = parsed.get("quickSummonShortcut").and_then(|v| v.as_str()) {
                    if let Ok(valid) = validate_shortcut_accelerator(sc) {
                        settings.quick_summon_shortcut = valid;
                    }
                }
                if let Some(port) = parsed.get("preferredPort").and_then(|v| v.as_u64()) {
                    if (1024..=65535).contains(&port) {
                        settings.preferred_port = port as u16;
                    }
                }
            }
        }
        if let Ok(env_sc) = env::var("SILAN_QUICK_SUMMON_SHORTCUT") {
            if let Ok(valid) = validate_shortcut_accelerator(&env_sc) {
                settings.quick_summon_shortcut = valid;
            }
        }
        if let Ok(env_port) = env::var("SILAN_PORT") {
            if let Ok(port) = env_port.trim().parse::<u16>() {
                if port >= 1024 {
                    settings.preferred_port = port;
                }
            }
        }
        settings
    }
}

/// Resolves the Silan data directory (`SILAN_DATA_DIR` > `~/.silan-data`).
pub fn resolve_default_data_dir() -> Result<PathBuf, String> {
    if let Ok(override_dir) = env::var("SILAN_DATA_DIR") {
        let trimmed = override_dir.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }
    let home = env::var_os("HOME")
        .or_else(|| env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .ok_or_else(|| "MissingHomeDir: set SILAN_DATA_DIR or HOME/USERPROFILE".to_string())?;
    Ok(home.join(".silan-data"))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundledNodeManifest {
    pub version: String,
    pub relative_path: String,
    pub binary_name: String,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundledEntrypointsManifest {
    pub runtime_root: String,
    pub cli: String,
    pub web_dist_dir: String,
    pub web_dist_index: String,
    pub pre_upgrade_snapshot_helper: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundledRuntimeManifest {
    pub schema_version: u32,
    pub runtime_version: String,
    pub target: String,
    pub node: BundledNodeManifest,
    pub entrypoints: BundledEntrypointsManifest,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeSource {
    EnvOverride,
    BundledResource,
    DevWorkspace,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedRuntime {
    pub source: RuntimeSource,
    pub runtime_version: String,
    pub node_binary: PathBuf,
    pub runtime_root: PathBuf,
    pub cli_entry: PathBuf,
    pub web_dist_dir: Option<PathBuf>,
    pub pre_upgrade_helper: Option<PathBuf>,
}

fn validate_safe_rel_path(base: &Path, rel: &str) -> Result<PathBuf, String> {
    if rel.is_empty() || rel.starts_with('/') || rel.starts_with('\\') || rel.contains("..") {
        return Err(format!("UnsafeManifestPath: '{rel}'"));
    }
    let mut out = base.to_path_buf();
    for seg in rel.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." || seg.contains('\\') {
            return Err(format!("UnsafeManifestPathSegment: '{rel}'"));
        }
        out.push(seg);
    }
    Ok(out)
}

fn load_staged_runtime_dir(
    staged_dir: &Path,
    source: RuntimeSource,
) -> Result<ResolvedRuntime, String> {
    let manifest_path = staged_dir.join("manifest.json");
    if manifest_path.is_file() {
        let raw = fs::read_to_string(&manifest_path)
            .map_err(|e| format!("RuntimeManifestReadError: {e}"))?;
        let manifest: BundledRuntimeManifest = serde_json::from_str(&raw)
            .map_err(|e| format!("RuntimeManifestParseError: {e}"))?;
        if manifest.schema_version != 1 {
            return Err(format!(
                "UnsupportedRuntimeManifestVersion: {}",
                manifest.schema_version
            ));
        }
        let node_binary = validate_safe_rel_path(staged_dir, &manifest.node.relative_path)?;
        let runtime_root = validate_safe_rel_path(staged_dir, &manifest.entrypoints.runtime_root)?;
        let cli_entry = validate_safe_rel_path(staged_dir, &manifest.entrypoints.cli)?;
        let web_dist_dir = validate_safe_rel_path(staged_dir, &manifest.entrypoints.web_dist_dir)?;
        let pre_upgrade_helper = validate_safe_rel_path(
            staged_dir,
            &manifest.entrypoints.pre_upgrade_snapshot_helper,
        )?;

        if !node_binary.is_file() {
            return Err(format!(
                "MissingEmbeddedNodeBinary: {}",
                node_binary.display()
            ));
        }
        if !cli_entry.is_file() {
            return Err(format!("MissingRuntimeCliEntry: {}", cli_entry.display()));
        }

        return Ok(ResolvedRuntime {
            source,
            runtime_version: manifest.runtime_version,
            node_binary,
            runtime_root,
            cli_entry,
            web_dist_dir: web_dist_dir
                .join("index.html")
                .is_file()
                .then_some(web_dist_dir),
            pre_upgrade_helper: pre_upgrade_helper.is_file().then_some(pre_upgrade_helper),
        });
    }

    // Fallback for unmanifested staged directory using canonical conventions
    let node_name = if cfg!(windows) { "node.exe" } else { "node" };
    let node_binary = staged_dir.join("node").join(node_name);
    let runtime_root = staged_dir.join("silan-runtime");
    let cli_entry = runtime_root.join("apps").join("cli").join("src").join("bin.ts");
    if !node_binary.is_file() || !cli_entry.is_file() {
        return Err(format!(
            "IncompleteStagedRuntime: expected {} and {}",
            node_binary.display(),
            cli_entry.display()
        ));
    }
    let web_dist_dir = runtime_root.join("apps").join("web").join("dist");
    let pre_upgrade_helper = staged_dir.join("desktop-pre-upgrade-snapshot.mjs");
    let runtime_version = read_package_version(&runtime_root).unwrap_or_else(|| "0.0.0-dev".into());

    Ok(ResolvedRuntime {
        source,
        runtime_version,
        node_binary,
        runtime_root,
        cli_entry,
        web_dist_dir: web_dist_dir
            .join("index.html")
            .is_file()
            .then_some(web_dist_dir),
        pre_upgrade_helper: pre_upgrade_helper.is_file().then_some(pre_upgrade_helper),
    })
}

fn read_package_version(root: &Path) -> Option<String> {
    let raw = fs::read_to_string(root.join("package.json")).ok()?;
    let val: serde_json::Value = serde_json::from_str(&raw).ok()?;
    val.get("version")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

/// Resolves the embedded Node 24 + `silan-runtime` payload:
/// 1. `SILAN_DESKTOP_RUNTIME_DIR` env override (if set)
/// 2. Tauri bundled resource dir (`<resource_dir>/runtime`)
/// 3. Local developer checkout (`<dev_repo_root>`) using system `node`
pub fn resolve_runtime_paths(
    resource_dir: Option<&Path>,
    dev_repo_root: Option<&Path>,
) -> Result<ResolvedRuntime, String> {
    if let Ok(env_dir) = env::var("SILAN_DESKTOP_RUNTIME_DIR") {
        let trimmed = env_dir.trim();
        if !trimmed.is_empty() {
            return load_staged_runtime_dir(Path::new(trimmed), RuntimeSource::EnvOverride);
        }
    }

    if let Some(res_dir) = resource_dir {
        let candidate = res_dir.join("runtime");
        if candidate.join("manifest.json").is_file() || candidate.join("silan-runtime").is_dir() {
            return load_staged_runtime_dir(&candidate, RuntimeSource::BundledResource);
        }
    }

    if let Some(repo) = dev_repo_root {
        let cli_entry = repo.join("apps").join("cli").join("src").join("bin.ts");
        if cli_entry.is_file() {
            let node_binary = env::var("SILAN_NODE_BIN")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| {
                    PathBuf::from(if cfg!(windows) { "node.exe" } else { "node" })
                });
            let web_dist_dir = repo.join("apps").join("web").join("dist");
            let helper = repo
                .join("apps")
                .join("desktop")
                .join("scripts")
                .join("desktop-pre-upgrade-snapshot.mjs");
            let runtime_version = read_package_version(repo).unwrap_or_else(|| "2.0.0-alpha.5-dev".into());
            return Ok(ResolvedRuntime {
                source: RuntimeSource::DevWorkspace,
                runtime_version,
                node_binary,
                runtime_root: repo.to_path_buf(),
                cli_entry,
                web_dist_dir: web_dist_dir
                    .join("index.html")
                    .is_file()
                    .then_some(web_dist_dir),
                pre_upgrade_helper: helper.is_file().then_some(helper),
            });
        }
    }

    Err("RuntimeNotFound: staged desktop runtime missing and no dev workspace fallback found".into())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeVersionMarker {
    pub runtime_version: String,
    pub updated_at_ms: u64,
}

pub fn read_runtime_version_marker(data_dir: &Path) -> Option<RuntimeVersionMarker> {
    let raw = fs::read_to_string(data_dir.join(RUNTIME_VERSION_MARKER_FILE)).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn write_runtime_version_marker(data_dir: &Path, runtime_version: &str) -> Result<(), String> {
    fs::create_dir_all(data_dir).map_err(|e| format!("DataDirCreateFailed: {e}"))?;
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let marker = RuntimeVersionMarker {
        runtime_version: runtime_version.to_string(),
        updated_at_ms: now_ms,
    };
    let payload = serde_json::to_string_pretty(&marker)
        .map_err(|e| format!("VersionMarkerSerializeFailed: {e}"))?;
    let dest = data_dir.join(RUNTIME_VERSION_MARKER_FILE);
    let tmp = data_dir.join(format!(".tmp-ver-{}-{now_ms}", std::process::id()));
    fs::write(&tmp, format!("{payload}\n")).map_err(|e| format!("VersionMarkerWriteFailed: {e}"))?;
    fs::rename(&tmp, &dest).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("VersionMarkerRenameFailed: {e}")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_manifested_bundled_runtime_cross_platform() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let res_dir = env::temp_dir().join(format!("silan-cfg-res-{nonce}"));
        let rt_dir = res_dir.join("runtime");
        fs::create_dir_all(rt_dir.join("node")).unwrap();
        fs::create_dir_all(rt_dir.join("silan-runtime/apps/cli/src")).unwrap();
        fs::create_dir_all(rt_dir.join("silan-runtime/apps/web/dist")).unwrap();

        fs::write(rt_dir.join("node/node"), "#!/bin/sh\n").unwrap();
        fs::write(rt_dir.join("silan-runtime/apps/cli/src/bin.ts"), "").unwrap();
        fs::write(rt_dir.join("silan-runtime/apps/web/dist/index.html"), "<html>").unwrap();
        fs::write(rt_dir.join("desktop-pre-upgrade-snapshot.mjs"), "").unwrap();

        let manifest = serde_json::json!({
            "schemaVersion": 1,
            "runtimeVersion": "2.0.0-alpha.1",
            "target": "linux-x64",
            "node": {
                "version": "24.24.0",
                "relativePath": "node/node",
                "binaryName": "node",
                "sha256": "0".repeat(64)
            },
            "entrypoints": {
                "runtimeRoot": "silan-runtime",
                "cli": "silan-runtime/apps/cli/src/bin.ts",
                "webDistDir": "silan-runtime/apps/web/dist",
                "webDistIndex": "silan-runtime/apps/web/dist/index.html",
                "preUpgradeSnapshotHelper": "desktop-pre-upgrade-snapshot.mjs"
            }
        });
        fs::write(
            rt_dir.join("manifest.json"),
            serde_json::to_string_pretty(&manifest).unwrap(),
        )
        .unwrap();

        let resolved = resolve_runtime_paths(Some(&res_dir), None).unwrap();
        assert_eq!(resolved.source, RuntimeSource::BundledResource);
        assert_eq!(resolved.runtime_version, "2.0.0-alpha.1");
        assert!(resolved.node_binary.ends_with("node/node"));
        assert!(resolved.web_dist_dir.is_some());
        assert!(resolved.pre_upgrade_helper.is_some());

        // Path traversal in manifest must be rejected
        let evil = serde_json::json!({
            "schemaVersion": 1,
            "runtimeVersion": "2.0.0-alpha.1",
            "target": "linux-x64",
            "node": {
                "version": "24.24.0",
                "relativePath": "../evil",
                "binaryName": "node",
                "sha256": "0".repeat(64)
            },
            "entrypoints": {
                "runtimeRoot": "silan-runtime",
                "cli": "silan-runtime/apps/cli/src/bin.ts",
                "webDistDir": "silan-runtime/apps/web/dist",
                "webDistIndex": "silan-runtime/apps/web/dist/index.html",
                "preUpgradeSnapshotHelper": "desktop-pre-upgrade-snapshot.mjs"
            }
        });
        fs::write(rt_dir.join("manifest.json"), serde_json::to_string(&evil).unwrap()).unwrap();
        assert!(resolve_runtime_paths(Some(&res_dir), None).is_err());

        let _ = fs::remove_dir_all(&res_dir);
    }

    #[test]
    fn persists_and_reads_runtime_version_marker_and_settings() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = env::temp_dir().join(format!("silan-cfg-data-{nonce}"));
        fs::create_dir_all(&dir).unwrap();

        write_runtime_version_marker(&dir, "2.0.0-alpha.5").unwrap();
        let marker = read_runtime_version_marker(&dir).unwrap();
        assert_eq!(marker.runtime_version, "2.0.0-alpha.5");

        fs::write(
            dir.join(DESKTOP_SETTINGS_FILE),
            r#"{"quickSummonShortcut":"Alt+Shift+S","preferredPort":4800}"#,
        )
        .unwrap();
        let settings = DesktopSettings::load(&dir);
        assert_eq!(settings.quick_summon_shortcut, "Alt+Shift+S");
        assert_eq!(settings.preferred_port, 4800);

        let _ = fs::remove_dir_all(&dir);
    }
}

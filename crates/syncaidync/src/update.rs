//! Daily release checks, cached in the app home.

use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use syncaidync_core::version;

const REMOTE: &str = "https://api.github.com/repos/cfcomputing/syncaidync/releases/latest";
const DAY_MS: u64 = 86_400_000;

#[derive(Default)]
pub struct UpdateCache {
    record: tokio::sync::Mutex<Option<Record>>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
struct Record {
    checked_at: u64,
    published_release: bool,
    latest: Option<String>,
}

#[derive(Serialize)]
pub struct Status {
    current: &'static str,
    latest: Option<String>,
    newer: bool,
    command: String,
}

impl UpdateCache {
    pub async fn status(&self, home: &Path) -> Status {
        let latest = if std::env::var("SYNCAIDYNC_NO_UPDATE_CHECK").as_deref() == Ok("1") {
            None
        } else {
            self.latest(home).await
        };
        let current = env!("CARGO_PKG_VERSION");
        Status {
            current,
            newer: latest
                .as_deref()
                .is_some_and(|tag| version::is_newer(tag, current)),
            command: latest.as_deref().filter(|tag| valid_tag(tag)).map_or_else(
                String::new,
                |tag| {
                    update_command(
                        std::env::current_exe().ok().as_deref(),
                        tag,
                        platform_asset(),
                    )
                },
            ),
            latest,
        }
    }

    async fn latest(&self, home: &Path) -> Option<String> {
        let path = home.join("config.json");
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_millis() as u64;

        let mut cache = self.record.lock().await;
        let record = cache.get_or_insert_with(|| load_record(&path));
        if record.published_release && now.saturating_sub(record.checked_at) < DAY_MS {
            return record.latest.clone().filter(|tag| valid_tag(tag));
        }
        if !record.published_release {
            record.latest = None;
        }
        if let Some(latest) = fetch_latest().await {
            record.latest = latest;
        }
        record.checked_at = now;
        record.published_release = true;
        save_record(&path, record);
        record.latest.clone()
    }
}

fn load_record(path: &Path) -> Record {
    crate::store::load::<serde_json::Value>(path)
        .ok()
        .flatten()
        .and_then(|doc| serde_json::from_value(doc["update"].clone()).ok())
        .unwrap_or_default()
}

fn save_record(path: &Path, record: &Record) {
    let mut doc = crate::store::load::<serde_json::Value>(path)
        .ok()
        .flatten()
        .unwrap_or_else(|| serde_json::json!({ "version": 1 }));
    if !doc.is_object() {
        doc = serde_json::json!({ "version": 1 });
    }
    if let Ok(update) = serde_json::to_value(record) {
        doc["update"] = update;
        if doc.get("version").is_none() {
            doc["version"] = serde_json::json!(1);
        }
        if let Ok(data) = serde_json::to_vec_pretty(&doc) {
            let _ = crate::store::atomic_write(path, &data);
        }
    }
}

const REPO: &str = "https://github.com/cfcomputing/syncaidync";

fn platform_asset() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", _) => Some("syncaidync-macos-universal"),
        ("linux", "x86_64") => Some("syncaidync-linux-x86_64"),
        ("linux", "aarch64") => Some("syncaidync-linux-aarch64"),
        _ => None,
    }
}

fn valid_tag(tag: &str) -> bool {
    tag.starts_with('v')
        && tag[1..].bytes().all(|b| b == b'.' || b.is_ascii_digit())
        && version::parse(tag).is_some()
}

fn update_command(exe: Option<&Path>, tag: &str, asset: Option<&str>) -> String {
    let path = exe.and_then(Path::to_str).unwrap_or("");
    if path.ends_with(".app/Contents/Resources/syncaidync") {
        return format!("(set -e; cd \"$(mktemp -d)\"; git clone --depth 1 --branch {tag} {REPO} source; cd source; cargo fetch --locked; mac/build.sh)");
    }
    let Some(asset) = asset.filter(|_| {
        !path.is_empty() && !path.contains("/target/") && !path.contains("/.cargo/bin/")
    }) else {
        return format!("cargo install --git {REPO} --tag {tag} --locked syncaidync");
    };
    let base = format!("{REPO}/releases/download/{tag}");
    let check = if asset.contains("macos") {
        "shasum -a 256 -c"
    } else {
        "sha256sum -c"
    };
    format!("(set -e; cd \"$(mktemp -d)\"; curl -fLO {base}/{asset}.tar.gz; curl -fLO {base}/{asset}.tar.gz.sha256; {check} {asset}.tar.gz.sha256; tar -xzf {asset}.tar.gz syncaidync; mv syncaidync {})", shell_quote(path))
}

fn shell_quote(s: &str) -> String {
    if !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/._-+".contains(&b))
    {
        return s.into();
    }
    format!("'{}'", s.replace('\'', "'\\''"))
}

async fn fetch_latest() -> Option<Option<String>> {
    let remote = std::env::var("SYNCAIDYNC_UPDATE_REMOTE").unwrap_or_else(|_| REMOTE.into());
    let output = tokio::process::Command::new("curl")
        .env_remove("SYNCAIDYNC_KEY")
        .args([
            "--disable",
            "--fail",
            "--silent",
            "--max-time",
            "10",
            "--url",
            &remote,
        ])
        .kill_on_drop(true)
        .output()
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let release: Release = serde_json::from_slice(&output.stdout).ok()?;
    Some(release.available_tag(platform_asset()))
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<ReleaseAsset>,
}

#[derive(Deserialize)]
struct ReleaseAsset {
    name: String,
}

impl Release {
    fn available_tag(self, asset: Option<&str>) -> Option<String> {
        if self.draft || self.prerelease || !valid_tag(&self.tag_name) {
            return None;
        }
        if let Some(asset) = asset {
            for suffix in [".tar.gz", ".tar.gz.sha256"] {
                let expected = format!("{asset}{suffix}");
                if !self.assets.iter().any(|a| a.name == expected) {
                    return None;
                }
            }
        }
        Some(self.tag_name)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_targets_the_published_version_and_preserves_bundle_signing() {
        let tag = "v0.12.0";
        let cmd = update_command(
            Some(Path::new("/opt/it's here/syncaidync")),
            tag,
            Some("syncaidync-linux-aarch64"),
        );
        assert!(cmd.contains("/releases/download/v0.12.0/"));
        assert!(cmd.contains("sha256sum -c"));
        assert!(cmd.ends_with(&format!(
            "mv syncaidync {})",
            shell_quote("/opt/it's here/syncaidync")
        )));
        assert!(update_command(None, tag, None).contains("--tag v0.12.0"));
        let bundle = update_command(
            Some(Path::new(
                "/Applications/SyncAiDync.app/Contents/Resources/syncaidync",
            )),
            tag,
            platform_asset(),
        );
        assert!(bundle.contains("--branch v0.12.0"));
        assert!(bundle.contains("mac/build.sh"));
        assert!(!bundle.contains("mv syncaidync"));
    }

    #[test]
    fn rejects_incomplete_and_unpublished_releases() {
        let release = |draft, prerelease, tag: &str| Release {
            draft,
            prerelease,
            tag_name: tag.into(),
            assets: vec![],
        };
        assert!(release(true, false, "v1.0.0").available_tag(None).is_none());
        assert!(release(false, true, "v1.0.0").available_tag(None).is_none());
        assert!(release(false, false, "v1.0.0")
            .available_tag(Some("binary"))
            .is_none());
        assert!(release(false, false, "v1.0.0 ")
            .available_tag(None)
            .is_none());
    }
}

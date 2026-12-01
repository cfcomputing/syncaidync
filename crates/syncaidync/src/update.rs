//! Daily release checks, cached in the app home.

use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use syncaidync_core::version;

const REMOTE: &str = "https://github.com/cfcomputing/syncaidync.git";
const DAY_MS: u64 = 86_400_000;

#[derive(Default)]
pub struct UpdateCache {
    record: tokio::sync::Mutex<Option<Record>>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
struct Record {
    checked_at: u64,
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
            latest,
            command: update_command(
                std::env::current_exe().ok().as_deref(),
                std::env::consts::OS,
                std::env::consts::ARCH,
            ),
        }
    }

    async fn latest(&self, home: &Path) -> Option<String> {
        let path = home.join("config.json");
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_millis() as u64;

        {
            let mut cache = self.record.lock().await;
            let record = cache.get_or_insert_with(|| load_record(&path));
            if record.checked_at != 0 && now.saturating_sub(record.checked_at) < DAY_MS {
                return record.latest.clone();
            }
        }

        // Fetch outside the lock so concurrent /update calls do not pile up.
        let fetched = fetch_latest().await;

        let mut cache = self.record.lock().await;
        let record = cache.get_or_insert_with(|| load_record(&path));
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_millis() as u64;
        if record.checked_at == 0 || now.saturating_sub(record.checked_at) >= DAY_MS {
            if let Some(latest) = fetched {
                record.latest = latest;
            }
            record.checked_at = now;
            save_record(&path, record);
        }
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

const SOURCE_COMMAND: &str =
    "cargo install --git https://github.com/cfcomputing/syncaidync --locked syncaidync";
const DOWNLOAD: &str = "https://github.com/cfcomputing/syncaidync/releases/latest/download";

/// The command that replaces this binary with the latest release: the prebuilt download over
/// the running file, or `cargo install` when this copy came from a source build.
fn update_command(exe: Option<&Path>, os: &str, arch: &str) -> String {
    let asset = match (os, arch) {
        ("macos", _) => "syncaidync-macos-universal",
        ("linux", "x86_64") => "syncaidync-linux-x86_64",
        ("linux", "aarch64") => "syncaidync-linux-aarch64",
        _ => return SOURCE_COMMAND.into(),
    };
    let Some(exe) = exe.and_then(Path::to_str) else {
        return SOURCE_COMMAND.into();
    };
    let from_source = exe.contains("/target/") || exe.contains("/.cargo/bin/");
    if from_source {
        return SOURCE_COMMAND.into();
    }
    let check = if os == "macos" {
        "shasum -a 256 -c"
    } else {
        "sha256sum -c"
    };
    format!(
        "cd \"$(mktemp -d)\" && curl -fLO {DOWNLOAD}/{asset}.tar.gz && curl -fLO {DOWNLOAD}/{asset}.tar.gz.sha256 && {check} {asset}.tar.gz.sha256 && tar -xzf {asset}.tar.gz syncaidync && mv syncaidync {}",
        shell_quote(exe)
    )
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
    let output = tokio::time::timeout(
        Duration::from_secs(10),
        tokio::process::Command::new("git")
            .env_remove("SYNCAIDYNC_KEY")
            .args(["ls-remote", "--tags", "--refs", "--", &remote])
            .env("GIT_TERMINAL_PROMPT", "0")
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter_map(|line| line.split_once('\t')?.1.strip_prefix("refs/tags/"))
            .filter_map(|tag| Some((version::parse(tag)?, tag)))
            .max()
            .map(|(_, tag)| tag.to_string()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prebuilt_copies_get_the_download_for_their_platform() {
        let cmd = update_command(
            Some(Path::new("/Users/me/.local/bin/syncaidync")),
            "macos",
            "aarch64",
        );
        assert!(cmd.contains("/syncaidync-macos-universal.tar.gz "));
        assert!(cmd.contains("shasum -a 256 -c"));
        assert!(cmd.ends_with("mv syncaidync /Users/me/.local/bin/syncaidync"));

        let cmd = update_command(
            Some(Path::new("/opt/sync aid/syncaidync")),
            "linux",
            "aarch64",
        );
        assert!(cmd.contains("syncaidync-linux-aarch64.tar.gz"));
        assert!(cmd.contains("sha256sum -c"));
        assert!(cmd.ends_with("mv syncaidync '/opt/sync aid/syncaidync'"));
    }

    #[test]
    fn source_builds_and_unknown_platforms_keep_cargo_install() {
        for (exe, os, arch) in [
            ("/Users/me/.cargo/bin/syncaidync", "macos", "aarch64"),
            (
                "/Users/me/syncaidync/target/release/syncaidync",
                "linux",
                "x86_64",
            ),
            ("/usr/local/bin/syncaidync", "freebsd", "x86_64"),
            ("/usr/local/bin/syncaidync", "linux", "riscv64"),
        ] {
            assert_eq!(
                update_command(Some(Path::new(exe)), os, arch),
                SOURCE_COMMAND
            );
        }
        assert_eq!(update_command(None, "macos", "aarch64"), SOURCE_COMMAND);
    }

    #[test]
    fn quotes_paths_with_single_quotes() {
        assert_eq!(shell_quote("/a/it's"), "'/a/it'\\''s'");
    }
}

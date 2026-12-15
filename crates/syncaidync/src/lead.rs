//! The lead's journal and settings, saved in `lead.json`.

use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use syncaidync_core::{
    clean_entry_text, edit_entry, trim_journal, work_events, Entry, EntryKind, LeadSettings, Refs,
    Work, MAX_ENTRIES, MAX_ENTRY_TEXT,
};
use tokio::sync::Mutex;

use crate::http::error::ApiError;
use crate::http::sse::Hub;
use crate::ids::uuid_v4;
use crate::store::{self, Saver};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeadFile {
    pub version: u32,
    #[serde(default)]
    pub settings: LeadSettings,
    #[serde(default)]
    pub journal: Vec<Entry>,
}

impl Default for LeadFile {
    fn default() -> Self {
        Self {
            version: 1,
            settings: LeadSettings::default(),
            journal: Vec::new(),
        }
    }
}

pub struct Lead {
    inner: Mutex<LeadFile>,
    saver: Saver<LeadFile>,
    hub: Hub,
}

impl Lead {
    pub fn load(home: &Path, hub: Hub) -> Arc<Self> {
        let path = home.join("lead.json");
        let file = match store::load::<LeadFile>(&path) {
            Ok(Some(f)) => f,
            _ => LeadFile::default(),
        };
        Arc::new(Self {
            inner: Mutex::new(file),
            saver: Saver::new(path),
            hub,
        })
    }

    pub async fn snapshot(&self) -> LeadFile {
        self.inner.lock().await.clone()
    }

    async fn save(&self, file: &LeadFile) {
        self.saver.queue(file.clone()).await;
    }

    pub async fn flush(&self) {
        self.saver.flush().await;
    }

    /// Append an entry, trim past the cap, publish, save.
    pub async fn add(
        &self,
        kind: EntryKind,
        text: &str,
        refs: Refs,
        pinned: bool,
        turn: Option<String>,
    ) -> Result<Entry, ApiError> {
        let text = clean_entry_text(text).map_err(ApiError::unprocessable)?;
        let entry = Entry {
            id: uuid_v4(),
            at: now_ms(),
            kind,
            text,
            refs,
            pinned,
            edited_at: None,
            turn,
        };
        let mut g = self.inner.lock().await;
        g.journal.push(entry.clone());
        let gone = trim_journal(&mut g.journal, MAX_ENTRIES);
        self.hub.publish("lead_entry", &entry);
        for id in gone {
            self.hub
                .publish("lead_entry_gone", &serde_json::json!({ "id": id }));
        }
        self.save(&g).await;
        Ok(entry)
    }

    /// Write what a stored change to a work produced. Generated text never fails the change.
    pub async fn record_work(&self, before: Option<&Work>, after: &Work) {
        for ev in work_events(before, after) {
            let text: String = ev.text.chars().take(MAX_ENTRY_TEXT).collect();
            let _ = self
                .add(EntryKind::Event, &text, ev.refs, false, None)
                .await;
        }
    }

    pub async fn edit(
        &self,
        id: &str,
        text: Option<&str>,
        pinned: Option<bool>,
    ) -> Result<Entry, ApiError> {
        let mut g = self.inner.lock().await;
        let entry = g
            .journal
            .iter_mut()
            .find(|e| e.id == id)
            .ok_or_else(|| ApiError::not_found("No journal entry with that id."))?;
        let changed = edit_entry(entry, text, pinned, now_ms()).map_err(ApiError::unprocessable)?;
        let entry = entry.clone();
        if changed {
            self.hub.publish("lead_entry", &entry);
            self.save(&g).await;
        }
        Ok(entry)
    }

    pub async fn delete(&self, id: &str) -> Result<(), ApiError> {
        let mut g = self.inner.lock().await;
        let before = g.journal.len();
        g.journal.retain(|e| e.id != id);
        if g.journal.len() == before {
            return Err(ApiError::not_found("No journal entry with that id."));
        }
        self.hub
            .publish("lead_entry_gone", &serde_json::json!({ "id": id }));
        self.save(&g).await;
        Ok(())
    }

    pub async fn set_settings(&self, next: LeadSettings) -> LeadSettings {
        let mut g = self.inner.lock().await;
        g.settings = next.clone();
        self.hub.publish("lead_settings", &next);
        self.save(&g).await;
        next
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FolderPickerMode {
    Native,
    Saf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MprisOverrideMode {
    Auto,
    ForceOn,
    ForceOff,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeCapabilities {
    pub llm: bool,
    pub external_mpd: bool,
    pub mpris_override: bool,
    pub ytdlp_update: bool,
    pub folder_picker: FolderPickerMode,
}

impl RuntimeCapabilities {
    pub fn desktop_linux() -> Self {
        Self {
            llm: true,
            external_mpd: false,
            mpris_override: true,
            ytdlp_update: true,
            folder_picker: FolderPickerMode::Native,
        }
    }

    pub fn desktop_windows() -> Self {
        Self {
            llm: true,
            external_mpd: false,
            mpris_override: false,
            ytdlp_update: true,
            folder_picker: FolderPickerMode::Native,
        }
    }

    pub fn android() -> Self {
        Self {
            llm: false,
            external_mpd: false,
            mpris_override: false,
            ytdlp_update: true,
            folder_picker: FolderPickerMode::Saf,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_camel_case_capabilities() {
        let caps = RuntimeCapabilities::desktop_linux();
        let json = serde_json::to_value(&caps).expect("serialize capabilities");
        assert_eq!(json["llm"], true);
        assert_eq!(json["externalMpd"], false);
        assert_eq!(json["mprisOverride"], true);
        assert_eq!(json["ytdlpUpdate"], true);
        assert_eq!(json["folderPicker"], "native");

        let android = RuntimeCapabilities::android();
        let android_json = serde_json::to_value(&android).expect("serialize android capabilities");
        assert_eq!(android_json["llm"], false);
        assert_eq!(android_json["externalMpd"], false);
        assert_eq!(android_json["folderPicker"], "saf");
    }
}

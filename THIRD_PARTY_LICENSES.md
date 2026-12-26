# Third-Party Licenses (Udeck v3.0)

Udeck is licensed under **GPL-3.0-or-later** (see [LICENSE](./LICENSE) for the full GNU General Public License v3.0 text). All bundled binaries, models, and runtime libraries below are compatible with GPL-3.0:

| Component | Version / Source | License | Platform |
|---|---|---|---|
| `yt-dlp` | `yt-dlp/yt-dlp` (`2026.12.12`) | `Unlicense` | Desktop + Android |
| `youtubedl-android` (`library`, `ffmpeg`, `aria2c`) | `junkfood02/youtubedl-android` (`0.17.2`) | `GPL-3.0` | Android |
| `ffmpeg` | `BtbN/FFmpeg-Builds` (`autobuild-2026-11-30-12-45` / `ffmpeg-n9.1-7-gb19b76de55`) | `GPL-3.0` | Desktop |
| `QuickJS` | `quickjs-ng/quickjs` (`v0.19.0`) | `MIT` | Desktop (primary JS runtime) |
| `Deno` (optional fallback) | `denoland/deno` | `MIT` | Desktop (fallback only) |
| `llama.cpp` (`llama-server` CPU) | `ggml-org/llama.cpp` (`b13526`) | `MIT` | Desktop |
| `Qwen3-0.6B` (base model for `udeck-qwen3-0.6b-q8_0.gguf`) | `Qwen/Qwen3-0.6B` (Alibaba Cloud) | `Apache-2.0` | Desktop (optional local LLM) |
| `libopus` | Xiph.Org Foundation | `BSD-3-Clause` | Desktop |
| `symphonia` | `pdeljanov/Symphonia` | `MPL-2.0` | Desktop |
| `rodio`, `lofty`, `rusqlite`, `reqwest`, `souvlaki`, `tauri` | crates.io | `MIT` / `Apache-2.0` | Desktop / Core |
| AndroidX Media3 (`media3-exoplayer`, `media3-session`) | Google AndroidX | `Apache-2.0` | Android |

## FFmpeg Corresponding Source (GPL-3.0 Section 6)

Desktop builds bundle GPL-3.0 FFmpeg binaries pinned in [`scripts/desktop-bins-manifest.json`](./scripts/desktop-bins-manifest.json):

- **Pinned release:** `autobuild-2026-11-30-12-45` (`ffmpeg-n9.1-7-gb19b76de55`, `linux64-gpl-9.1` and `win64-gpl-9.1`)
- **Release & checksums:** <https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/tag/autobuild-2026-11-30-12-45>
- **Upstream FFmpeg source commit (`b19b76de55`):** <https://git.ffmpeg.org/gitweb/ffmpeg.git/commit/b19b76de55> (mirror: <https://github.com/FFmpeg/FFmpeg/commit/b19b76de55>)
- **Build scripts & dependency definitions:** <https://github.com/BtbN/FFmpeg-Builds>

The corresponding source code for the distributed FFmpeg binaries is available from the release and upstream commit links above.

## Qwen3-0.6B Notice & Modifications (Apache-2.0)

```
Qwen3-0.6B
Copyright (c) Alibaba Cloud / Qwen Team

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

**Notice of modifications:** Udeck optionally downloads `udeck-qwen3-0.6b-q8_0.gguf`, a modified derivative of `Qwen3-0.6B` produced by fine-tuning with a custom LoRA adapter and quantizing to `Q8_0` GGUF format for local intent routing and track metadata normalization via `llama-server`.

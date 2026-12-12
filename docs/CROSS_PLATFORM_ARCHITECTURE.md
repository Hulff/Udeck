# Arquitetura Multiplataforma — Linux, Windows e Mobile

> **Status:** Documento de planejamento técnico  
> **Escopo:** Transpor o frontend React (`apps/desktop`) e o núcleo local do Udeck para **Linux**, **Windows** e **Mobile (Android / iOS)**, isolando diferenças de dependências nativas (MPD, sidecar Python, `yt-dlp`, `ffmpeg`, `llama-server`).

---

## 1. Objetivo e Premissas

O objetivo é manter **uma única base de interface React** (`apps/desktop`) empacotada via **Tauri 2** ([`tauri.conf.json`](../apps/desktop/src-tauri/tauri.conf.json)) em todas as plataformas, sem duplicar telas e sem violar os invariantes do projeto (`AGENTS.md`):

1. **Local-first e reversível:** Áudio, índice SQLite (`udeck.db`) e `.trash` permanecem sob controle local do usuário.
2. **Propose & Confirm:** Nenhuma ação destrutiva ou lote de download inicia sem confirmação explícita (Plan Card).
3. **Funciona sem o modelo:** Regras determinísticas e resolução via MusicBrainz (`udeck_api/intent.py`, `udeck_api/albums.py`) continuam 100% operacionais com LLM desligado.
4. **Sem lógica de plataforma espalhada na UI:** A interface React nunca checa `navigator.userAgent` ou `if (isWindows)` para decidir funcionalidades; ela lê um contrato explícito de **capabilities** (`RuntimeCapabilities`).

---

## 2. Inventário Atual e Matriz de Incompatibilidades

Hoje o Udeck Desktop roda com Tauri 2 + React + sidecar Python (`udeck-api`), usando MPD como motor de reprodução:

- Configuração Tauri e bundle targets (`appimage`, `deb`, `nsis`): [`apps/desktop/src-tauri/tauri.conf.json`](../apps/desktop/src-tauri/tauri.conf.json)
- Resolução do sidecar Python (`udeck-api` / `.venv` / sistema, `CREATE_NO_WINDOW`): [`apps/desktop/src-tauri/src/sidecar.rs`](../apps/desktop/src-tauri/src/sidecar.rs)
- Bridge Tauri no frontend: [`apps/desktop/src/lib/tauriBridge.ts`](../apps/desktop/src/lib/tauriBridge.ts)
- Helpers cross-platform Python (`supports_unix_sockets`, `subprocess_kwargs`, `get_free_ram_mb`): [`core/python-api/udeck_api/platform_utils.py`](../core/python-api/udeck_api/platform_utils.py)
- Serviço de playback e MPD gerenciado: [`core/python-api/udeck_api/playback.py`](../core/python-api/udeck_api/playback.py) e [`core/python-api/udeck_api/mpd_managed.py`](../core/python-api/udeck_api/mpd_managed.py)

### Matriz de compatibilidade por camada

| Camada | Linux (atual) | Windows | Android | iOS |
|---|---|---|---|---|
| **UI** | React + Tauri 2 (WebKitGTK) | React + Tauri 2 (WebView2) | React + Tauri 2 Mobile (WebView) | React + Tauri 2 Mobile (WKWebView) |
| **Áudio / Player** | MPD (`managed` ou `external`) via socket Unix ou TCP | Sem MPD nativo; exige motor alternativo (HTTP `<audio>` ou Rust `rodio`/`symphonia`) | Sem MPD; exige player nativo (**Media3 / ExoPlayer**) para background e lockscreen | Sem MPD; exige player nativo (**AVQueuePlayer**) para background e lockscreen |
| **Sockets / IPC** | `AF_UNIX` + loopback HTTP (`127.0.0.1`) | Sem `AF_UNIX` no MPD (`supports_unix_sockets() == False`); apenas loopback TCP | Loopback local ou rede (LAN / Tailscale no modo Companion) | Loopback local ou rede (LAN / Tailscale no modo Companion) |
| **Downloads (`yt-dlp` / `ffmpeg`)** | Sidecar Python + binários locais | Sidecar `udeck-api.exe` (Nuitka/PyInstaller) + `ffmpeg.exe` | Limitado; viável via `youtubedl-android` ou delegado ao PC (Companion) | Bloqueado por sandbox/App Store (spawn de binários proibido) |
| **Tags (`mutagen`)** | Python `mutagen` | Python `mutagen` dentro do `udeck-api.exe` | Via API do PC (Companion) ou crate Rust `lofty` (Standalone) | Via API do PC (Companion) ou crate Rust `lofty` (Standalone) |
| **LLM local (`llama-server`)** | Opcional (CPU/GPU local) | Opcional (`llama-server.exe`) | Desligado por padrão (regras + MusicBrainz) | Desligado por padrão (regras + MusicBrainz) |
| **Controles de mídia do SO** | MPRIS2 / `navigator.mediaSession` | SMTC (`souvlaki` em Rust ou `navigator.mediaSession` no WebView2) | MediaSession Android (Media3) | `MPNowPlayingInfoCenter` / `MPRemoteCommandCenter` |
| **Empacotamento** | `.AppImage`, `.deb` | `.exe` / NSIS (`externalBin`) | `.apk` / `.aab` | `.ipa` |

---

## 3. Arquitetura Alvo — Ports & Adapters + `RuntimeCapabilities`

Para desacoplar a UI de detalhes de sistema operacional, adotamos dois pilares:

1. **`RuntimeCapabilities`** (contrato único descrevendo o que o ambiente atual suporta).
2. **`PlaybackBackend`** (interface de reprodução com adaptadores intercambiáveis por plataforma).

```mermaid
flowchart TD
    UI["React UI (apps/desktop)"] --> CAP["RuntimeCapabilities (GET /api/capabilities)"]
    UI --> PB["Interface PlaybackBackend / PrototypePlaybackEngine"]

    PB --> MPD["MpdPlaybackAdapter (Linux com MPD)"]
    PB --> HTTP["HttpAudioPlaybackAdapter (Range Stream + HTML Audio)"]
    PB --> RUST["RustAudioPlaybackAdapter (Tauri: symphonia + rodio + souvlaki)"]
    PB --> MOB["MobileNativePlaybackAdapter (Tauri Plugin: ExoPlayer / AVPlayer)"]

    CAP --> UI_ADAPT["Adapta Configuracoes, Erros de MPD, Downloads e LLM"]
```

### 3.1 Contrato `RuntimeCapabilities` (`@udeck/contracts` + `GET /api/capabilities`)

O backend/runtime expõe as capacidades reais do host para que a UI se ajuste automaticamente:

```ts
export type PlaybackBackendKind =
  | "mpd"
  | "http_audio"
  | "rust_audio"
  | "mobile_native";

export interface RuntimeCapabilities {
  platform: "linux" | "windows" | "macos" | "android" | "ios";
  mode: "desktop_local" | "mobile_companion" | "mobile_standalone";
  playbackBackends: PlaybackBackendKind[];
  activePlaybackBackend: PlaybackBackendKind;
  supportsManagedMpd: boolean;
  supportsUnixSockets: boolean;
  supportsLocalDownloads: boolean;
  supportsLocalLlm: boolean;
  supportsBackgroundAudio: boolean;
}
```

**Comportamento derivado na UI:**
- Se `supportsManagedMpd === false`: oculta seletor de "MPD interno", oculta campo de socket Unix e não exibe o banner de erro `"MPD interno indisponível"`.
- Se `supportsLocalDownloads === false` (ex.: iOS ou Companion desconectado): bloqueia ações de download local ou roteia a execução para o host desktop pareado.
- Se `supportsLocalLlm === false`: mantém apenas os modos `Quick` (regras determinísticas + MusicBrainz) sem exibir controles de download de GGUF.

### 3.2 Alternativas de Playback sem MPD (Windows e Linux sem MPD)

O frontend já opera sobre a abstração `PrototypePlaybackEngine`. Para substituir o MPD onde ele não existe (ou quando o usuário não quer instalar MPD no Linux), há duas opções de adaptador:

| Critério | Opção A: `HttpAudioPlaybackAdapter` | Opção B: `RustAudioPlaybackAdapter` |
|---|---|---|
| **Como funciona** | Endpoint `GET /api/tracks/{id}/audio` com suporte a HTTP `Range` + elemento `<audio>` no WebView + `navigator.mediaSession` | Comandos Tauri em Rust usando `symphonia` (decodificação) + `rodio` (saída de áudio) + `souvlaki` (MPRIS/SMTC) lendo direto do disco |
| **Cobertura de formatos** | Depende dos codecs do WebView2/WebKitGTK (cobre `m4a`, `mp3`, `opus`, `flac` na maioria dos sistemas modernos) | Independente do WebView; decodifica `mp3`, `m4a/aac`, `opus`, `flac`, `ogg`, `wav` de forma idêntica |
| **Controle de mídia do SO** | `navigator.mediaSession` (teclas de mídia básicas no WebView) | Integração nativa completa (SMTC no Windows, MPRIS2 no Linux) |
| **Complexidade de entrega** | **Baixa** (pouco código em Python + TypeScript, sem dependências Rust extras) | **Média** (novo estado de fila/player em Rust + eventos Tauri) |
| **Gapless / Crossfade** | Limitado pelo `<audio>` HTML5 | Viável com controle direto do buffer de áudio |

**Recomendação pragmática:** iniciar pela **Opção A** na Fase B para destravar Windows rapidamente com baixo risco, mantendo a interface `PlaybackBackend` pronta para trocar ou evoluir para a **Opção B** caso surjam limitações de codec no WebView2 ou necessidade de gapless/SMTC completo.

---

## 4. Estratégia Mobile (Android & iOS)

No celular, o maior gargalo não é o React — é o áudio continuar tocando em segundo plano e a restrição de spawnar Python/`yt-dlp` no iOS.

### 4.1 Caminho 1 — Modo Companion + Offline Sync (Recomendado primeiro)

1. **Shell:** O mesmo frontend React (`apps/desktop`), já responsivo com barra lateral recolhível em trilho de ícones e dock móvel, roda dentro de **Tauri 2 Mobile**.
2. **Backend remoto pessoal:** O app mobile conecta-se ao sidecar Udeck rodando no PC do usuário via **LAN** ou **Tailscale** (mesma API HTTP autenticado por token).
3. **Sincronização offline:** O usuário marca faixas ou álbuns para cache offline no dispositivo móvel; os arquivos e capas são baixados do PC para o armazenamento local do app.
4. **Reprodução nativa:** Um plugin Tauri 2 aciona **Media3/ExoPlayer (Android)** e **AVQueuePlayer (iOS)**, garantindo reprodução em segundo plano, controles na tela de bloqueio, Android Auto / CarPlay e fones Bluetooth.

**Vantagens:** reaproveita ~95% do código atual, funciona tanto em Android quanto em iOS e evita manter Python/`yt-dlp` embarcados no celular.

### 4.2 Caminho 2 — Mobile Standalone (Fase posterior)

- **Biblioteca e metadados:** exige portar o índice SQLite, busca MusicBrainz e leitura/escrita de tags (`lofty` em Rust) para dentro do núcleo Tauri, eliminando a dependência do sidecar Python no dispositivo.
- **Downloads:** viável no Android via wrapper nativo (`youtubedl-android`), mas inviável na App Store do iOS pelas restrições de execução de código/binários externos.

---

## 5. Builds Modulares por Plataforma

Para evitar empacotar dependências incompatíveis em alvos que não as suportam (como código de MPD no Windows/Mobile ou sidecar Python no iOS):

### 5.1 Features no Cargo (`apps/desktop/src-tauri/Cargo.toml`)

- `default = ["mpd-bridge", "local-sidecar"]` (Linux desktop)
- `windows-desktop`: `["local-sidecar", "native-audio"]` (sem `mpd-bridge`)
- `mobile-companion`: `["mobile-audio"]` (sem `local-sidecar`, sem `mpd-bridge`)

### 5.2 Empacotamento Windows (`.exe` / NSIS)

- **Sidecar Python:** compilar `core/python-api` com **Nuitka** ou **PyInstaller** gerando `udeck-api.exe` em `apps/desktop/src-tauri/binaries/` (seguindo o target triple exigido pelo Tauri `externalBin`).
- **Binários auxiliares:** empacotar `ffmpeg.exe` e `yt-dlp.exe` junto aos recursos ou `binaries/` e garantir `CREATE_NO_WINDOW` em todos os subprocessos (`platform_utils.subprocess_kwargs("win32")`).
- **Pathing e encoding:** usar `pathlib.Path` e UTF-8 explícito para caminhos com acentuação e espaços (`C:\Users\...\Music`), evitando suposições de `/` ou `AF_UNIX`.

---

## 6. Roadmap em Fases (Menor para Maior Custo)

| Fase | Objetivo | Entregáveis principais | Critério de pronto |
|---|---|---|---|
| **Fase A** | Contratos e Capabilities | `RuntimeCapabilities` em `@udeck/contracts`; `GET /api/capabilities`; UI adapta configurações de MPD/LLM/Downloads conforme capabilities | UI não exibe erros nem opções de MPD quando `supportsManagedMpd === false` |
| **Fase B** | Motor de áudio sem MPD | `HttpAudioPlaybackAdapter` (`GET /api/tracks/{id}/audio` com `Range` + `<audio>`) ou `RustAudioPlaybackAdapter`; seleção automática quando MPD não existe | Reprodução, fila, seek, volume, repeat/random e troca de faixa funcionam sem `mpd` rodando |
| **Fase C** | Empacotamento Windows | Build de `udeck-api.exe` + `ffmpeg.exe`; `tauri.conf.json` + NSIS; pipeline CI validando Linux + Windows | Instalador NSIS abre no Windows, baixa faixa, edita tags e toca áudio local sem janela de console extra |
| **Fase D** | Tauri 2 Mobile (Companion + Offline) | `tauri android init`; plugin de áudio nativo (ExoPlayer); pareamento com PC (LAN/Tailscale) + download/cache offline | App Android toca fila offline com tela bloqueada e gerencia biblioteca/downloads no PC |
| **Fase E** | Builds modulares & Standalone | Cargo features por alvo (`mpd-bridge`, `native-audio`, `mobile-audio`); avaliação de port gradual de tags/SQLite para Rust no Mobile | Cada plataforma compila apenas os módulos compatíveis sem código morto ou binários extras |

---

## 7. Decisões em Aberto (Próximos Passos)

Antes de iniciar a implementação da **Fase B** e **Fase D**, definir:

1. **Motor de áudio padrão no Windows (e fallback Linux sem MPD):** iniciar pela **Opção A** (`Range` stream + `<audio>` para entrega rápida) ou ir direto para a **Opção B** (motor Rust `symphonia` + `rodio` + `souvlaki`)?
2. **Escopo inicial do Mobile:** validar primeiro **Companion + Offline Sync** (Android + iOS) ou priorizar **Android Standalone**?

# Udeck Mobile — Propostas #8 a #12 (Relatório de Evidências TDD)

Data: 2026-12-31  
Branch de integração: `main` (HEAD após suíte: `c32c7fc`)  
Escopo: Propostas **#8, #9, #10, #11 e #12** do relatório mobile (29/12), executadas via `/tdd-workflow` em branches dedicadas (`feat/mobile-XX-...`) com ciclo **RED → GREEN → `git merge --no-ff`**.

> Nota: O benchmark em aparelho Android real (`benchmarks/DOWNLOAD_REPORT_ANDROID.md`) permanece adiado conforme instrução do usuário (`"termine , testamos no mobile depois"`), pois `adb devices -l` não detectou nenhum dispositivo conectado.

---

## 1. Resumo das Branches e Commits TDD

| Item | Branch | RED Commit | GREEN Commit | Merge em `main` |
|---|---|---|---|---|
| **#8** Ajustar capa no disco do player | `feat/mobile-08-disc-cover-crop` | `a36e84b` (`test(mobile-08): add reproducer for disc cover crop adjustment`) | `d537c1b` (`feat(mobile-08): add per-track disc cover crop and zoom adjustment`) | `d01be47` |
| **#9** Versão "Tema" do YouTube (capa e download) | `feat/mobile-09-youtube-topic-version` | `d9cd592` (`test(mobile-09): add reproducers for YouTube Topic/Tema detection and UI`) | `2a2ae09` (`feat(mobile-09): support YouTube Topic/Tema versions in download and cover search`) | `3a8777d` |
| **#10** Visualizador de espectro multiplataforma | `feat/mobile-10-spectrum-visualizer` | `612f286` (`test(mobile-10): add reproducer for cross-platform FFT spectrum visualizer`) | `9a15ad1` (`feat(mobile-10): implement Rust symphonia FFT spectrum analyzer and cross-platform visualizer`) | `65a318f` |
| **#11** Gravar edições no arquivo de áudio | `feat/mobile-11-write-audio-tags-verify` | `bcf98df` (`test(mobile-11): add reproducer for verified atomic audio tag writes and batch failure reporting`) | `a89abca` (`feat(mobile-11): verify atomic tag writes before replace and report batch file failures`) | `a8e3951` |
| **#12** Exportar e compartilhar seleções (`.udeck`) | `feat/mobile-12-export-import-udeck` | `7bef5f4` (`test(mobile-12): add reproducer for .udeck export and import`) | `78ccf8e` (`feat(mobile-12): add .udeck selection export and import`) | `689181c` (+ `c32c7fc`) |

---

## 2. Especificação de Testes e Implementação

### #8 — Ajustar a capa no disco do player (`feat/mobile-08-disc-cover-crop`)
- **Arquivos:**
  - `apps/desktop/src/components/mobile/player/discCoverAdjustment.ts` — persistência por faixa `{ x, y, zoom }` em `localStorage` (`udeck.discCoverAdjustments.v1`), clamping (`zoom` em `[1, 3]`, `x`/`y` em `[-(zoom - 1)/2, +(zoom - 1)/2]`) para nunca deixar área vazia dentro do disco, reset e formatador de CSS transform.
  - `apps/desktop/src/features/covers/TrackCoverSheet.tsx` — opção `"Ajustar no disco"` com prévia circular e furo central, arraste para mover, pinça/roda/slider para zoom, `"Redefinir"` e `"Salvar ajuste"`; zera o ajuste ao trocar a capa.
  - `apps/desktop/src/components/mobile/player/PictureDiscStage.tsx`, `MobileFullPlayer.tsx`, `App.tsx` — aplica o ajuste exclusivamente no disco do player e escuta `udeck:disc-cover-adjusted` e `udeck:covers-updated`.
- **Teste:** `apps/desktop/tests/mobile-disc-cover-crop.test.tsx` (5 testes).

### #9 — Versão "Tema" do YouTube (`feat/mobile-09-youtube-topic-version`)
- **Arquivos:**
  - `crates/udeck-core/src/ports/downloader.rs`, `adapters/desktop_ytdlp.rs`, `albums.rs`, `cover_search.rs`, `plans.rs`, `crates/tauri-plugin-udeck-android/src/models.rs`, `apps/desktop/src-tauri/src/{commands.rs,android_adapters.rs}` — detecção de canais terminando em `"- Topic"` / `"- Tema"` ou descrição `"Provided to YouTube by"`; busca extra `ytsearch3:{query} Topic` quando não houver candidato Topic na primeira busca; priorização somente quando artista, título e duração batem; fonte `youtube_topic` com `needs_square_crop: true`.
  - `packages/contracts/src/{schemas.ts,engine.ts}`, `apps/desktop/src/engine/{tauriEngine.ts,mockEngine.ts}`, `ChatMessageList.tsx`, `CoverSearchPanel.tsx` — selo `"Tema"` nas opções de download e na procura de capa, com prévia de recorte central 1:1 (`object-cover object-center`).
- **Testes:** `crates/udeck-core/tests/youtube_topic_tests.rs` (5 testes) + `apps/desktop/tests/mobile-youtube-topic.test.tsx` (2 testes).

### #10 — Visualizador de espectro multiplataforma (`feat/mobile-10-spectrum-visualizer`)
- **Arquivos:**
  - `crates/udeck-core/src/spectrum.rs`, `crates/udeck-core/src/lib.rs`, `crates/udeck-core/Cargo.toml` — decodificação de áudio com `symphonia` e FFT radix-2 Cooley-Tukey em Rust puro (~30 fps, 24 bandas + frequência dominante), com cache em disco por faixa.
  - `apps/desktop/src-tauri/src/{commands.rs,lib.rs}` — comando Tauri `get_track_spectrum`.
  - `apps/desktop/src/components/SpectrumVisualizer.tsx`, `PlayerView.tsx`, `MobileFullPlayer.tsx` — componente compartilhado sincronizado com o relógio de reprodução (desktop e mobile).
- **Testes:** `crates/udeck-core/src/spectrum.rs` (`spectrum::tests`, 2 testes) + `apps/desktop/tests/mobile-spectrum-visualizer.test.tsx` (2 testes).

### #11 — Gravar as edições no arquivo de áudio (`feat/mobile-11-write-audio-tags-verify`)
- **Arquivos:**
  - `crates/udeck-core/src/tags.rs` — gravação atômica em arquivo temporário + reabertura de verificação (`verify_audio_file_readable`) antes de substituir o original, removendo o temporário em caso de falha.
  - `apps/desktop/src-tauri/src/{commands.rs,lib.rs}`, `packages/contracts/src/engine.ts`, `apps/desktop/src/engine/tauriEngine.ts`, `mockEngine.ts`, `App.tsx` — suporte a edição individual e em lote com relato explícito de falhas por arquivo (título e motivo).
- **Testes:** `crates/udeck-core/src/tags.rs` (`tags::tests`, 6 testes) + `apps/desktop/tests/mobile-write-audio-tags.test.tsx` (1 teste).

### #12 — Exportar e compartilhar seleções `.udeck` (`feat/mobile-12-export-import-udeck`)
- **Arquivos:**
  - `apps/desktop/src/utils/udeckSelection.ts` — formato JSON `.udeck` v1 (sem áudio nem caminhos locais), validação, comparação com a biblioteca por `videoId` ou `artist` + `title` normalizados, compartilhamento via `navigator.share` com fallback para download `.udeck`.
  - `apps/desktop/src/components/mobile/ImportSelectionSheet.tsx`, `MobileLibraryControls.tsx`, `LibraryView.tsx`, `App.tsx` — botões `"Exportar .udeck"` e `"Importar .udeck"`, folha de importação que marca/pula faixas já existentes, permite selecionar faixas, baixa direto por `videoId` ou busca por artista/título/duração com confirmação.
- **Testes:** `apps/desktop/tests/mobile-export-import-udeck.test.tsx` (7 testes).

---

## 3. Verificação Final na `main` (após o último edit `c32c7fc`)

Comandos executados:
```bash
pnpm test:all && pnpm --filter @udeck/desktop typecheck && cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml
```

Resultados observados:
- `cargo test -p udeck-core`: **PASS** (131 unit tests + suítes de integração `cover_search_tests`, `wave1_core_tests`, `wave2_scan_saf_tests`, `wave3_db_scan_tests`, `youtube_topic_tests`)
- `pnpm test:tokens`: **PASS**
- `pnpm test:contracts`: **PASS**
- `pnpm test:desktop`: **PASS** — `Test Files  98 passed (98)`, `Tests  479 passed (479)` (Duração: `49.45s`)
- `pnpm --filter @udeck/desktop typecheck` (`tsc --noEmit`): **PASS** (exit code `0`)
- `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml`: **PASS** (exit code `0`)
- `~/.local/bin/graphify update .`: **PASS** (`4985 nodes, 12831 edges, 227 communities`)

---

## 4. Lacunas e Próximos Passos Conhecidos
1. **Teste em aparelho Android real:** Escrita de tags via SAF (`#11`), compartilhamento nativo Android (`#12`), espectro em arquivos Opus/M4A no celular (`#10`) e benchmark Android (`benchmarks/DOWNLOAD_REPORT_ANDROID.md`) dependem de conexão USB/ADB com o dispositivo físico.
2. **Pre-existing dirty/untracked files preservados fora do escopo:** `README.md` (modificado previamente) e `benchmarks/{DOWNLOAD_REPORT.md,album_urls.json,download_benchmark.py}` (não rastreados) foram mantidos intocados.

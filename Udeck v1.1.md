# Udeck v1.1: arquitetura e fluxos (revisado)

Esta versão aplica as correções da validação: storage Android, segurança da API local, paridade entre motores, regras de duplicados e métricas da Fase 0. Mudanças em relação à v1.0 estão marcadas com **(v1.1)**.

## 1. Visão e princípio central

Udeck é um utilitário de música para **Desktop (Windows/Linux)** e **Android** (sem iOS). O usuário busca, baixa, organiza e deduplica sua biblioteca localmente, com um LLM minúsculo opcional no dispositivo.

> **Regra de ouro:** código determinístico mede e executa. O modelo local só classifica, formata e explica. O usuário sempre decide.

- **Sem backend próprio (v1.1):** biblioteca, SQLite, metadados e inferência rodam 100% localmente. Busca e download dependem do YouTube; o modelo é baixado uma vez do Hugging Face. Depois disso, biblioteca e IA funcionam offline.
- **Modelo como acelerador opcional:** Quick Search, Download e Duplicate Review funcionam com o modelo desligado, por regras.
- **Seguro por padrão:** nenhum arquivo é apagado automaticamente. Duplicatas descartadas vão para `.trash` com log de undo de 30 dias.
- **Distribuição (v1.1):** apps com yt-dlp não são aceitos na Play Store e o uso viola os ToS do YouTube. Android via sideload/F-Droid; avaliar o risco antes de qualquer lançamento público.

## 2. Arquitetura e layout do monorepo

```text
udeck/
├── packages/
│   ├── contracts/        # Schemas Zod, tipos e FIXTURES compartilhadas (v1.1)
│   ├── tokens/           # Design tokens Tailwind + NativeWind
│   └── llm-assets/       # Prompts, JSON Schemas e gramáticas GBNF
├── apps/
│   ├── desktop/          # Tauri 2 + React + Vite + shadcn/ui + Tailwind
│   └── android/          # Expo (Dev Build) + Expo Router + RN Reusables + NativeWind
└── core/
    └── python-api/       # FastAPI + sse-starlette, yt-dlp, ffmpeg, mutagen, Chromaprint, SQLite
```

### Matriz de componentes

| Camada | Desktop (Tauri 2) | Android (Expo Dev Build) | Sandbox de validação (Termux) |
| --- | --- | --- | --- |
| UI e estado | React, shadcn/ui, Zustand, TanStack Query | Expo Router, RN Reusables, FlashList, Zustand, TanStack Query | App Android apontando para o Termux |
| Busca e download | `yt-dlp` em Python atrás do FastAPI, **com auto-update (v1.1)** | Módulo nativo sobre `youtubedl-android` (yt-dlp com auto-update) | `yt-dlp` no Termux |
| Áudio e metadados | `ffmpeg` + `mutagen`; **passthrough m4a/opus por padrão, MP3 opcional (v1.1)** | m4a via `youtubedl-android` **com módulo ffmpeg para capa e tags (v1.1)**; opus/WebM só sem tags | `ffmpeg` + `mutagen` |
| Sinais de duplicados | `ffprobe` + Chromaprint + `rapidfuzz` | Título normalizado + duração + tamanho + completude de tags (sem Chromaprint) | Scanner Python |
| Runtime do LLM | `llama-server` como sidecar Tauri | `llama.rn` (JSI, ARM NEON / OpenCL) | `llama-server` no Termux |
| Modelo padrão | Qwen3 1.7B Q4\_K\_M (**confirmar tamanho real, \~1,2–1,3 GB (v1.1)**) | Qwen3 0.6B Q4\_K\_M em 4–6 GB de RAM; 1.7B em 8 GB+ | A/B 0.6B vs 1.7B |
| Armazenamento | SQLite + `~/Music/Udeck` + `.trash` | `expo-sqlite` + **MediaStore/SAF (`DocumentFile`) (v1.1)** | `~/storage/music` |

### Adaptador `UdeckEngine`

Os dois clientes usam uma única interface TypeScript, então as telas são idênticas.

- **Desktop (`HttpEngine`):** chama o FastAPI (`POST /search`, `POST /downloads`, `GET /downloads/events` por SSE, `GET /duplicates`, `POST /llm/*`).
- **Android (`LocalNativeEngine`):** chama `youtubedl-android`, `expo-sqlite` e `llama.rn` no mesmo processo.
- **Paridade (v1.1):** normalização de título e regras de duplicados têm **fixtures compartilhadas** em `packages/contracts` (entrada, saída esperada). Os dois motores rodam os mesmos testes em CI.

### Segurança da API local do desktop (v1.1)

- Porta aleatória, escolhida pelo Tauri a cada execução (não fixa em `:8765`).
- Token efêmero gerado pelo Tauri e exigido em todo request.
- Checagem de `Origin`/`Host` e CORS fechado, contra CSRF e DNS rebinding.
- Endpoints destrutivos (`cleanup`, `move_to_trash`) só aceitam um plano previamente confirmado.

### Armazenamento no Android (v1.1)

- Biblioteca e `.trash` via MediaStore ou SAF (`DocumentFile`); sem `MANAGE_EXTERNAL_STORAGE`, exceto em build sideload opcional.
- `.trash` fica na mesma árvore SAF concedida pelo usuário, para evitar cópia entre volumes.
- Mover entre volumes vira cópia + apagar, e o `activity_log` registra as duas etapas.

## 3. Contratos de dados e do LLM

### Entidades

- **`Track`:** `id`, `path`, `title`, `artist`, `album`, `duration_sec`, `bitrate_kbps`, `codec`, `file_size_bytes`, `has_cover`, `fingerprint?`, `is_live` **(v1.1)**, `created_at`
- **`DownloadJob`:** `job_id`, `query`, `source_url`, `status` (`queued | downloading | converting | tagging | done | error | canceled`) **(v1.1)**, `progress_pct`, `output_path`, `error_message?` **(v1.1)**
- **`DuplicateGroup`:** `group_id`, `confidence_tier` (`high | possible`), `signals[]`, `copies[]`, `rule_winner_id`, `llm_verdict?`
- **`ActivityLogEntry` (v1.1):** `id`, `action`, `targets[]`, `before_state` (paths e tags anteriores, para `rename` e `write_tags`), `created_at`, `expires_at` (30 dias, com job de purga)

### Restrições do LLM

1. **Decodificação com gramática:** sempre `.gbnf` (ou `response_format` JSON Schema) ancorada em `{`.
2. **Sem blocos de raciocínio:** `/no_think` nos Qwen3, para manter a latência móvel abaixo de 2 s.
3. **Limites:** `temperature: 0.1`, `max_tokens: 200`, no máximo 3 ações propostas por resposta.
4. **Contexto (v1.1):** alvo de 512 tokens, **medido na Fase 0**. Se o prompt real não couber, subir para 768 ou 1024, ou reduzir para 1 few-shot.
5. **Few-shot:** 2 exemplos por prompt (um título bagunçado em português, um em inglês com "Official Video").
6. **O modelo nunca emite paths (v1.1):** só índices de cópias ou filtros tipados (ex.: `bitrate < 128`) que o código resolve contra o grupo real. Qualquer saída inválida cai silenciosamente nas regras.
7. **Entrada não confiável (v1.1):** títulos e canais do YouTube são tratados como dados hostis (prompt injection). As defesas são gramática, validação de índices e Confirm em ações destrutivas.

### Intents do Ask Mode

| Intent | Exemplo | Regra de execução |
| --- | --- | --- |
| `search` | "under pressure queen" | Roda `ytsearch3` e mostra 3 cards |
| `download_result` | "baixa o segundo" | Só com `resultSet` ativo; exige Confirm |
| `retry_query` | "nenhum, tenta live aid" | Reescreve a query, limpa o `resultSet` e busca de novo |
| `review_dupes` | "mostra duplicados" | Abre a tela de Duplicate Review |
| `library_query` | "o que baixei esta semana?" | Consulta SQLite determinística |
| `cleanup` | "apaga os de 128 kbps" | Lista os arquivos exatos, exige Confirm, move para `.trash` |
| `undo` | "desfaz" | Reverte a última entrada do `activity_log` |
| `cancel` **(v1.1)** | "cancela o download" | Cancela o job ativo |
| `retry_job` **(v1.1)** | "tenta de novo" | Reenfileira um job com `error` |
| `unknown` | Confiança < 0,6 | Pergunta ou volta ao Quick Search |

## 4. Fluxos principais

### Fluxo A: Quick Search e download (padrão, sem LLM)

1. O usuário digita o título na caixa única (Quick Mode ligado por padrão).
2. O `UdeckEngine` roda `ytsearch3:<query> audio` sem chamar o LLM.
3. A UI mostra 3 cards (título, canal, duração) e sinaliza se já há item parecido na biblioteca.
4. Ao tocar num card, o áudio baixa (m4a no Android; m4a/opus por passthrough no desktop, MP3 só se escolhido), as tags são gravadas e o progresso chega ao vivo.
5. Em "Nenhum destes", o `parse_query` (0.6B) pode limpar a query e repetir a busca.

### Fluxo B: Ask Mode

1. O usuário liga o Ask Mode e escreve em linguagem natural.
2. O runtime monta contexto mínimo (últimos 3 turnos, IDs do `resultSet`, contagens da biblioteca) e chama `chat_router.gbnf`.
3. Guardrails: confiança < 0,6 gera pergunta; `download_result` sem `resultSet` força `search`; ações destrutivas ou downloads mostram um Plan Card com Confirm; sem modelo ou com OOM, aparece o aviso "Ask mode off" e roda o Fluxo A.

### Fluxo C: Detecção de duplicados e limpeza assistida

1. **Scan determinístico:** agrupa por título/artista normalizados, duração, bitrate, tamanho, completude de tags e Chromaprint (desktop).
2. **Classificação de "live" (v1.1):** uma cópia é `is_live` se o título ou as tags tiverem marcadores como "live", "ao vivo", "concert" ou "acoustic session", ou se a duração diferir mais de 15 s do grupo. Estúdio vs. estúdio usa ±2 s.
3. **Tiers (v1.1):** estúdio vs. live nunca passa de `possible`. No Android, sem Chromaprint, título + duração sozinhos nunca geram `high`.
4. **Vencedor por regras (v1.1):** primeiro codec (lossless > AAC/Opus > MP3 de mesma origem), depois bitrate como desempate, depois tags completas, depois maior tamanho. Um MP3 de 320 kbps com fonte de 128 kbps não vence por bitrate.
5. **Veredito do LLM sob demanda:** com o modelo ativo e a checagem de RAM aprovada, ele recebe só fatos medidos e devolve `keep`, `confidence`, 1 frase de `reason` e até 3 ações tipadas (`rename`, `write_tags`, `embed_cover`, `move_to_trash`).
6. **Execução segura:** ações vêm como checkboxes (desmarcadas se confiança < 0,6). **Apply** executa as marcadas e grava no `activity_log` o estado anterior de cada arquivo, para o undo.

### Fluxo D: Ciclo de vida do modelo e proteção de RAM

1. **Instalador enxuto:** o instalador exclui os pesos do modelo. O desktop ainda inclui sidecars (Python, ffmpeg, fpcalc, llama-server), então o tamanho real é de centenas de MB (v1.1). Quick Mode funciona no primeiro uso.
2. **Download retomável:** o GGUF vem do Hugging Face com verificação SHA-256.
3. **Lazy load e pré-checagem:** o modelo só carrega sob demanda, com RAM livre ≥ 1,5× o tamanho dele. Só uma instância por vez.
4. **Unload por inatividade:** após 60–90 s sem uso, ou antes de jobs pesados de `yt-dlp` em Androids com pouca RAM.

## 5. Validação e roadmap por fases

| Fase | Objetivo | Critério de saída |
| --- | --- | --- |
| 0: Benchmark | Qwen3 0.6B vs. 1.7B vs. só regras em 20 títulos bagunçados, 30 grupos de duplicados e 60 falas de chat; **spike do `youtubedl-android` (v1.1)** | **Acurácia semântica (v1.1):** intent correto, `keep` correto e query limpa, com ganho mínimo definido sobre regras (ex.: +10 p.p. em intent); latência de rota < 2 s; contexto real medido em tokens; "zero ações em arquivo errado" garantido pela validação de índices, não pelo benchmark |
| 1: Contratos e núcleo Python | Congelar schemas Zod/JSON e **fixtures compartilhadas (v1.1)**; encapsular `yt-dlp`, SQLite e scanner no FastAPI | Endpoints com SSE, `.trash`, undo e purga de 30 dias; API com porta aleatória e token |
| 2: MVP desktop (Tauri 2) | Quick Search, Library, Duplicate Review e Ask Mode com sidecar `llama-server` | Fluxo offline completo em Windows/Linux, com auto-update do `yt-dlp` |
| 3: Port Android (Expo) | Portar telas com RN Reusables + NativeWind; ligar `youtubedl-android` e `llama.rn`; **storage via MediaStore/SAF (v1.1)** | APK standalone com Quick Mode, Ask Mode e inferência com RAM guard; mesmos testes de fixtures passando |

## 6. Pontos em aberto

- Confirmar o tamanho real do Qwen3 1.7B Q4\_K\_M e ajustar a regra de RAM.
- Decidir a estratégia de distribuição do Android (sideload vs. F-Droid) e o risco de ToS.
- Confirmar a compatibilidade entre NativeWind e a versão do Tailwind (v4) em `packages/tokens`.
- Definir o valor numérico do ganho mínimo sobre regras na Fase 0.

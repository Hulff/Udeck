# Guia de Implementação — Udeck Mobile UI (Android / WebView)

> **Repositório:** Monorepo Udeck (`pnpm`, `apps/desktop` em React + TypeScript + Tailwind + Tauri 2, GPL-3.0).  
> **Objetivo:** Implementar a nova UI mobile (`< 768px`, viewports Android `360px–412px`) com preview navegável via `pnpm --filter @udeck/desktop dev` (usando mocks locais quando fora do Tauri), **sem regressões no layout desktop (`>= 768px`)**.

---

## 0. Leitura Obrigatória e Guardrails

Antes de editar qualquer arquivo, leia:
1. `apps/desktop/src/` — rotas, Sidebar, Biblioteca, Chat, Player/Mini-player, Fila, Downloads, Organizar/Duplicados, Histórico e wrapper de chamadas `invoke` do Tauri.
2. Arquivo(s) de **design tokens** e configuração de Tailwind/CSS.
3. Os scripts de verificação:
   - `pnpm test:tokens`
   - `pnpm test:contracts`

### Regras invioláveis
- **Design Tokens:** reutilize exclusivamente os tokens de cor, borda, tipografia e espaçamento já existentes. Não invente cores fora da paleta do projeto.
- **Zero regressão no Desktop (`>= 768px`):** a sidebar fixa e o layout desktop devem permanecer intactos acima do breakpoint `md` (`768px`).
- **Iconografia (`lucide-react`):** use **exclusivamente `lucide-react` (`lucide.dev`)**. **Proibido usar emojis** (`💬`, `📁`, `🗑`, etc.) ou caracteres Unicode improvisados (`↻`, `⋮`, `≡+`).
- **Ícones estritamente monocromáticos (preto e branco):** todos os ícones devem usar `currentColor` (`#f1f5f4` / `#8f9b99` sobre superfícies escuras e `#090d0e` / `#061b14` sobre botões claros/accent). **Nenhum ícone colorido.**
- **Escala padrão de ícones:**
  - Bottom Nav & Header: `20px`
  - Controles do Player / Sheets / Ações principais: `18px–22px`
  - Chips / Busca / Metadados inline: `15px–16px`
- **Alvos de toque:** mínimo `44×44px` (preferencialmente `48×48px` em ícones soltos e na barra inferior).

---

## 1. Fundação Mobile, Safe Areas e Mock Preview

1. **`index.html`:** garanta `viewport-fit=cover` na meta viewport.
2. **Altura e Safe Areas:** use `100dvh` (fallback `100vh`) no container raiz mobile; aplique `env(safe-area-inset-top)` no header/full-player e `env(safe-area-inset-bottom)` na `bottom-nav`, nos bottom sheets e no padding inferior das listas.
3. **Breakpoint limpo:** crie um hook `useIsMobile()` (`matchMedia('(max-width: 767px)')`) combinado com classes `md:hidden` / `hidden md:flex` para separar o shell mobile do desktop sem montar árvores duplicadas.
4. **Mocks para preview no navegador (sem backend Rust):**
   - Detecte ambiente browser via ausência de `window.__TAURI_INTERNALS__`.
   - Forneça fallback mockado no wrapper de `invoke` respeitando os contratos reais (`pnpm test:contracts`):
     - **Biblioteca:** `760+` faixas determinísticas (para validar virtualização real), ~14 faixas com tags incompletas e alguns duplicados.
     - **Fila e Player:** estado real de reprodução, fila, `Consumir`, `Embaralhar`, `Repetir` e timer local de progresso.
     - **Chat / Downloads / Histórico:** respostas mockadas coerentes com `Quick | Hybrid | LLM`.

---

## 2. Shell Mobile (`< 768px`)

### 2.1 Header Compacto (`MobileHeader`)
- Altura: `56px + env(safe-area-inset-top)`, padding lateral unificado em `16px` à esquerda e `8px` à direita.
- Esquerda: logo **U-Wave** (`22px`) + título da aba atual.
- Direita: ação contextual (ex.: `RefreshCw` na Biblioteca) + **Configurações** (`Settings`, abrindo sheet/tela de configurações — removido da barra inferior).

### 2.2 Barra de Navegação Inferior (`MobileBottomNav`)
- Substitui a sidebar em `< 768px`. Altura: `64px + env(safe-area-inset-bottom)`.
- **5 abas fixas** com ícone Lucide `20px` + rótulo curto (`10.5px`) + micro-barra superior monocromática na aba ativa:
  1. `Chat` — `MessageSquare`
  2. `Biblioteca` — `Library`
  3. `Downloads` — `Download`
  4. `Organizar` — `Layers`
  5. `Histórico` — `History`

---

## 3. Biblioteca Mobile (`< 768px`)

### 3.1 Controles Superiores Recolhíveis (`MobileLibraryControls`)
- Padding horizontal unificado em `16px`, `gap: 10px`:
  1. **Busca em largura total** (`height: 44px`, ícone `Search` `16px`).
  2. **Linha única de chips rolável horizontalmente *full-bleed*** (`margin: 0 -16px; padding: 0 16px`, sem cortar nas bordas):
     - `Filtros` (`SlidersHorizontal`)
     - `Ordenar` (`ArrowUpDown` + texto dinâmico sem corte: `Mais recentes` / `A–Z` / `Duração`)
     - Visões: `Lista` (`List`) | `Caixa` (`Disc3`) | `Grade` (`LayoutGrid`)
     - Aviso de tags incompletas como **chip neutro discreto** (`Tag` + `14 tags` — **sem amarelo/laranja gritante**), clicável para ir à aba `Organizar`.
  3. **Linha única de resumo + ações:** contador (`760 faixas`, `tabular-nums`) à esquerda; botão primário **`Tocar todas`** (`Play`) + botão circular **`Embaralhar`** (`Shuffle`, só ícone) à direita.
- **Recolhimento no scroll:** ao rolar para baixo (`scrollTop > 70`), recolhe suavemente a busca e a linha de resumo (`grid-template-rows: 1fr -> 0fr`), mantendo os chips visíveis; reaparece ao rolar para cima ou trocar de visão.
- **Harmonia de cores na página 1:** capas placeholder sem imagem devem usar tons escuros dessaturados harmônicos com ícone sutil `Disc3` (não usar iniciais de 2 letras nem cores saturadas dissonantes). Reserve o verde-menta (`--accent`) para CTA primário, faixa em reprodução e progresso.

### 3.2 Visão `Lista` (Virtualizada — 760+ faixas)
- Virtualizar com **`@tanstack/react-virtual`** (`estimateSize: () => 68`, `overscan: 6`).
- Cada linha (`MobileTrackRow` envolvida em `React.memo`):
  - Altura fixa `68px` (`>= 64px`), padding esquerdo `16px`.
  - Capa `48×48px`, título e artista em destaque (**1 linha cada com `truncate`**), duração (`tabular-nums`) e botão `MoreVertical` (`44–48px`) que abre o **Track Actions Bottom Sheet** (`Tocar a seguir`, `Adicionar ao fim da fila`, `Favoritar`, `Editar tags`, `Sincronizar`, `Excluir`).
- **Gestos na linha:**
  - **Swipe para a direita** (`>= 84px`): adiciona a faixa à fila (fundo sutil accent, confirma ao soltar, feedback háptico leve se suportado).
  - **Swipe para a esquerda** (`<= -84px`): abre o Bottom Sheet de opções da faixa (fundo neutro elevado — sem laranja).
  - **Long-press (`~420ms`):** ativa modo de seleção múltipla com barra contextual no topo (`X selecionadas`, `ListPlus`, `Tag`, `Trash2`, `X`). Cancelar long-press imediatamente ao detectar movimento/scroll.

### 3.3 Visão `Caixa` (Pilha de Discos Imersiva)
- **Sem painel inferior externo e sem botões `↑`/`↓` extras:** a área central exibe **exclusivamente a pilha de capas**, maximizando o tamanho visual do disco (`width: min(306px, 100%)`, altura calculada via `ResizeObserver` sem sobrepor elementos).
- **Topbar própria (flex, não absoluta):** dica curta à esquerda + contador `n / total` à direita.
- **Capas de trás:** limpas, exibindo apenas a micro-faixa superior (`22px`, nome do álbum + índice `01..N`) para navegação por *scrub*.
- **Capa da frente (todas as informações e controles dentro da própria capa):**
  - **Topo-direito interno:** botões circulares P&B discretos (`40×40px`) para **Favoritar** (`Heart`), **Adicionar à fila** (`ListPlus`) e **Mais opções** (`MoreVertical`).
  - **Rodapé interno (sobre gradiente escuro suave):** Título, Artista e metadados (`álbum · duração · codec`) à esquerda + **botão circular Play/Pause (`48×48px`)** no canto inferior direito.
  - Botões internos devem chamar `stopPropagation` para não acionar o arraste da capa.
- **Gestos da Caixa:**
  - **Scrub:** tocar/arrastar nas bordas superiores das capas de trás destaca o disco sob o dedo e confirma ao soltar.
  - **Snap com inércia:** arrastar verticalmente na capa da frente avança/volta `1–3` discos conforme a velocidade; toque simples abre o Player em tela cheia.
  - Suporte a `wheel` no desktop para testes.

### 3.4 Visão `Grade`
- Grid de 2 colunas com `content-visibility: auto` nos cards e padding inferior livre da barra inferior + pod.

---

## 4. Pod Flutuante (Mini-Player Bolha Arrastável)

Substitui a barra fixa sobreposta para liberar espaço de tela:
- **Estado recolhido (`PodBubble`):** bolha circular `52×52px` com anel SVG circular de progresso ao redor (alimentado por estado isolado) e capa rotacionando suavemente quando tocando. Esmaece (`opacity: 0.42`) durante o scroll das listas.
- **Interações:**
  - **Toque simples:** abre o Player em tela cheia.
  - **Long-press (`~450ms`):** expande para o **`PodCard`** acima da bottom nav (capa, título/artista, `SkipBack`, `Play/Pause`, `SkipForward`, botão direto da **Fila** com contador e barra de progresso fina). Tocar fora ou em `ChevronDown` recolhe.
  - **Arraste:** move livremente dentro dos limites entre header e bottom nav, fazendo *snap* automático para a borda esquerda ou direita (ajustando `transform-origin` do `PodCard`).

---

## 5. Player em Tela Cheia e Fila Funcional no Celular

### 5.1 Player em Tela Cheia (`MobileFullPlayer`)
- Abre com `transform: translateY` + `opacity` (`220ms`), ocupando `100dvh` com safe areas.
- **Topbar:** `ChevronDown` (recolher), rótulo discreto, botão **`Maximize2`** (ativa Modo Foco imediatamente) e `MoreVertical` (opções da faixa).
- **Plataforma do toca-discos:** vinil concêntrico realista (`repeating-radial-gradient`, `animation-play-state: paused` ao pausar para parar no ângulo atual) + rótulo central com a capa + braço SVG (`Tonearm`) que rotaciona entre repouso e sobre o disco.
- **Controles:** título/artista, scrubber isolado, tempos `mono`, barra `[Shuffle] [SkipBack] [Play/Pause] [SkipForward] [Repeat]` e botão largo **`Fila de reprodução`** (`idx/total · Ver fila`).

### 5.2 Fila Funcional (`MobileQueueSheet`)
- **Bottom Sheet dedicado (`max-height: 78dvh`)** com scroll touch nativo (`overflow-y: auto; touch-action: pan-y`), acessível pelo `PodCard` e pelo `MobileFullPlayer`.
- **Estado real compartilhado (`queue[]`, `queueIdx`):** alimentado por `Tocar todas`, `Embaralhar`, swipe-right na lista, menu `⋮` (`Tocar a seguir` / `Adicionar ao fim da fila`), botão `Fila` na Caixa e seleção múltipla.
- **Ações na fila:**
  - Tocar na faixa pula imediatamente para ela;
  - `ChevronUp` / `ChevronDown` reordenam preservando o índice da faixa tocando;
  - `X` remove (mantendo ao menos 1 faixa);
  - Toggle **`Consumir`** (remove automaticamente a faixa tocada ao avançar) e **`Limpar`** (mantém apenas a faixa atual);
  - Faixas anteriores com `opacity: 0.45`, faixa atual destacada e rótulo `"Tocando a seguir"` antes das próximas.

---

## 6. Modo Foco / Imersão por Inatividade (Player & Biblioteca)

Melhora a experiência visual com o aparelho apoiado/parado tocando música:

- **Trigger:** timer de **`4000ms`** sem interação (`pointerdown`, `keydown`, `wheel`, `scroll`) — além de ativação manual pelo ícone `Maximize2` no Player.
- **Onde ativa:** apenas no **Player em tela cheia** ou na aba **Biblioteca** (`Caixa`, `Lista` e `Grade`).
- **Bloqueios (NUNCA entrar em Modo Foco quando):**
  - Qualquer Bottom Sheet estiver aberto;
  - Modo de seleção múltipla estiver ativo;
  - `PodCard` estiver expandido;
  - Algum `<input>` ou `<textarea>` estiver focado;
  - O usuário estiver em `Chat`, `Downloads`, `Organizar` ou `Histórico`.
- **No Player (`idle`):**
  - Topbar, slider/controles e botão da fila somem suavemente (`opacity: 0` + `translateY`).
  - O toca-discos amplia e se centraliza (`translateY + scale(1.1)`) e título/artista descem suavemente abaixo dele.
  - Uma barra de progresso minimalista (`2.5px`) aparece na base respeitando `safe-area-inset-bottom`.
- **Na Biblioteca (`idle-browse`):**
  - Header, `libControls`, `bottom-nav`, `podBubble`, `crate-topbar` e botões sobre a capa (`Favoritar`, `Fila`, `⋮`, `Play`) somem suavemente.
  - No modo `Caixa`, a pilha de capas centraliza e amplia (`scale(1.06)`), deixando o disco como peça central.
  - No modo `Lista`, os botões `⋮` somem e a lista ganha respiro vertical.
- **Regra obrigatória de despertar (`WakeShield`):**
  - Enquanto estiver em Modo Foco, uma camada transparente intercepta o **primeiro toque na tela** apenas para restaurar toda a UI — garantindo que o usuário nunca acione um botão escondido por acidente.

---

## 7. Chat Mobile (`< 768px`)

- Sugestões iniciais em grade `2×2` compacta.
- **Compositor fixo diretamente acima da `bottom-nav`** (`margin-bottom: calc(var(--nav-h) + env(safe-area-inset-bottom))`, **sem vão preto extra**).
- Linha única rolável horizontalmente com chips de escopo (`Música` | `Álbum` | `Últimas`) + separador + modo (`Quick` | `Hybrid` | `LLM`).
- `<textarea>` multilinha com auto-resize (até ~4 linhas, sem cortar texto) + botão enviar (`ArrowUp`, `44×44px`) sempre visível.
- Sem texto de aviso colidindo com a barra de gestos do Android.

---

## 8. Performance Estrita (WebView Android)

1. **Zero `backdrop-filter`** em qualquer elemento mobile (listas, cards, sheets, pod). Use superfícies sólidas dos tokens.
2. **Apenas `transform` e `opacity`** nas animações (`150ms–380ms`, `cubic-bezier(0.2, 0.8, 0.2, 1)`).
3. **Sem sombras pesadas** e **sem animações infinitas em itens de lista**.
4. **Virtualização obrigatória** na Biblioteca (`@tanstack/react-virtual`) + `React.memo` em `MobileTrackRow` + callbacks estáveis (`useCallback`).
5. **Progresso do Player isolado:** o tick de `currentTime` deve assinar somente micro-componentes de progresso (`PodProgressRing`, `MiniProgressBar`, `FullPlayerScrubber`, `IdleProgressBar`), sem re-renderizar a lista de 760 faixas, a Caixa nem o shell do Player.
6. **Acessibilidade:** respeitar `@media (prefers-reduced-motion: reduce)` desativando rotações e zerando transições.

---

## 9. Ordem Recomendada de Implementação

1. Criar `useIsMobile` + camada mock para browser (`!window.__TAURI_INTERNALS__`) + ajustes de `viewport-fit=cover` / `100dvh` / safe areas.
2. Montar o shell mobile (`MobileHeader`, `MobileBottomNav`, `MobileSheet` reutilizável) mantendo o desktop intacto (`>= 768px`).
3. Implementar `MobileLibrary` (`MobileLibraryControls` recolhível, `Lista` virtualizada com swipe + long-press, `Caixa` imersiva com controles dentro da capa e `Grade`).
4. Implementar `PlayerPod` (bolha arrastável + `PodCard`), `MobileFullPlayer` (vinil + braço + progresso isolado) e `MobileQueueSheet` (fila real funcional).
5. Implementar o hook `useIdleFocus` (timer `4000ms` + bloqueios + `WakeShield`) integrando Player e Biblioteca.
6. Ajustar `MobileChat`, `Downloads`, `Organizar` e `Histórico` ao espaçamento mobile.

---

## 10. Checklist de Validação Final

- [ ] `pnpm test:tokens` passa sem erros.
- [ ] `pnpm test:contracts` passa sem erros.
- [ ] `pnpm --filter @udeck/desktop build` passa sem erros de TypeScript/Vite.
- [ ] `pnpm --filter @udeck/desktop dev` abre navegável no navegador sem Rust, com 760+ faixas mockadas.
- [ ] Testado em **`360×800`**, **`390×844`** e **`412×915`**: zero texto cortado, zero sobreposição com barra do Android, zero emojis ou ícones coloridos.
- [ ] **Caixa:** sem painel inferior extra; Favoritar, Fila, Opções e Play funcionam dentro da capa da frente; *scrub* nas bordas e *snap* vertical suaves.
- [ ] **Fila:** abrir pelo Pod e pelo Player, adicionar via swipe/menu/Caixa/seleção múltipla, reordenar, remover, `Consumir` e `Limpar` funcionando no touch.
- [ ] **Modo Foco:** ativa após 4s no Player e na Biblioteca (Caixa/Lista), não dispara com sheet/input/chat aberto, e o 1º toque apenas desperta a UI.
- [ ] **Performance:** DevTools confirma ~15–25 linhas montadas no DOM para 760 faixas e re-render isolado apenas nos elementos de progresso durante a reprodução.
- [ ] **Regressão Desktop (`>= 768px`):** sidebar, Biblioteca, Chat e Player desktop idênticos ao comportamento anterior.
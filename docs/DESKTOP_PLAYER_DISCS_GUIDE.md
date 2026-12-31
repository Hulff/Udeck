# Guia de Implementação — Udeck Desktop Player (Carrossel de Discos + Fila Full-Bleed + Coreografia)

> **Repositório:** Monorepo Udeck (`pnpm`, `apps/desktop` em React + TypeScript + Tailwind + Tauri 2, GPL-3.0).  
> **Escopo:** Redesenhar o **Player Desktop (`>= 768px`)** unindo o **Carrossel 3D aberto** no palco superior, a **Barra de Estúdio** (Metadados à esquerda · **apenas Track Spectrum no meio** · **todos os controles à direita**), a **Fila horizontal em discos expandida até as bordas da tela (sem crop)** e a **coreografia completa de troca de discos** (incluindo *Fast-Flip* e *Modo Foco*).

---

## 0. Leitura Obrigatória e Restrições

Antes de alterar qualquer arquivo, leia:
1. Componentes atuais do Player Desktop, Fila, Sidebar, `useCoverPalette` / `AmbientBackdrop` e store de áudio em `apps/desktop/src/`.
2. Arquivo(s) de **design tokens** e configuração do Tailwind.
3. Testes existentes:
   - `pnpm test:tokens`
   - `pnpm test:contracts`

### Regras invioláveis
- **Tokens:** reutilize exclusivamente os design tokens do projeto (sem cores ou espaçamentos fora deles).
- **Ícones:** 100% **`lucide-react`**, estritamente **monocromáticos (`currentColor`)** — zero emojis.
- **Zero regressão no Mobile (`< 768px`):** aplicar este layout apenas no breakpoint desktop (`>= 768px`), mantendo o player mobile intacto.
- **Progresso isolado:** o tick de `currentTime` deve re-renderizar **apenas** o componente da `TrackSpectrum` / timestamps, nunca o Carrossel 3D nem a Prateleira de discos.

---

## 1. Arquitetura do Layout Desktop (Full-Bleed sem Crop)

Dentro do workspace à direita da sidebar recolhível, o Player ocupa `height: 100vh` (sem scroll na página) em **3 faixas verticais**:

### Regra de Expansão Horizontal (`overflow-x` sem crop)
- **NÃO prender o Carrossel 3D nem a Lista de Discos dentro de um container estreito com `max-width` e `overflow: hidden` cortando os discos antes das bordas da tela.**
- O workspace do Player deve permitir que:
  1. O **Carrossel 3D superior** ocupe **`width: 100%`** de ponta a ponta da área útil (discos laterais `±1`, `±2`, `±3` se estendendo até as bordas reais da janela).
  2. A **Fila horizontal de discos (base)** tenha o trilho (`.rail`) estendido **até o fim da tela (`width: 100%`, full-bleed)** com `padding-inline: 28px` nas extremidades, `overflow-x: auto` e `scroll-snap-type: x proximity` — sem caixa fechada cortando os discos nas laterais.
  3. Usar `padding-top: 16px` no trilho da fila para que o disco selecionado (`translateY(-10px) scale(1.05)`) e o mini-vinil espiando no topo não sejam cortados verticalmente.
- Apenas a **Barra de Estúdio** (faixa do meio) e o cabeçalho de ações da fila mantêm `padding-inline: 28px` (com `max-width` opcional apenas para o texto não ficar distante demais em monitores ultrawide, ou alinhados às margens de `28px`).

---

## 2. Anatomia das 3 Faixas do Player Desktop

### 2.1 Faixa 1 — Palco Superior Aberto (`DesktopDiscCarousel`)
- Ocupa `flex: 1; min-height: 250px; width: 100%`, aberto diretamente sobre o `AmbientBackdrop` dinâmico da música atual (sem card fechado sufocando o vinil).
- **Disco Central (`offset === 0`):**
  - Capa grande (`248×248px`, `rounded-2xl`) + **Vinil realista** (`238×238px`, sulcos via `repeating-radial-gradient` + brilho especular `conic-gradient` fixo + capa recortada no rótulo central `82×82px` + furo central) + **Braço SVG (`Tonearm`)**.
  - Clicar no disco central alterna Play/Pause.
- **Discos Laterais (`offset = ±1, ±2, ±3`):**
  - Posicionados em perspectiva horizontal com escala e opacidade decrescentes (`rotate(±5deg)`), exibindo etiqueta discreta na base (`#N · Título`).
  - Clicar em qualquer disco lateral dispara a transição para aquela faixa.
  - Suporte a `wheel` do mouse (com throttle leve `~110ms`) para navegar rapidamente pela fila.

### 2.2 Faixa 2 — Barra de Estúdio (`DesktopStudioBar`)
Layout em **3 colunas** (`grid-template-columns: minmax(210px, 260px) 1fr 252px`, `gap: 26px`, superfície `glass-card`, `margin-inline: 28px`):

1. **Coluna Esquerda — Metadados da Faixa Atual:**
   - Título (`18px bold`, 1 linha `truncate`), `Artista · Álbum (Ano)` e pills `mono` compactas (`codec`, `bitrate · sample rate`, `#atual/total`).
   - Micro-crossfade (`opacity` + `translateY(5px)`, `150ms`) na troca de faixa.
2. **Coluna Central — APENAS a Track Spectrum (`TrackSpectrum`):**
   - **Nenhum botão de controle no meio.** Apenas `[tempo atual mono] [waveform/spectrum de 44px clicável/arrastável] [duração total mono]` dentro de um trilho escuro sutil.
   - Componente isolado para assinar `currentTime` sem re-renderizar o resto do Player.
3. **Coluna Direita — TODOS os Controles Reunidos (`width: 252px`):**
   - **Linha 1 (Transporte):** `[Shuffle] [SkipBack] [Play/Pause (46px accent)] [SkipForward] [Repeat]`.
   - **Linha 2 (Auxiliares):** `[Heart (Favoritar)]` + **slider linear de volume** (`Volume2` + `<input type="range">` + `%` em `mono`).

### 2.3 Faixa 3 — Fila Horizontal em Discos (`DesktopCrateQueue`)
- Posicionada na base (`flex-shrink: 0`), sem crop lateral:
  - **Cabeçalho (`padding-inline: 28px`):**
    - Esquerda: `Fila em discos` + `N faixas · X min` (`mono`).
    - Direita: **barra contextual do disco selecionado** (`Título` + **`Tocar agora`** + **`Tocar a seguir`** (`ListStart`) + **`Remover`** (`Trash2`)) + toggles **`Consumir`** (`Flame`) e **`Limpar fila`**.
  - **Trilho Full-Bleed de Discos (`width: 100%; overflow-x: auto; padding: 14px 28px 12px`):**
    - Cards de `96×96px` lado a lado (`gap: 12px`).
    - Faixas já tocadas com `opacity: 0.44`; faixa atual com borda `--accent` e badge `Tocando`.
    - **Seleção na prateleira:** 1 clique eleva o disco (`translateY(-10px) scale(1.05)`) revelando o mini-vinil espiando atrás do topo e atualiza a barra contextual; duplo clique (ou `Tocar agora`) já inicia a faixa no carrossel superior.
    - Converter `wheel` vertical (`deltaY`) em `scrollLeft` quando o cursor estiver sobre a prateleira.
    - Sincronizar automaticamente com `scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" })` sempre que a faixa tocando mudar.

---

## 3. Coreografia de Animações na Troca de Discos

### 3.1 Princípios Técnicos Obrigatórios
- **Áudio em `0 ms`:** a troca no player de áudio dispara imediatamente; a animação acompanha sem bloquear.
- **Nós Persistentes no Carrossel:** cada faixa da fila deve manter sua `key` estável (`queueItemId`) e atualizar **apenas classes e `style.transform` / `opacity` / `zIndex`**. Nunca desmontar/remontar o carrossel inteiro na troca, ou o CSS perderá a interpolação suave.
- **Cancelamento seguro:** usar um `transitionToken` incremental (`useRef`) para limpar todos os `setTimeout` pendentes sempre que uma nova troca começar antes do fim da anterior.
- **GPU-only:** animar exclusivamente `transform` (`translate3d`, `scale`, `rotate`) e `opacity`.

### 3.2 Máquina de Estados (`DeckAnimPhase`)
```ts
export type DeckAnimPhase =
  | "playing"     // vinil sacado girando + braço pousado (rotate 10deg)
  | "paused"      // vinil recuado 14px parado no ângulo atual + braço em repouso (-16deg)
  | "stowing"     // Ato 1: braço levanta + vinil entra na capa + capa centraliza
  | "sliding"     // Ato 2: carrossel 3D desliza para a nova faixa
  | "fast-flip"   // Modo rápido quando o usuário troca várias vezes seguidas
  | "deploying";  // Ato 3: capa recua (-62px) e novo vinil desliza para fora (+70px)
```

### 3.3 Tokens de Motion (CSS)
```css
:root {
  --ease-vinyl-out: cubic-bezier(0.22, 1, 0.36, 1);
  --ease-vinyl-in:  cubic-bezier(0.4, 0, 0.2, 1);
  --dur-stow:       160ms;
  --dur-slide:      350ms;
  --dur-fast-flip:  170ms;
  --dur-deploy:     290ms;
  --dur-arm:        230ms;
  --dur-ambient:    780ms;
}
```

### 3.4 Timeline dos 4 Atos (Troca Normal: `~620 ms`)
1. **Ato 1 — Recolher (`0 ms → 115 ms` com overlap):**
   - Fase `stowing`: braço sobe (`-20deg`, `opacity: 0`), vinil pausa e entra na capa (`translate3d(4px,0,0) scale(0.92)`, `opacity: 0`), capa volta de `-62px` para `0px`.
2. **Ato 2 — Deslizar Carrossel (`115 ms → 325 ms`):**
   - Atualiza `currentIndex`, atualiza `--ambient-1 / --ambient-2` (`780ms`), entra em fase `sliding`.
   - Nós do carrossel interpolam `transform` 3D com micro-stagger (`abs(offset) * 18ms`) nos discos laterais.
   - Prateleira inferior centraliza o novo disco suavemente.
3. **Ato 3 — Sacar Novo Vinil (`325 ms → 505 ms`):**
   - Fase `deploying`: capa central desliza `-62px` à esquerda (contra-peso) enquanto o novo vinil sai para `+70px` à direita (`scale(0.92 → 1)`, `rotate(-26deg → 0deg)`, `opacity: 0 → 1`) e o braço aparece em repouso (`-16deg`).
4. **Ato 4 — Pousar Braço e Girar (`505 ms`):**
   - Fase `playing`: braço desce para `rotate(10deg)` e a rotação contínua do vinil inicia (`animation-play-state: running`).

### 3.5 Casos Especiais
- **Fast-Flip (skip repetido em `< 340 ms`):** pula o Ato 1, aplica `fast-flip` (`170 ms` nas capas, sem stagger), mantém vinil guardado e braço oculto enquanto o usuário continua avançando; apenas `190 ms` após o último comando dispara o **Ato 3 + Ato 4**.
- **Play / Pause no mesmo disco:** alterna diretamente entre `playing` e `paused`. Em `paused`, usa `animation-play-state: paused` (o disco **para exatamente no ângulo atual**, nunca volta para `0deg`) e recua o vinil de `+70px` para `+56px`.
- **Atalhos de teclado (fora de inputs):** `Space` (Play/Pause), `ArrowRight` / `ArrowLeft` (próxima/anterior com suporte a Fast-Flip), `Escape` (sair do Modo Foco).
- **Modo Foco (`Maximize2`):** oculta sidebar (`translateX(-100%)`), topbar (`translateY(-100%)`) e fila inferior, ampliando o carrossel central (`scale(1.12)`) com botão flutuante discreto para sair.
- **Acessibilidade (`prefers-reduced-motion: reduce`):** desativa rotação do vinil e reduz transições para crossfade simples de `opacity`.

---

## 4. Performance de Capas (Filas de 46+ Faixas)
- Na **Prateleira de Discos** e nos **discos laterais** (`±2`, `±3`), usar a thumbnail local (`128px` WebP deduplicada por álbum).
- No **Disco Central**, aplicar carregamento progressivo (`useProgressiveCover`: exibe a thumbnail imediatamente e faz upgrade para `600px` após `~180ms` de foco — evita travar durante Fast-Flip).
- Renderizar no DOM do carrossel apenas uma janela enxuta ao redor da faixa ativa (ex.: `offset` de `-5` a `+5`) para manter filas de 100+ faixas leves.

---

## 5. Checklist de Validação Final

- [ ] `pnpm test:tokens` passa sem erros.
- [ ] `pnpm test:contracts` passa sem erros.
- [ ] `pnpm --filter @udeck/desktop build` passa sem erros de TypeScript/Vite.
- [ ] **Sem crop horizontal:** em `1280×800`, `1440×900` e `1920×1080`, tanto o Carrossel 3D quanto a Prateleira de discos se expandem até as bordas reais da tela; o disco elevado na prateleira e seu mini-vinil não são cortados no topo.
- [ ] **Barra de Estúdio:** metadados à esquerda, **apenas Track Spectrum no meio** e **todos os controles (transporte + favorito + volume) à direita**.
- [ ] **Coreografia:** troca única executa os 4 atos suavemente; apertar `→` várias vezes ativa *Fast-Flip* sem o braço ficar batendo; Play/Pause mantém o ângulo exato do vinil.
- [ ] **Fila:** `Tocar agora`, `Tocar a seguir`, `Remover`, `Consumir`, `Limpar fila` e scroll horizontal via `wheel` funcionando e sincronizados com o Carrossel 3D.
- [ ] **Modo Foco & Acessibilidade:** `Maximize2` / `Esc` funcionam limpos; `prefers-reduced-motion` respeitado.
- [ ] **Regressão Mobile (`< 768px`):** layout mobile completamente intacto.

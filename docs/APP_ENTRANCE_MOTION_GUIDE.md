# Guia de Implementação — Animação de Entrada do Udeck (Desktop & Mobile)

> **Repositório:** Monorepo Udeck (`pnpm`, `apps/desktop` em React + TypeScript + Tailwind + Tauri 2, GPL-3.0).  
> **Direção aprovada:** **Proposta 1 — `U-Wave Pulse → Handoff`** (Desktop `>= 768px` e Mobile `< 768px`), sincronizada com a inicialização real da API local / biblioteca, **100% GPU (`transform` + `opacity`)** e desmontada do DOM após concluir.

---

## 0. Leitura Obrigatória e Restrições

Antes de editar código, inspecione:
1. `apps/desktop/index.html`, `apps/desktop/src/main.tsx` e o shell raiz (`App.tsx` / layout Desktop e Mobile).
2. Componente `UdeckLogo` (logo **U-Wave** de 5 barras), hook de inicialização da biblioteca/API local e `tauri.conf.json` (cor de fundo inicial da janela).
3. Scripts de validação:
   - `pnpm test:tokens`
   - `pnpm test:contracts`

### Regras invioláveis
- **Tokens:** reutilize exclusivamente as CSS variables de cor/superfície já existentes.
- **Zero `backdrop-filter` no splash ou nos elementos animados do mobile** (Android WebView 60fps).
- **Zero atraso artificial prolongado:** o splash só segura o tempo mínimo da assinatura visual (`~540ms`) ou até a API local ficar pronta — o que acontecer por último.
- **Desmontagem obrigatória:** ao terminar o handoff, `<AppEntranceSplash />` deve retornar `null` (removendo o overlay e `will-change` da memória GPU).

---

## 1. Zero Flash Branco (Native → WebView)

Para que não haja nenhuma piscada clara antes do React montar:
1. Em `apps/desktop/index.html`, aplique o fundo base escuro inline no `html, body` (usando a cor base escura do Udeck).
2. No Desktop (`tauri.conf.json`) e no Android (`styles.xml` / theme splash, se configurado), garanta que o fundo inicial da janela use a mesma cor escura base.
3. Monte o shell principal do app **por baixo do `<AppEntranceSplash />`** desde o início, para que os dados e o layout já estejam prontos no momento exato do handoff (sem "pulo" ao desmontar o splash).

---

## 2. Máquina de Estados de Entrada (`useAppEntrance`)

Crie um hook dedicado (ex.: `src/hooks/useAppEntrance.ts`):

```ts
export type EntrancePhase = "booting" | "waiting" | "handoff" | "done";
```

### Fluxo dos estados
1. **`booting` (`0 ms → 540 ms`):**
   - As **5 barras da U-Wave** sobem em sequência da esquerda para a direita (`stagger: 50ms`, duração `420ms`, easing spring suave `cubic-bezier(0.34, 1.4, 0.64, 1)`).
   - Aos `220 ms`, o wordmark **`Udeck`** entra deslizando da esquerda (`translate3d(-10px, 0, 0) → 0`, `360ms`) junto com o micro-status `mono` abaixo (`API local conectada` / `Inicializando biblioteca…`).
2. **`waiting` (apenas se `isAppReady === false` após `520 ms`):**
   - Se a biblioteca local/SQLite ou a API local ainda estiver carregando, as 5 barras da U-Wave entram em **pulso contínuo suave** (`scaleY(0.76 ↔ 1.08)`, `900ms`, stagger `120ms`) e o rótulo atualiza para o status real (ex.: `Sincronizando biblioteca local…`).
   - Assim que `isAppReady` virar `true`, sai imediatamente de `waiting` para `handoff`.
3. **`handoff` (`~360 ms`):**
   - O overlay faz fade + micro-expansão (`opacity: 1 → 0`, `scale(1 → 1.045)`, `pointer-events: none`).
   - Simultaneamente, a classe `.app-ready` é ativada no container raiz, disparando a **entrada direcional em stagger** dos blocos principais da tela (Desktop ou Mobile).
4. **`done` (após `380 ms` de `handoff`):**
   - `<AppEntranceSplash />` desmonta completamente (`return null`).
   - Classes temporárias de entrada (`will-change`) são limpas para zero custo em runtime.
- **Warm Start (opcional via `sessionStorage`):** se `sessionStorage.getItem("udeck:booted") === "1"` (ex.: reload de página), pular direto para `handoff` (sem tela de splash cheia), executando apenas o stagger leve + 1 pulso rápido na U-Wave do header/sidebar.

---

## 3. Coreografia do Handoff por Plataforma

Use uma classe utilitária `.enter-el` controlada por variáveis CSS (`--ex`, `--ey`, `--es`, `--ed`) para manter tudo declarativo e só em GPU (`transform` + `opacity`):

```css
:root {
  --ease-enter: cubic-bezier(0.22, 1, 0.36, 1);
  --ease-uwave: cubic-bezier(0.34, 1.4, 0.64, 1);
}

.enter-el {
  opacity: 0;
  transform: translate3d(var(--ex, 0px), var(--ey, 14px), 0) scale(var(--es, 1));
  transition:
    opacity 320ms var(--ease-enter) var(--ed, 0ms),
    transform 380ms var(--ease-enter) var(--ed, 0ms);
}

.app-ready .enter-el {
  opacity: 1;
  transform: translate3d(0, 0, 0) scale(1);
}
```

### 3.1 Desktop (`>= 768px`)
| Elemento | Origem (`--ex`, `--ey`, `--es`) | Delay (`--ed`) | Observação |
| :--- | :--- | :--- | :--- |
| **Sidebar** | `-16px, 0, 1` | `0 ms` | Entra pela esquerda |
| **Palco / Disco central** | `0, 14px, 0.95` | `50 ms` | Sobe com leve ganho de escala |
| **Discos laterais (±1..±3)** | `±24px, 0, 1` | `120 ms` | Convergem suavemente |
| **Vinil do disco central** | `-44px, 0, 1` | `150 ms` | Desliza para fora da capa + braço pousa se tocando |
| **Barra de Estúdio** | `0, 16px, 1` | `130 ms` | Sobe abaixo do palco |
| **Prateleira de Discos (Fila)** | `0, 18px, 1` | `190 ms` | Fecha a entrada na base |

### 3.2 Mobile (`< 768px` — Android WebView)
| Elemento | Origem (`--ex`, `--ey`, `--es`) | Delay (`--ed`) | Observação |
| :--- | :--- | :--- | :--- |
| **Header compacto** | `0, -10px, 1` | `0 ms` | Desce suavemente do topo |
| **Controles da Biblioteca** | `0, 10px, 1` | `45 ms` | Busca + chips + `Tocar todas` |
| **Primeiras 6 faixas visíveis** | `0, 12px, 1` | `90 + i * 35 ms` | **Somente índices `0..5`** (nunca aplicar nas 760 faixas!) |
| **Bottom Nav + Pod Bubble** | `0, 16px, 1` | `140 ms` | Sobem juntos da base |

---

## 4. Keyframes da Logo U-Wave no Splash

```css
@keyframes uwave-boot-rise {
  0%   { opacity: 0; transform: scaleY(0.15); }
  70%  { opacity: 1; transform: scaleY(1.09); }
  100% { opacity: 1; transform: scaleY(1); }
}

@keyframes uwave-boot-wait {
  0%   { transform: scaleY(0.76); }
  100% { transform: scaleY(1.08); }
}

.splash-uwave-bar {
  transform-box: fill-box;
  transform-origin: center bottom;
  opacity: 0;
  transform: scaleY(0.15);
  animation: uwave-boot-rise 420ms var(--ease-uwave) forwards;
}

.splash-uwave-bar:nth-of-type(1) { animation-delay: 0ms; }
.splash-uwave-bar:nth-of-type(2) { animation-delay: 50ms; }
.splash-uwave-bar:nth-of-type(3) { animation-delay: 100ms; }
.splash-uwave-bar:nth-of-type(4) { animation-delay: 150ms; }
.splash-uwave-bar:nth-of-type(5) { animation-delay: 200ms; }

.splash-waiting .splash-uwave-bar {
  opacity: 1;
  animation: uwave-boot-wait 900ms ease-in-out infinite alternate;
}
```

---

## 5. Acessibilidade (`prefers-reduced-motion`)

Quando `prefers-reduced-motion: reduce` estiver ativo no sistema operacional:
- Pular o elástico das barras e os deslocamentos `translate3d` (`--ex: 0px; --ey: 0px; --es: 1;`);
- Exibir o logo estático durante o boot real e fazer um crossfade simples de `opacity` (`140ms`) ao ficar pronto.

---

## 6. Checklist de Validação Final

- [ ] `pnpm test:tokens` passa sem erros.
- [ ] `pnpm test:contracts` passa sem erros.
- [ ] `pnpm --filter @udeck/desktop build` passa sem erros.
- [ ] **Sem flash branco** ao abrir o app no Desktop e no Android.
- [ ] **Boot rápido:** completa `U-Wave Pulse → Handoff` em `~900–950ms` sem sensação de lentidão.
- [ ] **Boot lento (simulado):** entra suavemente no pulso `waiting` exibindo o status real até a biblioteca/API ficar pronta, sem travar.
- [ ] **Limpeza de DOM:** confirmar no DevTools que `<AppEntranceSplash />` é completamente desmontado após `done` e não bloqueia nenhum clique.
- [ ] **Mobile (`360–412px`):** zero `backdrop-filter`, stagger aplicado apenas às primeiras 6 linhas visíveis da lista virtualizada.
- [ ] **Desktop (`>= 768px`):** sidebar, palco do carrossel 3D, barra de estúdio e prateleira de discos entram em cascata limpa.
- [ ] **`prefers-reduced-motion: reduce`:** funciona com crossfade mínimo sem movimentos bruscos.

# Udeck: guia de design
 
Guia derivado das telas validadas no canvas (desktop e Android). Tudo aqui vale para os dois clientes; as diferenças de plataforma estão na seção 8.
 
## 1. Princípios
 
1. **Chat primeiro.** A tela inicial é uma conversa. Buscar, baixar, consultar a biblioteca e limpar são pedidos no chat, com sugestões prontas.
2. **Código visível, mas recolhido.** Cada comando que o app roda aparece como uma linha recolhível. O usuário abre se quiser ver a saída.
3. **O usuário decide.** Toda ação que baixa ou mexe em arquivos aparece num Plan Card com Confirmar e Cancelar. Nada é apagado: vai para `.trash` por 30 dias, com Desfazer.
4. **Funciona sem o modelo.** Quando o Ask Mode está indisponível, a mesma interface continua em Quick Mode, só sem interpretação de linguagem natural.
5. **Silencioso e denso.** Fundo escuro, um único acento, poucas bordas, sem ornamento.
 
## 2. Cores
 
Tema escuro único na v1.
 
| Token | Valor | Uso |
| --- | --- | --- |
| `bg` | `#0F1214` | Fundo do app |
| `surface` | `#181C20` | Cards, campo de mensagem, blocos de terminal |
| `surface-raised` | `#262C32` | Item ativo na lateral, balão do usuário, miniaturas, trilho de progresso |
| `border` | `#262C32` | Divisores e bordas de card |
| `border-strong` | `#3A434B` | Campos, botões secundários, chips |
| `text` | `#E8ECEF` | Texto principal |
| `text-muted` | `#9AA4AD` | Metadados, legendas, rótulos |
| `accent` | `#3DD6B0` | Ação primária, marca, sucesso, plano de ação |
| `on-accent` | `#06231C` | Texto sobre o acento |
| `warning` | `#F5B94A` | Avisos, como "Parecido já na biblioteca" |
| `neutral-badge` | `#6B7680` | Cópia candidata à lixeira |
 
Regras:
- Texto secundário usa sempre `text-muted`; não use cinzas mais escuros que ele sobre `bg` ou `surface`.
- O acento nunca é o único sinal de estado: o texto também diz (por exemplo, "MANTER" e "CANDIDATA À LIXEIRA").
- Não use vermelho para limpeza. A lixeira é reversível, então o visual dela é neutro.
 
## 3. Tipografia
 
- Família: `Inter`, com fallback `system-ui, sans-serif`. Código e terminal: `ui-monospace, Menlo, monospace`.
- Escala:
 
| Papel | Tamanho | Peso |
| --- | --- | --- |
| Título da tela inicial (desktop) | 26 a 32 px | 600 |
| Título da tela inicial (Android) | 22 a 26 px | 600 |
| Título de seção | 20 a 24 px | 600 |
| Corpo e mensagens | 15 px | 400, entrelinha 1,6 |
| Título de card | 14 a 15 px | 600 |
| Metadados | 12 a 13 px | 400 |
| Terminal | 12 px | 400, entrelinha 1,7 |
| Marca "Udeck" | 20 px | 700, cor `accent` |
 
- Textos de interface em português do Brasil, em tom direto: verbos no imperativo nos botões ("Baixar", "Confirmar") e passado nos registros ("Baixou", "Moveu").
 
## 4. Espaçamento, forma e alvos de toque
 
- Base de 4 px. Intervalos comuns: 6, 8, 10, 12, 14, 16, 20, 24, 32, 40.
- Raios: botão e chip 8 a 12 px; card 12 px; campo de mensagem 16 px; botões redondos (enviar, "+") metade da altura.
- Alvo mínimo de toque e clique: **44 px** de altura em qualquer botão, checkbox ou linha clicável.
- Bordas de 1 px. Sombras não são usadas; a hierarquia vem de `surface` e `surface-raised`.
 
## 4b. Ícones
 
- Biblioteca: **Lucide** (`lucide-react` no desktop, `lucide-react-native` no Android). Traço de 2 px, pontas e junções arredondadas, grade de 24 px.
- Tamanhos: 14 a 16 px dentro de texto e botões, 18 px em navegação e chips, 20 a 22 px em cabeçalhos, 26 px no ícone da tela inicial.
- Cor: `currentColor`. Em `accent` só o item ativo, o ícone dos chips e o `✓` de sucesso; o resto herda `text` ou `text-muted`.
- Todo botão só com ícone tem `aria-label` e 44 px de alvo.
- Mapa de uso: `music` (marca e miniaturas), `message-square-plus` (nova conversa), `menu`, `plus` (anexar), `zap` (Quick Mode), `arrow-up` (enviar), `search`, `library`, `copy` (duplicados), `history`, `settings`, `terminal` e `chevron-right` (linhas de comando), `check` e `circle-check` (sucesso e manter), `download`, `trash-2`, `undo-2`, `rotate-ccw` (repetir), `tag`, `pencil`, `triangle-alert`.
 
## 5. Componentes
 
### Campo de mensagem
Bloco em `surface`, borda `border-strong`, raio 16, fixado no rodapé da coluna central (largura máxima de 720 px no desktop). Contém: campo de texto em cima (`draft` local independente do histórico); chips de modo (`Música`, `Álbum`, `Últimas`, mínimo 44 px) com botão de fixar opcional logo abaixo; linha de rodapé com indicação de modo ("Quick Mode" ou "Quick Mode + Modelo local"), gatilho compacto de Downloads com contagem e indicador ativo quando a viewport for menor que `1100 px`, e botão redondo de enviar em `accent` à direita.
- **Regras de envio:** ignora texto vazio ou só espaços, ignora `Enter` durante composição IME e bloqueia envio duplicado. Normaliza expressões de comando iniciais (`"quero baixar"`, `"baixe"`, `"download"`, `"i want to download"`) antes da busca; se nada restar, pergunta o que buscar.
- **Efeito ao enviar:** limpa o `draft` imediatamente mantendo o foco no campo, redefine o chip de modo para o padrão (a menos que esteja fixado), anexa o turno do usuário (snapshot de texto + selo do modo) e um turno pendente do app sem apagar o histórico. Editar o `draft` nunca altera mensagens anteriores nem reabre a tela inicial.
 
### Coluna e drawer de Downloads
- **Desktop (`>= 1100 px`):** coluna fixa à direita com largura de `380 px`, dividida por borda de `1 px` (`border`), com rolagem independente (`min-h-0`, `overflow-y: auto` e barra de rolagem discreta) para que a página inteira nunca role e nenhum card seja cortado ao meio. Cabeçalho fixo (`sticky`) com **"Downloads · N itens"** (contando itens de nível superior: downloads avulsos e lotes agrupados, nunca as faixas filhas de um lote) e **"Limpar"**. Quando não há downloads na sessão, a coluna direita é ocultada e o chat permanece centralizado em `720 px` sem estado vazio.
- **Viewports `< 1100 px`:** a coluna direita é substituída por um drawer recolhível aberto pelo botão ao lado do campo de mensagem ou pelo item **Downloads** na barra lateral (com badge numérico e indicador discreto de progresso enquanto houver tarefa ativa).
- **Card de lote de álbum:** cabeçalho fixo com progresso consolidado e contadores separados (`Concluídas`, `Em andamento`, `Falhas`, `Canceladas`), botões `44 px` (**Cancelar lote** abre Plan Card de confirmação; **Repetir falhas (N)** só aparece quando `Falhas > 0`), lista interna de faixas com rolagem própria ordenada por número de faixa (`1..N`).
- **Status de conexão e eventos ao vivo:** sem banner horizontal no topo da área principal; o status resumido fica no rodapé da barra lateral e os controles de **Demonstração / API local** e **Eventos ao vivo (SSE)** ficam em **Configurações**.
 
### Tela inicial (estado vazio), conversa rolável e reset
- **Tela inicial:** ícone de 48 px em `surface-raised`, título, uma linha de apoio em `text-muted` (máx. 360 px) e o campo de mensagem fixo no rodapé com até 4 sugestões em grade 2×2 no desktop (em coluna no Android). A tela inicial aparece **somente quando `messages.length === 0`**.
- **Lista rolável de mensagens:** container com `role="log"`, `aria-live="polite"`, barra de rolagem discreta e `overflow-anchor`. Rola automaticamente ao enviar e ao receber resposta apenas quando o usuário está próximo do fim (`<= 80 px`); se rolou para cima, preserva a posição e exibe o botão flutuante **"Ir para o fim"** (`44 px`, com ponto de não lido quando chega resposta nova).
- **Ciclo dos cards na conversa:** cada requisição usa `requestId` + `AbortController` e chave de cache `(modo, consulta normalizada, fonte)` para prender o resultado exclusivamente ao turno que o pediu. Ao enviar um novo pedido, resultados ou planos não confirmados de turnos anteriores são recolhidos no próprio histórico para uma linha resumida com ação **"Abrir de novo"**; após **Confirmar** ou **Cancelar**, apenas aquele plano é recolhido para seu resumo (`"Baixando BE NOT AFRAID · 12 faixas"` ou `"Plano cancelado"`) mantendo a conversa rolável e os downloads intactos na coluna direita. Turnos pendentes interrompidos entre sessões viram expirados com **"Buscar de novo"**.
- **Persistência e reinício:** a conversa ativa é persistida localmente em SQLite (e `localStorage` no modo demonstração) sem cargas pesadas de candidatos, limitada a **200 mensagens** e **30 dias**. **Nova conversa** na barra lateral arquiva a conversa atual em **Histórico** (somente leitura) e retorna o chat à tela inicial mantendo os downloads intactos; **Limpar conversa** em **Configurações** exige confirmação em Plan Card antes de apagar o fio ativo.
 
### Chips de sugestão e ações rápidas
Borda `border-strong`, fundo `surface`, raio 12, mínimo 44 px. Chips de resposta rápida dentro da conversa ("Nenhum destes", "Baixar o segundo") têm formato de pílula.
 
### Balão do usuário
Alinhado à direita, fundo `surface-raised`, raio 14, com o texto enviado em snapshot e um selo discreto do modo utilizado (`Música`, `Álbum`, `Últimas`). Se um modo selecionado não tiver fluxo disponível, a resposta do app exibe `"Modo X ainda não está disponível"` em vez de executar outro fluxo silenciosamente. As respostas do app não têm balão: ficam como texto corrido sobre `bg`.
 
### Linha de passo (comando em segundo plano)
Prefixo `>_` em monoespaçada, descrição em `text-muted` e seta `›` à direita. Fechada por padrão. Ao abrir, mostra o bloco de terminal.
 
### Bloco de terminal
Fundo `surface`, borda `border`, raio 12, padding 14 × 16, rolagem horizontal. A primeira linha é o comando em `text-muted`; as seguintes são resultados, cada um com `✓` em `accent`.
 
### Card de resultado de busca
Miniatura (48 a 72 px, `surface-raised`), título, canal e duração em `text-muted`, botão "Baixar" em `accent`. Se houver item parecido na biblioteca, uma linha em `warning`.
 
### Plan Card
Fundo `surface`, **borda de 1 px em `accent`**, rótulo do tipo de plano em `accent` e 12 px ("Plano · mover para .trash"), lista exata dos arquivos ou do item, e dois botões: Confirmar (`accent`) e Cancelar (contorno). É o único lugar onde a borda em `accent` aparece.
 
### Botões
- Primário: fundo `accent`, texto `on-accent`, peso 600.
- Secundário: transparente, borda `border-strong`, texto `text`.
- Redondo (enviar, "+"): 44 px.
- Todo ícone sem texto tem `aria-label`.
 
### Comparação de duplicados
Dois cards lado a lado. A cópia vencedora tem borda e rótulo em `accent`; a candidata à lixeira, em `neutral-badge`. Abaixo: veredito do modelo com a confiança, ações em checkboxes (desmarcadas se a confiança for menor que 0,6), botão "Aplicar N ações" e a nota "Nada é apagado".
 
### Histórico
Lista agrupada por dia, com filtros em pílula (Tudo, Downloads, Limpeza, Edições). Cada linha mostra a ação no passado, horário e detalhe; ações reversíveis têm "Desfazer". Registros na lixeira informam a expiração.

### Biblioteca (barra de filtros, chips e folha de filtros)
- **Barra compacta:** abaixo do cabeçalho (`Atualizar` de 44 px mantido no cabeçalho), reúne apenas 3 controles na mesma altura (`44 px`): campo de busca à esquerda (`q` com debounce de ~200 ms, sem acentos e sem distinguir maiúsculas), botão **"Filtros"** (`sliders-horizontal`, com contador `· N` quando há filtros ativos) e um seletor único de ordenação à direita com ícone interno (**Mais recentes**, **Mais antigas**, **Título (A-Z)**, **Título (Z-A)**, **Artista (A-Z)**, **Artista (Z-A)**, **Mais longas**, **Mais curtas**). Em telas estreitas, a busca ocupa a primeira linha inteira e os outros dois controles dividem a segunda linha.
- **Popover / folha de filtros:** no desktop (`>= 760 px`) abre como popover ancorado ao botão; no Android e em viewports estreitos abre como folha em tela cheia (`FlatList` paginada no Android, sem impressão digital de áudio). Traz busca interna para **Artista** e **Álbum** (multi-seleção com contagens facetadas), chips de **Formato** (`m4a`, `opus`, `mp3`), **Estado** (`Todas`, `Na biblioteca`, `Duplicadas`, `Arquivo não encontrado`, `Sem tags completas`), **Adicionadas** (`Qualquer data`, `Hoje`, `7 dias`, `30 dias`, `Este ano`, `Intervalo personalizado`) e **Duração** (mínimo/máximo). `Esc` fecha e devolve o foco ao botão **"Filtros"**.
- **Chips ativos e contador:** filtros ativos aparecem abaixo da barra como botões removíveis de 44 px (`x` com `aria-label="Remover filtro ..."`), acompanhados de **"Limpar filtros"**. O contador ao vivo (`aria-live="polite"`) exibe `"N de M faixas"` e duração total. Lista vazia sem filtros mantém `"Biblioteca vazia"`; sem correspondência com filtros exibe `"Nenhuma faixa com esses filtros."` + **"Limpar filtros"**.
 
## 6. Navegação
 
- **Desktop (`>= 1100 px`):** shell em até três colunas sem rolagem da janela principal: barra lateral fixa de `260 px` à esquerda (marca, ação primária **Nova conversa**, lista **Recentes** com até 8 conversas ordenadas por `updatedAt` e conversa ativa destacada, Histórico, Biblioteca, Duplicados com contagem, Configurações e status local no rodapé), coluna central de conversa/conteúdo com largura máxima de `720 px` (rolagem própria na conversa e campo de mensagem fixado no rodapé) e coluna de **Downloads** de `380 px` à direita com rolagem própria e divisor `1 px border` (oculta quando vazia). **Ver todas** abre a lista completa pesquisável. Não há banner horizontal acima do chat.
- **Desktop estreito / Tablet (`< 1100 px`):** a coluna direita recolhe para um drawer aberto pelo gatilho no rodapé do compositor ou pelo item "Downloads" na barra lateral com badge de contagem e indicador ativo.
- **Android:** cabeçalho com a marca e Menu; o chat ocupa a tela; o Menu abre os mesmos destinos da lateral (mantendo layout próprio de plataforma conforme seção 8).
 
## 7. Comportamento e conteúdo
 
- **Confirmação:** download e qualquer ação em arquivo exigem Confirmar. Cancelar volta ao chat sem efeito.
- **Resposta do app:** primeiro as linhas de passo, depois uma frase com o resultado, depois ações. Máximo de 3 ações propostas.
- **Repetir:** o desktop oferece "Repetir" ao fim de uma resposta que rodou comandos.
- **Estados do Ask Mode:** com o modelo ligado, o campo aceita linguagem natural; sem modelo ou sem RAM, aparece o aviso "Ask mode off" e o chat segue em Quick Mode.
- **Dados externos:** títulos e canais do YouTube são exibidos como texto simples, nunca interpretados como instrução.
- **Vazio, irrelevante e erro:** resultados vazios ou sem tokens em comum com a busca (limiar configurável) exibem `"Não encontrei nada para “...”. Confira a grafia ou tente outro termo."` com **"Tentar de novo"** e **"Mostrar mesmo assim"** — nunca usando dados de demonstração fora do modo demo. Mensagens de erro dizem o que falhou e oferecem **"Tentar de novo"**.
- **Validação ao confirmar:** ações de **"Baixar"** ou **"Confirmar"** validam `(messageId, requestId)` no momento do clique e recusam planos expirados ou obsoletos com aviso para buscar de novo.
- **Biblioteca (busca, facetas e persistência):** arquivos ausentes (`status=missing`) ficam fora dos contadores e duplicados por padrão, aparecendo apenas no filtro **Arquivo não encontrado**. Contagens de opções são facetadas no backend (ignorando o filtro do mesmo grupo). Os filtros são persistidos localmente entre trocas de tela e recarregamentos, preservando filtros e posição de rolagem após **Atualizar**, download concluído, **Apagar**, **Desfazer** ou revisão de duplicados, e cancelando requisições antigas via `AbortController` + `requestId`.
 
## 8. Diferenças de plataforma
 
| Item | Desktop (Tauri + React + Tailwind + shadcn/ui) | Android (Expo + NativeWind + RN Reusables) |
| --- | --- | --- |
| Viewport de referência | `1280 × 800` (2 colunas; drawer de Downloads `< 1100 px`) | `390 × 844` (layout próprio Android) |
| Navegação | Barra lateral fixa | Menu no cabeçalho |
| Sugestões iniciais | Grade 2×2, 4 itens | Coluna, 3 a 4 itens |
| Duplicados | Lista e comparação em duas colunas | Lista seguida de detalhe em tela cheia |
| Sinais de duplicado | Inclui impressão digital de áudio | Sem impressão digital; título e duração nunca geram confiança alta |
| Formato do download | m4a ou opus por padrão, MP3 opcional | m4a |
 
Os tokens da seção 2 a 4 ficam em `packages/tokens` e alimentam Tailwind e NativeWind. Antes de fixar a implementação, confirme a compatibilidade entre NativeWind e Tailwind v4 (ponto em aberto da v1.1).
 
## 9. Acessibilidade
 
- Contraste mínimo de 4,5:1 para texto. `text-muted` sobre `bg` e `surface` atende; não escureça.
- Use elementos nativos: `button`, `input` com rótulo, `checkbox`. Nada de `div` clicável.
- Estado nunca depende só de cor (ver seção 2).
- Linhas de passo recolhíveis precisam ser alcançáveis por teclado e anunciar se estão abertas.
- Respeite o tamanho de fonte do sistema no Android e o zoom do navegador no desktop.
 
## 10. Fora do escopo da v1
 
Tema claro, ilustrações, animações além de progresso e expansão, e a tela de Configurações com o download do modelo (Fluxo D) e o indicador de RAM ainda precisam ser desenhados.
 

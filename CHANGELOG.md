# Histórico de versões do Udeck

Todas as notas de versão do Udeck são mantidas neste arquivo em português.

## [4.11.0] - 2027-01-02

### Novidades
- Tela obrigatória **Escolha sua pasta de músicas** no primeiro uso: no desktop sugere a pasta padrão para confirmação e no Android solicita permissão SAF antes de liberar o app.
- Recuperação automática de permissão ou pasta ausente durante downloads (Chat, álbuns, novas tentativas e importação `.udeck`), retomando o pedido assim que uma pasta válida é escolhida.

### Melhorias
- Teste real de gravação e persistência de permissão antes de concluir a escolha ou troca da pasta de músicas, seguido de escaneamento imediato da biblioteca.
- Ao cancelar o seletor de pastas do sistema, o app permanece na tela de configuração inicial explicando por que a pasta é necessária.

### Correções
- Evita usar a pasta padrão sem permissão SAF como destino de gravação no Android e substitui erros brutos de permissão por fluxo guiado de reautorização.

## [4.10.0] - 2027-01-02

### Novidades
- Novo parser de títulos em Rust integrado ao núcleo (`udeck-core`) com comandos de prévia (`antes → depois`) para normalização segura antes de gravar qualquer faixa.

### Melhorias
- Regras mais precisas na identificação de versões musicais, separador `//` para artista/título, variação tolerante de artista (`Damerau-Levenshtein <= 1` a partir de 5 caracteres) e preservação de alfabetos não latinos e nomes com `/` ou `&` (como `AC/DC` e duplas).
- Sem artista conhecido, títulos no formato `A - B` passam a aparecer apenas como sugestão, sem alterar automaticamente o nome da faixa.

### Correções
- Hidratação da fila de downloads ao iniciar o app não injeta mais resultados antigos ou falhas passadas dentro do Chat.

## [4.9.0] - 2027-01-02

### Melhorias
- Carregamento de capas em miniatura (`thumb`) nos modos Grade e Álbuns (desktop e mobile) e na fila do player, reduzindo o uso de memória durante a rolagem.
- Lista de faixas no desktop passa a adiar o carregamento das capas durante rolagem rápida.
- Preservação de memoização na Biblioteca e isolamento das atualizações do relógio no Player para evitar redesenhos desnecessários durante downloads e reprodução.
- Substituição de desfoques pesados no player do desktop por gradientes suaves e virtualização automática da lista de faixas em álbuns expandidos com muitas músicas.

## [4.8.0] - 2027-01-02

### Novidades
- Persistência da fila e histórico de downloads ao reiniciar o app: itens em aberto voltam como **Interrompido** com botão **Retomar**.
- Botão **Tentar todas as falhas** para reenviar faixas com erro respeitando o limite de 3 downloads simultâneos.

### Melhorias
- Busca de álbum com até 3 faixas simultâneas, nova tentativa automática com espera crescente para erros de rede e busca alternativa pela versão Tema.
- Exibição real das falhas de rede/DNS e dos casos sem resultado, separando downloads em andamento dos itens **Na fila**.
- Estado vazio de filtro na biblioteca mobile agora mantém margens laterais, conteúdo centralizado e chips removíveis do filtro ativo.
- Transições suaves de entrada e saída nos drawers e troca animada de cores nos seletores de abas.

### Correções
- Limite global de 3 downloads simultâneos inclusive ao repetir lotes, evitando falhas de DNS e todos os itens presos em "Iniciando…".
- Correção no cartão "Baixar álbum" para listas longas (19+ faixas) com rolagem contida e posicionamento correto das caixas de seleção.
- Contenção do player mobile em tela cheia e da bolha flutuante para impedir arrasto lateral ou vazamento fora da tela em 360 px.
- A ação **Limpar** remove apenas o registro dos downloads, sem apagar arquivos de áudio do aparelho.

## [4.7.0] - 2027-01-02

### Novidades
- Seção **Atualizações** nas Configurações para verificar e instalar novas versões direto pelo app, no desktop e no Android.
- Opção **Receber versões de teste** para acompanhar versões preliminares (prereleases) antes do lançamento estável.
- Painel **Novidades** com as notas da versão instalada e das anteriores disponíveis mesmo sem conexão.

### Melhorias
- Verificação silenciosa de atualizações ao abrir o app (no máximo uma vez por dia) com selo discreto em Configurações.
- Canal de releases de teste com verificação de integridade SHA-256 no Android e artefatos assinados no desktop.

### Correções
- Falhas de rede ou limite da API do GitHub durante a verificação não travam o app nem impedem a leitura das notas em cache.

## [4.6.0] - 2026-12-31

### Novidades
- Carrossel 3D de discos e fila em caixa no player do desktop, além da abertura animada U-Wave.
- Opção "Gravar no arquivo" no editor de tags para atualizar metadados diretamente nas faixas.

### Melhorias
- Downloads de álbuns com até 3 faixas simultâneas e seleção nativa M4A mais rápida.
- Preservação da posição de rolagem ao salvar tags na biblioteca mobile.

### Correções
- Recorte circular ajustado para capas de disco no mobile e correção na extração de cookies do YouTube.

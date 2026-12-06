# Phase 0.5 Spike — MPD Playback Integration

Validação técnica da comunicação entre o backend Python (`core/python-api`) e um daemon **MPD** local via `asyncio` puro (sem novas dependências Python), cobrindo descoberta de endpoint, protocolo, mapeamento de caminho, atualização de banco e leitura de capa.

## Arquivos

- [`mpd_spike.py`](./mpd_spike.py): cliente assíncrono mínimo (`AsyncMpdClient`), mapeamento `libraryRelPath -> mpdUri` (`map_library_rel_to_mpd_uri`), descoberta de socket/loopback e executor da verificação de 5 pontos (inclusive modo `--temp-mpd` com `/usr/bin/mpd` real).
- [`test_mpd_spike.py`](./test_mpd_spike.py): testes unitários do mapeamento de caminhos, trava loopback-only e protocolo MPD (incluindo `readpicture` em múltiplos chunks e erro `ACK`) com servidor Unix socket em memória.

## Configuração mínima recomendada (`~/.config/mpd/mpd.conf`)

Para uso local seguro com o Udeck (sem expor o MPD fora de loopback e com `~/Music/Udeck` dentro de `music_directory`):

```ini
music_directory     "~/Music"
playlist_directory  "~/.local/share/mpd/playlists"
db_file             "~/.local/share/mpd/tag_cache"
state_file          "~/.local/share/mpd/state"

bind_to_address     "~/.config/mpd/socket"
bind_to_address     "127.0.0.1"
port                "6600"

# Opcional (recomendado quando TCP localhost:6600 estiver ativo):
# password          "troque-esta-senha@read,add,control,admin"

audio_output {
    type            "pipewire"
    name            "PipeWire"
}
```

Crie o diretório de estado antes de iniciar o serviço de usuário:

```bash
mkdir -p ~/.local/share/mpd/playlists ~/.config/mpd
```

> **Nota sobre `/etc/mpd.conf` do sistema:** se houver um daemon de sistema em `/etc/mpd.conf` sem `music_directory` apontando para um diretório pai de `~/Music/Udeck` (ex.: padrão `/var/lib/mpd/music`) ou escutando em `*:6600`, prefira desabilitar o serviço global ou configurar um daemon de usuário restrito a loopback + Unix socket.

## Como executar

Testes unitários:

```bash
core/python-api/.venv/bin/pytest spikes/mpd-playback/test_mpd_spike.py -v
```

Spike contra `/usr/bin/mpd` real em modo isolado temporário (não toca na biblioteca do usuário):

```bash
core/python-api/.venv/bin/python spikes/mpd-playback/mpd_spike.py --temp-mpd
```

Spike contra um daemon MPD já em execução:

```bash
core/python-api/.venv/bin/python spikes/mpd-playback/mpd_spike.py
```

## Resultados observados (2026-12-05)

### Ambiente real da máquina

- Binário presente: `/usr/bin/mpd` (`OK MPD 0.24.0`).
- Daemon em execução no host: `/usr/bin/mpd --systemd` usando `/etc/mpd.conf`, escutando em `*:6600`, sem Unix socket em `~/.config/mpd/socket`, `/run/mpd/socket` ou `$XDG_RUNTIME_DIR/mpd/socket`, e sem `music_directory` explícito (`/var/lib/mpd/music` inexistente).
- Biblioteca padrão do Udeck existente: `~/Music/Udeck`.

### Matriz das 5 verificações

| Verificação | Daemon real do usuário (`127.0.0.1:6600`) | Daemon real `/usr/bin/mpd` (`--temp-mpd`) | Testes unitários (`pytest`) |
| --- | --- | --- | --- |
| 1. Conexão + `status` | PASS (`OK MPD 0.24.0`, `state: stop`) | PASS (`unix:/tmp/.../mpd.socket`, `state: stop`) | PASS (16 testes) |
| 2. `idle` | Não alcançado após falha de mapeamento | PASS (`idle_changed: ['update']`) | PASS |
| 3. Mapeamento `libraryRelPath -> mpdUri` | FAIL esperado (`LibraryOutsideMpdError`: `"Biblioteca fora do music_directory do MPD"`) | PASS (`Udeck/udeck-mpd-spike-tmp.mp3`) | PASS |
| 4. `update <uri>` pós-download e pós-edição de tag | Não executado (fora de `music_directory`) | PASS (`Udeck Spike Before` -> `Udeck Spike After`) | PASS |
| 5. `readpicture` | Não executado (fora de `music_directory`) | PASS (`image/png`, `123` bytes) | PASS |

### Achados importantes para a Fase 1.3

1. **`config` via TCP vs. Unix socket:** o MPD real responde `ACK [4@0] {config} Command only permitted to local clients` em conexões TCP (`127.0.0.1:6600`). A autodeteção de `music_directory` via `config` funciona apenas no Unix socket; em TCP, é necessário ler `mpd.conf` ou receber configuração explícita do usuário.
2. **Arquivos ocultos (`.` prefix):** o MPD ignora arquivos iniciados com `.` durante `update <uri>`, retornando `ACK [50@0] {lsinfo} No such directory`. Arquivos temporários/visíveis ao MPD não devem começar com ponto.
3. **Granularidade de `mtime` em `update <uri>`:** o MPD verifica mudança de `mtime` (em segundos) para reindexar tags de um arquivo existente. Ao editar tags rapidamente em sequência (`edit_track_title`), foi necessário avançar o `mtime` em `+2s` (`os.utime`) quando necessário para garantir detecção imediata. Na Fase 1.3, edições via `mutagen` no mesmo segundo do arquivo anterior devem garantir atualização de `mtime` ou `rescan <uri>`.
4. **Loopback-only obrigatório:** `MpdEndpoint` e `AsyncMpdClient` rejeitam hosts fora de `127.0.0.1`, `localhost` e `::1` quando conectados por TCP.

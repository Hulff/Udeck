"""Unit tests for the MPD Phase 0.5 spike."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest

SPIKE_DIR = Path(__file__).resolve().parent
if str(SPIKE_DIR) not in sys.path:
    sys.path.insert(0, str(SPIKE_DIR))

from mpd_spike import (
    AsyncMpdClient,
    LibraryOutsideMpdError,
    MpdEndpoint,
    MpdProtocolError,
    NonLoopbackHostError,
    discover_endpoint,
    escape_mpd_arg,
    map_library_rel_to_mpd_uri,
    parse_mpd_conf_music_dir,
)


def test_map_library_rel_when_root_equals_mpd_music_dir(tmp_path: Path) -> None:
    music_dir = tmp_path / "Music"
    music_dir.mkdir()
    assert map_library_rel_to_mpd_uri(music_dir, music_dir, "Artist/Track.m4a") == (
        "Artist/Track.m4a"
    )


def test_map_library_rel_when_library_is_nested_subdir(tmp_path: Path) -> None:
    mpd_dir = tmp_path / "Music"
    lib_root = mpd_dir / "Udeck"
    lib_root.mkdir(parents=True)
    assert map_library_rel_to_mpd_uri(lib_root, mpd_dir, "Album/Faixa 01.mp3") == (
        "Udeck/Album/Faixa 01.mp3"
    )


def test_map_library_rel_handles_windows_slashes_accents_and_spaces(
    tmp_path: Path,
) -> None:
    mpd_dir = tmp_path / "Música"
    lib_root = mpd_dir / "Minha Biblioteca"
    lib_root.mkdir(parents=True)
    rel = r"João Gilberto\Chega de Saudade\01 - Chega de Saudade.m4a"
    assert map_library_rel_to_mpd_uri(lib_root, mpd_dir, rel) == (
        "Minha Biblioteca/João Gilberto/Chega de Saudade/01 - Chega de Saudade.m4a"
    )


def test_map_library_rel_rejects_library_outside_mpd_music_dir(
    tmp_path: Path,
) -> None:
    mpd_dir = tmp_path / "mpd-music"
    lib_root = tmp_path / "udeck-music"
    mpd_dir.mkdir()
    lib_root.mkdir()
    with pytest.raises(
        LibraryOutsideMpdError, match="Biblioteca fora do music_directory do MPD"
    ):
        map_library_rel_to_mpd_uri(lib_root, mpd_dir, "track.mp3")


@pytest.mark.parametrize(
    "bad_rel",
    [
        "",
        "   ",
        "/abs/path/track.mp3",
        "../outside.mp3",
        "sub/../../outside.mp3",
        r"sub\..\..\outside.mp3",
    ],
)
def test_map_library_rel_rejects_empty_absolute_and_traversal_paths(
    tmp_path: Path, bad_rel: str
) -> None:
    music_dir = tmp_path / "Music"
    music_dir.mkdir()
    with pytest.raises(ValueError):
        map_library_rel_to_mpd_uri(music_dir, music_dir, bad_rel)


def test_parse_mpd_conf_music_dir(tmp_path: Path) -> None:
    conf = tmp_path / "mpd.conf"
    conf.write_text(
        '# comment\nmusic_directory "~/Music"\nbind_to_address "127.0.0.1"\n',
        encoding="utf-8",
    )
    parsed = parse_mpd_conf_music_dir(conf)
    assert parsed == (Path.home() / "Music").resolve()


def test_escape_mpd_arg_quotes_spaces_and_backslashes() -> None:
    assert escape_mpd_arg('Album "Live"/01.mp3') == '"Album \\"Live\\"/01.mp3"'


def test_discover_endpoint_rejects_non_loopback_host() -> None:
    with pytest.raises(NonLoopbackHostError):
        discover_endpoint(host="192.168.1.10", port=6600)


def test_async_mpd_client_rejects_non_loopback_tcp_init() -> None:
    endpoint = MpdEndpoint(socket_path=None, host="0.0.0.0", port=6600)
    with pytest.raises(NonLoopbackHostError):
        AsyncMpdClient(endpoint, timeout=1.0)


def test_async_mpd_client_unix_socket_protocol_and_chunked_readpicture(
    tmp_path: Path,
) -> None:
    async def scenario() -> None:
        sock_path = tmp_path / "mpd.sock"
        full_image = b"\x89PNG\r\n\x1a\n" + (b"ABCD" * 30)
        split_at = len(full_image) // 2
        seen_commands: list[str] = []
        authed = False

        async def handle_client(
            reader: asyncio.StreamReader, writer: asyncio.StreamWriter
        ) -> None:
            nonlocal authed
            writer.write(b"OK MPD 0.23.0\n")
            await writer.drain()
            while True:
                raw = await reader.readline()
                if not raw:
                    break
                line = raw.decode("utf-8").rstrip("\r\n")
                seen_commands.append(line)
                if line.startswith("password "):
                    pwd = line.split(" ", 1)[1].strip('"')
                    if pwd == "secret":
                        authed = True
                        writer.write(b"OK\n")
                    else:
                        writer.write(b"ACK [3@0] {password} incorrect password\n")
                elif not authed:
                    writer.write(b"ACK [4@0] {cmd} you don't have permission\n")
                elif line == "status":
                    writer.write(b"state: stop\nvolume: 80\nOK\n")
                elif line.startswith("idle"):
                    writer.write(b"changed: database\nOK\n")
                elif line.startswith("update "):
                    writer.write(b"updating_db: 7\nOK\n")
                elif line.startswith("lsinfo "):
                    writer.write(
                        b"file: Udeck/Test.mp3\nTitle: Spike Title\nTime: 2\nOK\n"
                    )
                elif line.startswith("readpicture "):
                    parts = line.rsplit(" ", 1)
                    offset = int(parts[1].strip('"'))
                    chunk = (
                        full_image[:split_at]
                        if offset == 0
                        else full_image[offset:]
                    )
                    header = (
                        f"size: {len(full_image)}\n"
                        f"type: image/png\n"
                        f"binary: {len(chunk)}\n"
                    ).encode()
                    writer.write(header + chunk + b"\nOK\n")
                elif line == "close":
                    break
                else:
                    writer.write(b"ACK [5@0] {} unknown command\n")
                await writer.drain()
            writer.close()
            await writer.wait_closed()

        server = await asyncio.start_unix_server(handle_client, path=str(sock_path))
        async with server:
            endpoint = MpdEndpoint(socket_path=sock_path, password="secret")
            async with AsyncMpdClient(endpoint, timeout=2.0) as client:
                st = await client.status()
                assert st["state"] == "stop"
                assert st["volume"] == "80"

                subsystems = await client.idle("database")
                assert subsystems == ["database"]

                job_id = await client.update("Udeck/Test.mp3")
                assert job_id == "7"

                entries = await client.lsinfo("Udeck/Test.mp3")
                assert len(entries) == 1
                assert entries[0]["Title"] == "Spike Title"

                mime_type, image_bytes = await client.readpicture("Udeck/Test.mp3")
                assert mime_type == "image/png"
                assert image_bytes == full_image

        assert seen_commands[0] == 'password "secret"'
        assert any(cmd == 'readpicture "Udeck/Test.mp3" "0"' for cmd in seen_commands)
        assert any(
            cmd == f'readpicture "Udeck/Test.mp3" "{split_at}"'
            for cmd in seen_commands
        )

    asyncio.run(scenario())


def test_async_mpd_client_raises_on_ack_error(tmp_path: Path) -> None:
    async def scenario() -> None:
        sock_path = tmp_path / "mpd-err.sock"

        async def handle_client(
            reader: asyncio.StreamReader, writer: asyncio.StreamWriter
        ) -> None:
            writer.write(b"OK MPD 0.23.0\n")
            await writer.drain()
            raw = await reader.readline()
            if raw:
                writer.write(b"ACK [50@0] {lsinfo} No such directory\n")
                await writer.drain()
            writer.close()
            await writer.wait_closed()

        server = await asyncio.start_unix_server(handle_client, path=str(sock_path))
        async with server:
            endpoint = MpdEndpoint(socket_path=sock_path)
            async with AsyncMpdClient(endpoint, timeout=2.0) as client:
                with pytest.raises(MpdProtocolError, match="No such directory"):
                    await client.lsinfo("missing/path")

    asyncio.run(scenario())

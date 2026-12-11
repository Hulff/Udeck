from __future__ import annotations

import httpx

from udeck_api import covers
from udeck_api.musicbrainz_metadata import find_existing_track_match, is_clear_download_match


class FakeAlbums:
    def __init__(self, candidates, release):
        self.candidates = candidates
        self.release = release

    def search_albums(self, album, *, artist, limit):
        assert (album, artist, limit) == ("Álbum", "Artista", 5)
        return {"candidates": self.candidates}

    def get_album_tracks(self, release_group_id):
        assert release_group_id == "rg-1"
        return self.release


def test_clear_download_match_requires_ids_and_verified_duration():
    job = {
        "musicbrainz_release_group_id": "rg",
        "musicbrainz_release_id": "release",
        "musicbrainz_recording_id": "recording",
        "musicbrainz_duration_match": True,
    }
    assert is_clear_download_match(job)
    assert not is_clear_download_match({**job, "musicbrainz_duration_match": False})
    assert not is_clear_download_match({**job, "musicbrainz_recording_id": None})


def test_existing_track_match_returns_metadata_only_for_unique_exact_duration_match():
    track = {"title": "Faixa", "artist": "Artista", "album": "Álbum", "duration_sec": 180}
    albums = FakeAlbums(
        [{"id": "rg-1", "title": "Álbum", "artist": "Artista", "title_similarity": 100}],
        {
            "release_group_id": "rg-1", "release_id": "rel-1", "title": "Álbum",
            "artist": "Artista", "year": 2020,
            "tracks": [{"title": "Faixa", "artist": "Artista", "recording_id": "rec-1", "duration_ms": 195_000, "track_number": 2, "disc": 1}],
        },
    )
    assert find_existing_track_match(track, albums) == {
        "release_group_id": "rg-1", "release_id": "rel-1", "recording_id": "rec-1",
        "title": "Faixa", "artist": "Artista", "album": "Álbum", "album_artist": "Artista",
        "year": 2020, "track_number": 2, "disc_number": 1, "duration_ms": 195_000,
    }


def test_existing_track_match_refuses_ambiguous_release_or_duration_mismatch():
    track = {"title": "Faixa", "artist": "Artista", "album": "Álbum", "duration_sec": 180}
    candidate = {"id": "rg-1", "title": "Álbum", "artist": "Artista", "title_similarity": 100}
    release = {"release_group_id": "rg-1", "release_id": "rel-1", "artist": "Artista", "tracks": [{"title": "Faixa", "artist": "Artista", "duration_ms": 240_000}]}
    assert find_existing_track_match(track, FakeAlbums([candidate, candidate], release)) is None
    assert find_existing_track_match(track, FakeAlbums([candidate], release)) is None


def test_musicbrainz_cover_uses_user_agent_and_only_allowlisted_redirects():
    release_id = "12345678-1234-4234-8234-123456789abc"
    requests = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.host == "coverartarchive.org":
            return httpx.Response(302, headers={"Location": "https://archive.org/cover.jpg"})
        return httpx.Response(200, headers={"Content-Type": "image/jpeg"}, content=b"\xff\xd8\xffvalid-test-image")

    client = httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=False)
    assert covers.fetch_musicbrainz_cover(release_id, user_agent="Udeck tests/1.0", client=client) == b"\xff\xd8\xffvalid-test-image"
    assert [r.url.host for r in requests] == ["coverartarchive.org", "archive.org"]
    assert all(r.headers["User-Agent"] == "Udeck tests/1.0" for r in requests)


def test_musicbrainz_cover_rejects_untrusted_redirect_and_invalid_release_id():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"Location": "https://evil.example/cover.jpg"})

    client = httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=False)
    assert covers.fetch_musicbrainz_cover(
        "12345678-1234-4234-8234-123456789abc", user_agent="Udeck tests/1.0", client=client
    ) is None
    assert covers.fetch_musicbrainz_cover("invalid", user_agent="Udeck tests/1.0", client=client) is None

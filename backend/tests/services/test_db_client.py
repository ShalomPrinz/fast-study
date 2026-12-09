"""The one hop that loses the HTTP status: a database refusal becomes a pipeline step's
`message`, so the peer's own code is all that survives it — `file_locked` above all."""

from unittest.mock import patch

import pytest
import requests
from services import db_client
from services.db_client import DbClientError


class FakeResponse:
    def __init__(self, status_code, payload=None, text=""):
        self.status_code = status_code
        self.ok = 200 <= status_code < 300
        self._payload = payload
        self.text = text
        self.content = b"payload"

    def json(self):
        if self._payload is None:
            raise ValueError("not json")
        return self._payload


def _answering(response):
    return patch.object(db_client._session, "request", return_value=response)


class TestForwardedCodes:
    def test_the_peers_code_and_params_ride_through(self):
        with _answering(
            FakeResponse(
                423,
                {
                    "error": "file is open in another program",
                    "code": "file_locked",
                    "params": {"file": "summary.md"},
                },
            )
        ):
            with pytest.raises(DbClientError) as e:
                db_client.put_file_bytes("C", "L", "lecture", "summary.md", b"x")
        assert str(e.value) == "file is open in another program"
        assert (e.value.code, e.value.params) == ("file_locked", {"file": "summary.md"})

    def test_a_codeless_refusal_falls_back_to_storage_error(self):
        with _answering(FakeResponse(500, {"error": "disk on fire"})):
            with pytest.raises(DbClientError) as e:
                db_client.get_tree()
        assert (e.value.code, e.value.params) == (
            "storage_error",
            {"detail": "disk on fire"},
        )

    def test_a_non_json_refusal_still_names_itself(self):
        with _answering(FakeResponse(502, text="<html>bad gateway</html>")):
            with pytest.raises(DbClientError) as e:
                db_client.get_tree()
        assert e.value.code == "storage_error"
        assert "502" in e.value.params["detail"]

    def test_an_unreachable_peer_is_a_storage_error_not_a_transport_exception(self):
        """With database/ down every caller must still see one exception type — it is what
        the route-level backstop turns into a body the frontend can parse."""

        with patch.object(
            db_client._session,
            "request",
            side_effect=requests.ConnectionError("connection refused"),
        ):
            with pytest.raises(DbClientError) as e:
                db_client.file_exists("C", "L", "lecture", "video.mp4")
        assert (e.value.code, e.value.params) == (
            "storage_error",
            {"detail": "connection refused"},
        )


class TestNotFound:
    def test_a_missing_lecture_file_names_the_lecture(self):
        with _answering(FakeResponse(404)):
            with pytest.raises(DbClientError) as e:
                db_client.get_file_bytes("C", "L", "lecture", "audio.mp3")
        assert e.value.code == "file_not_found"
        assert e.value.params == {"file": "audio.mp3", "course": "C", "lecture": "L"}

    def test_a_missing_overview_file_names_the_course(self):
        with _answering(FakeResponse(404)):
            with pytest.raises(DbClientError) as e:
                db_client.get_overview_file("C", "exam-hints.md")
        assert e.value.code == "overview_file_not_found"
        assert e.value.params == {"file": "exam-hints.md", "course": "C"}

    def test_a_vanished_lecture_is_forwarded_not_recoded_as_a_missing_file(self):
        with _answering(
            FakeResponse(
                404,
                {
                    "error": "lecture not found",
                    "code": "lecture_not_found",
                    "params": {"course": "C", "lecture": "L"},
                },
            )
        ):
            with pytest.raises(DbClientError) as e:
                db_client.get_file_bytes("C", "L", "lecture", "audio.mp3")
        assert (e.value.code, e.value.params) == (
            "lecture_not_found",
            {"course": "C", "lecture": "L"},
        )

    def test_the_peers_file_not_found_still_gains_the_lecture(self):
        with _answering(
            FakeResponse(
                404,
                {
                    "error": "Not found",
                    "code": "file_not_found",
                    "params": {"file": "a"},
                },
            )
        ):
            with pytest.raises(DbClientError) as e:
                db_client.get_file_bytes("C", "L", "lecture", "audio.mp3")
        assert e.value.params == {"file": "audio.mp3", "course": "C", "lecture": "L"}


class TestVideoPath:
    def test_returns_the_path_the_database_computed(self):
        with _answering(FakeResponse(200, {"path": "/data/C/L/video.mp4"})) as req:
            path = db_client.get_video_path("C", "L", "recitation")
        assert str(path) == "/data/C/L/video.mp4"
        assert req.call_args.kwargs["params"] == {"kind": "recitation"}

    def test_a_missing_video_is_coded_like_a_missing_file(self):
        body = {"error": "x", "code": "file_not_found", "params": {"file": "video.mp4"}}
        with _answering(FakeResponse(404, body)):
            with pytest.raises(DbClientError) as e:
                db_client.get_video_path("C", "L", "lecture")
        assert e.value.code == "file_not_found"
        assert e.value.params == {"file": "video.mp4", "course": "C", "lecture": "L"}


class TestPutSummary:
    def _sent_params(self, **kwargs) -> dict:
        with _answering(FakeResponse(204)) as request:
            db_client.put_summary("C", "L", "lecture", "# s", **kwargs)
        return request.call_args.kwargs["params"]

    def test_new_ai_output_asks_for_a_fresh_summary(self):
        assert self._sent_params(fresh=True) == {"kind": "lecture", "fresh": "true"}

    def test_a_plain_write_omits_the_flag(self):
        assert self._sent_params() == {"kind": "lecture"}


class TestRemoveFiles:
    def test_posts_the_names_to_the_removed_route(self):
        with _answering(FakeResponse(204)) as request:
            db_client.remove_files("C 1", "L/1", "recitation", ["video.mp4"])
        method, url = request.call_args.args
        assert method == "POST"
        assert url.endswith("/courses/C%201/lectures/L%2F1/removed")
        assert request.call_args.kwargs["params"] == {"kind": "recitation"}
        assert request.call_args.kwargs["json"] == {"files": ["video.mp4"]}

    def test_a_locked_file_rides_through_as_its_code(self):
        body = {"error": "open", "code": "file_locked", "params": {"file": "audio.mp3"}}
        with _answering(FakeResponse(423, body)), pytest.raises(DbClientError) as e:
            db_client.remove_files("C", "L", "lecture", ["audio.mp3"])
        assert e.value.code == "file_locked"


# The conftest fixture replaces db_client.list_figures for every test, so the real one is kept here.
_REAL_LIST_FIGURES = db_client.list_figures


class TestFigures:
    def test_routes_and_kind(self):
        with _answering(FakeResponse(204)) as req:
            db_client.put_figure("C 1", "L", "recitation", "fig1.pdf", b"x")
            db_client.delete_figures("C 1", "L", "recitation")
        put, delete = (c.args + (c.kwargs,) for c in req.call_args_list)
        assert put[0] == "PUT" and put[1].endswith(
            "/courses/C%201/lectures/L/figures/fig1.pdf"
        )
        assert put[2]["params"] == {"kind": "recitation"} and put[2]["data"] == b"x"
        assert delete[0] == "DELETE" and delete[1].endswith("/lectures/L/figures")

    def test_list_and_get(self):
        with _answering(FakeResponse(200, {"figures": ["fig1.pdf", "fig2.png"]})):
            assert _REAL_LIST_FIGURES("C", "L", "lecture") == ["fig1.pdf", "fig2.png"]
        with _answering(FakeResponse(200, {})):
            assert _REAL_LIST_FIGURES("C", "L", "lecture") == []
        with _answering(FakeResponse(200)):
            assert db_client.get_figure("C", "L", "lecture", "fig1.pdf") == b"payload"

    def test_a_locked_clear_keeps_its_code(self):
        locked = FakeResponse(
            423, {"error": "locked", "code": "file_locked", "params": {}}
        )
        with _answering(locked), pytest.raises(DbClientError) as e:
            db_client.delete_figures("C", "L", "lecture")
        assert e.value.code == "file_locked"


class TestMergedCalls:
    def test_get_merged_encodes_the_title_and_returns_the_body(self):
        body = {"name": "a b", "entry": None}
        with _answering(FakeResponse(200, body)) as req:
            assert db_client.get_merged("C 1", "a b") == body
        assert req.call_args.args[0] == "GET"
        assert req.call_args.args[1].endswith("/courses/C%201/merged/a%20b")

    def test_put_merged_pdf_sends_the_bytes(self):
        with _answering(FakeResponse(204)) as req:
            db_client.put_merged_pdf("C", "T", b"%PDF")
        assert req.call_args.args[:1] == ("PUT",)
        assert req.call_args.args[1].endswith("/courses/C/merged/T/pdf")
        assert req.call_args.kwargs["data"] == b"%PDF"

    def test_patch_merged_meta_sends_title_and_entry(self):
        with _answering(FakeResponse(204)) as req:
            db_client.patch_merged_meta("C", "T", {"title": "T"})
        assert req.call_args.args[:1] == ("PATCH",)
        assert req.call_args.args[1].endswith("/courses/C/merged/meta")
        assert req.call_args.kwargs["json"] == {"title": "T", "entry": {"title": "T"}}

    def test_a_locked_pdf_raises_file_locked(self):
        resp = FakeResponse(
            423, {"error": "l", "code": "file_locked", "params": {"file": "T.pdf"}}
        )
        with _answering(resp):
            with pytest.raises(DbClientError) as e:
                db_client.put_merged_pdf("C", "T", b"x")
        assert (e.value.code, e.value.params) == ("file_locked", {"file": "T.pdf"})


class TestUnpatchedGuard:
    def test_an_unpatched_call_raises_at_once(self):
        with pytest.raises(DbClientError, match="left a db_client call unpatched"):
            db_client.list_materials("C", "L", "lecture")


class StreamResponse(FakeResponse):
    def __init__(self, status_code, chunks=(), **kw):
        super().__init__(status_code, **kw)
        self._chunks = chunks
        self.closed = False

    def iter_content(self, size):
        yield from self._chunks

    def close(self):
        self.closed = True


class TestStreaming:
    def test_download_writes_chunks_and_returns_size(self, tmp_path):
        r = StreamResponse(200, [b"ab", b"cde"])
        with _answering(r) as req:
            n = db_client.download_file(
                "C", "L", "lecture", "audio.mp3", tmp_path / "a"
            )
        assert n == 5 and (tmp_path / "a").read_bytes() == b"abcde"
        assert req.call_args.kwargs["stream"] is True and r.closed

    def test_download_of_an_empty_file_reports_zero(self, tmp_path):
        with _answering(StreamResponse(200, [])):
            assert (
                db_client.download_file("C", "L", "lecture", "a", tmp_path / "a") == 0
            )

    def test_download_404_is_coded_and_leaves_no_file(self, tmp_path):
        r = StreamResponse(404)
        with _answering(r):
            with pytest.raises(DbClientError) as e:
                db_client.download_file(
                    "C", "L", "lecture", "audio.mp3", tmp_path / "a"
                )
        assert e.value.code == "file_not_found"
        assert e.value.params == {"file": "audio.mp3", "course": "C", "lecture": "L"}
        assert not (tmp_path / "a").exists() and r.closed

    def test_a_dropped_download_leaves_no_partial(self, tmp_path):
        def chunks():
            yield b"ab"
            raise requests.ConnectionError("reset")

        with _answering(StreamResponse(200, chunks())):
            with pytest.raises(DbClientError) as e:
                db_client.download_file("C", "L", "lecture", "a", tmp_path / "a")
        assert e.value.code == "storage_error" and not (tmp_path / "a").exists()

    def test_upload_sends_a_file_object_not_bytes(self, tmp_path):
        src = tmp_path / "a.mp3"
        src.write_bytes(b"audio")
        seen = {}

        def request(method, url, **kw):
            seen["data"] = kw["data"]
            seen["body"] = kw["data"].read()
            return FakeResponse(200)

        with patch.object(db_client._session, "request", side_effect=request):
            db_client.upload_file("C", "L", "lecture", "audio.mp3", src)
        assert hasattr(seen["data"], "read") and seen["body"] == b"audio"

    def test_upload_refusal_is_forwarded(self, tmp_path):
        src = tmp_path / "a"
        src.write_bytes(b"x")
        with _answering(FakeResponse(423, {"error": "open", "code": "file_locked"})):
            with pytest.raises(DbClientError) as e:
                db_client.upload_file("C", "L", "lecture", "a", src)
        assert e.value.code == "file_locked"

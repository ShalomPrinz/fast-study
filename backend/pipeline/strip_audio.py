import logging

from services.errors import CodedError
from services.ffmpeg import run_ffmpeg
from timing import timed_pipeline

log = logging.getLogger("audio")

# ffmpeg's wording when `-vn` leaves nothing to write: the input has no audio stream.
_NO_AUDIO_MARKERS = ("does not contain any stream", "matches no streams")


def _encode_for_asr(source_path: str, audio_path: str):
    """Mono 16 kHz 32 kbps mp3 — minimal size, enough for ASR; always re-encoded, so the
    frame-copy chunks transcribe cuts stay under Groq's 25 MB cap."""

    run_ffmpeg(
        [
            "-y",
            "-i",
            source_path,
            "-vn",
            "-ar",
            "16000",
            "-ac",
            "1",
            "-b:a",
            "32k",
            audio_path,
        ]
    )


@timed_pipeline("audio")
def strip_audio(video_path: str, audio_path: str):
    """Extract mono 16 kHz 32 kbps audio from a video — minimal size, enough for ASR."""

    log.info(f"Extracting audio from {video_path}...")
    try:
        _encode_for_asr(video_path, audio_path)
    except Exception as e:
        raise CodedError(str(e), "audio_extraction_failed", detail=str(e)) from e
    log.info(f"Audio saved to: {audio_path}")


@timed_pipeline("prepare")
def prepare_audio(source_path: str, audio_path: str):
    """Re-encode an uploaded original audio (any format) into the pipeline's audio.mp3."""

    log.info(f"Preparing audio from {source_path}...")
    try:
        _encode_for_asr(source_path, audio_path)
    except Exception as e:
        code = (
            "source_has_no_audio"
            if any(m in str(e) for m in _NO_AUDIO_MARKERS)
            else "prepare_audio_failed"
        )
        raise CodedError(str(e), code, detail=str(e)) from e
    log.info(f"Audio saved to: {audio_path}")

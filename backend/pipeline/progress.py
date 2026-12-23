"""What a lecture's page shows of its pipeline, worked out by the rules a run follows: its stages, whether it
is complete, and the step a run would start with. Served on every lecture of GET /tree."""

from typing import Optional

from pipeline import step_rules
from pipeline.material_types import attached_materials
from pipeline.step_rules import SOURCE_AUDIO, STEP_INPUT, STEP_OUTPUT, has, present


def _stage_steps(files: dict) -> list[Optional[str]]:
    """The stages shown, by step, None being the video. An original audio's `prepare` replaces the video
    and its step; Drive goes while off, unless the lecture was already uploaded."""

    steps: list[Optional[str]] = [None, *step_rules.enabled_steps()]
    if not has(files, "video.mp4") and present(files, SOURCE_AUDIO):
        steps = ["prepare" if step == "audio" else step for step in steps[1:]]
    if "drive" not in steps and has(files, STEP_OUTPUT["drive"]):
        steps.append("drive")
    return steps


def _timing(step: str, files: dict, node: dict, materials_only: bool) -> dict:
    """The timing.db operation and input size a run of the step is recorded under."""

    if step == "summarize" and materials_only:
        sent = attached_materials(node["materials"])
        return {
            "operation": "summarize_materials",
            "bytes": sum(m["size"] for m in sent),
        }
    source = node.get("sourceAudio") if step == "prepare" else files[STEP_INPUT[step]]
    return {"operation": step, "bytes": (source or {}).get("size") or 0}


def _stage(step: Optional[str], files: dict, node: dict, materials_only: bool) -> dict:
    """One row of the pipeline; `ready` says its input is on disk, so a removed one is not ready."""

    file = STEP_OUTPUT[step] if step else "video.mp4"
    done = present(files, file)
    skippable = step is None or step in step_rules.MATERIALS_ONLY_SKIPS
    return {
        "file": file,
        "step": step,
        "input": STEP_INPUT[step] if step else None,
        "done": done,
        "skipped": materials_only and skippable and not done,
        "ready": step is None
        or has(files, STEP_INPUT[step])
        or (step == "summarize" and materials_only),
        "timing": _timing(step, files, node, materials_only) if step else None,
    }


def lecture_progress(node: dict) -> dict:
    """The `progress` of one lecture's tree node; its fields are in docs/API.md."""

    files = step_rules.tree_files(node)
    materials_only = step_rules.is_materials_only(files, node["materials"])
    stages = [_stage(step, files, node, materials_only) for step in _stage_steps(files)]
    step = step_rules.next_step(files, materials_only)
    runnable = any(s["step"] == step and s["ready"] for s in stages if s["step"])
    return {
        "hasSource": step_rules.has_source(files),
        "complete": has(files, step_rules.final_output()),
        "pending": step_rules.lecture_pending(files),
        "nextStep": step if runnable else None,
        # A transcript always reads as a removed audio.mp3, so a materials-only lecture never has one.
        "summaryFromMaterials": materials_only and has(files, "summary.md"),
        "stages": stages,
    }


def with_progress(tree: list[dict]) -> list[dict]:
    """The tree with `progress` set on every lecture and recitation."""

    for course in tree:
        for lecture in [*course["lectures"], *course["recitations"]]:
            lecture["progress"] = lecture_progress(lecture)
    return tree

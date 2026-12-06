import { BACKEND_URL } from '../config.js';
import { peerHeaders } from '@faststudy/runtime';

// Announce a stored video so the backend can apply its auto-run policy. Silent on failure: a dead
// backend must never fail a completed download (docs/DATABASE.md).
export function reportVideoArrived(course, lecture, kind) {
  const url = `${BACKEND_URL}/courses/${encodeURIComponent(course)}/lectures/${encodeURIComponent(lecture)}/video-arrived?kind=${encodeURIComponent(kind)}`;
  fetch(url, { method: 'POST', headers: peerHeaders() }).catch(() => {});
}

// Ask the backend to transcribe a stored assignment file. Fire-and-forget: a failure is logged, never fails the job.
export function requestAssignmentTranscription(course, assignment, name) {
  if (!name) return;
  const seg = [course, assignment, name].map(encodeURIComponent);
  const url = `${BACKEND_URL}/courses/${seg[0]}/assignments/${seg[1]}/files/${seg[2]}/transcribe`;
  fetch(url, { method: 'POST', headers: peerHeaders() })
    .then((res) => {
      if (!res.ok)
        console.warn(
          `Transcribe request for ${course}/${assignment}/${name} answered ${res.status}`,
        );
    })
    .catch((err) =>
      console.warn(`Transcribe request failed: ${err.cause?.message ?? err.message}`),
    );
}

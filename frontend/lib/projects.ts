import { postFormWithProgress, type TransferProgress } from './uploadRequest';

export type ProjectRecord = {
  id: string;
  title: string;
  file_name: string;
  size: number;
  duration: number;
  language: string;
  style: string;
  settings_json: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  media_available: boolean;
  audio_available?: boolean;
};

export type ApiCue = { idx?: number; start: number; end: number; text: string; linked?: boolean; timing_quality?: "aligned" | "estimated"; words?: { text: string; start: number; end: number }[]; words_json?: { text: string; start: number; end: number }[] };
export type ExportJob = { job_id: string; id?: string; status: 'queued' | 'running' | 'done' | 'error'; step: string; percent: number | null; indeterminate?: boolean; remaining_seconds?: number | null; error?: string | null; timings?: Record<string, number> };

const configuredBackendUrl = process.env.NEXT_PUBLIC_API_URL?.trim();
if (!configuredBackendUrl && process.env.NODE_ENV === 'production') {
  console.error('NEXT_PUBLIC_API_URL is missing. Set it to the public backend URL in the production environment.');
}

export const backendUrl = (configuredBackendUrl || (process.env.NODE_ENV !== 'production' ? 'http://localhost:8000' : '')).replace(/\/$/, '');

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${backendUrl}${path}`, { ...init, credentials: 'include' });
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try { const payload = await response.json(); message = payload.detail || message; } catch { /* use status text */ }
    throw new Error(message);
  }
  return response.json() as Promise<T>;
}

export function uploadProject(file: File, language: string, style: string, onProgress?: (progress: TransferProgress) => void) {
  const body = new FormData();
  body.append('file', file, file.name);
  body.append('language', language);
  body.append('style', style);
  return onProgress
    ? postFormWithProgress<ProjectRecord>(`${backendUrl}/projects`, body, onProgress)
    : apiRequest<ProjectRecord>('/projects', { method: 'POST', body });
}

export function createAudioProject(video: File, audio: File, language: string, style: string, onProgress: (progress: TransferProgress) => void) {
  const body = new FormData();
  body.append('audio', audio, audio.name);
  body.append('title', video.name.replace(/\.[^.]+$/, ''));
  body.append('file_name', video.name);
  body.append('original_size', String(video.size));
  body.append('language', language);
  body.append('style', style);
  return postFormWithProgress<ProjectRecord>(`${backendUrl}/projects/audio-first`, body, onProgress);
}

export function startProjectExportWithVideo(id: string, kind: 'video' | 'greenscreen', style: unknown, timingOffset: number, video: File, onProgress: (progress: TransferProgress) => void, signal?: AbortSignal) {
  const body = new FormData();
  body.append('file', video, video.name);
  body.append('style_json', JSON.stringify(style));
  body.append('timing_offset', String(timingOffset));
  return postFormWithProgress<ExportJob>(`${backendUrl}/projects/${encodeURIComponent(id)}/export/${kind}/upload`, body, onProgress, signal);
}

export function fetchProject(id: string) { return apiRequest<ProjectRecord>(`/projects/${encodeURIComponent(id)}`); }
export function fetchProjects() { return apiRequest<ProjectRecord[]>('/projects'); }
export function deleteProject(id: string) { return apiRequest<{ deleted: boolean }>(`/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
export function patchProject(id: string, patch: Partial<Pick<ProjectRecord, 'language' | 'style' | 'title' | 'duration' | 'settings_json'>>) {
  return apiRequest<ProjectRecord>(`/projects/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
}
export function fetchProjectCues(id: string) { return apiRequest<ApiCue[]>(`/projects/${encodeURIComponent(id)}/cues`); }
export function saveProjectCues(id: string, cues: ApiCue[]) {
  return apiRequest<{ saved: number }>(`/projects/${encodeURIComponent(id)}/cues`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cues.map((cue, idx) => ({ ...cue, idx, words_json: cue.words || cue.words_json || [] }))) });
}
export function startProjectExport(id: string, kind: 'video' | 'greenscreen', style: unknown, timingOffset: number, frame?: { width?: number; height?: number; fps?: number }, signal?: AbortSignal) {
  return apiRequest<ExportJob>(`/projects/${encodeURIComponent(id)}/export/${kind}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ style, timingOffset, ...frame }), signal });
}
export type ExportFeedback = { export_job_id: string; kind: 'video' | 'greenscreen'; liked: boolean; rating: number; issue_area?: 'timing' | 'caption_text' | 'appearance' | 'audio_video' | 'download' | 'other'; comment: string };
export function submitExportFeedback(projectId: string, feedback: ExportFeedback) {
  return apiRequest<{ saved: boolean }>(`/projects/${encodeURIComponent(projectId)}/export-feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(feedback) });
}
export function fetchExportJob(id: string) {
  type ExportJobResponse = Omit<ExportJob, 'job_id'> & { job_id?: string };
  return apiRequest<ExportJobResponse>(`/jobs/${encodeURIComponent(id)}`).then((job) => ({
    ...job,
    // The create endpoint returns job_id, while the status endpoint calls it id.
    job_id: job.job_id || job.id || id,
  }));
}
export function cancelExportJob(id: string) { return apiRequest<{ job_id: string; cancel_requested: boolean; status: string }>(`/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }); }

import { Platform } from 'react-native';

import { supabase, supabaseConfigured } from '@/lib/supabase';

import { mockAnalyze } from './mock';
import { normalizeAnalysis } from './normalize';
import type {
  AnalysisResult,
  DanceDetail,
  DanceStep,
  DanceSummary,
  PickedVideo,
  PracticeOptions,
  StepPracticeResult,
  YouTubeImportResponse,
} from './types';

const API_URL = process.env.EXPO_PUBLIC_API_URL;
// Evaluation can run two 10-minute pose extractions, plus video conversion and scoring.
const EVALUATION_TIMEOUT_MS = 25 * 60 * 1000;

const pendingWrites = new Set<string>();

async function singleWrite<T>(key: string, message: string, run: () => Promise<T>): Promise<T> {
  if (pendingWrites.has(key)) throw new Error(message);
  pendingWrites.add(key);
  try {
    return await run();
  } finally {
    pendingWrites.delete(key);
  }
}

/** True until EXPO_PUBLIC_API_URL is set in .env. */
export const usingMockApi = !API_URL;

/**
 * Uploads the practice video and the reference to POST /analyze and returns the feedback.
 * A YouTube reference is already on the server, so only its saved filename is sent.
 * `onProgress` gets 0 to 1 as the upload goes; at 1 the server is analyzing.
 */
export async function analyze(
  reference: PickedVideo,
  practice: PickedVideo,
  onProgress?: (fraction: number) => void,
  /** Score against just this part of the reference (one tutorial step). */
  step?: { start_ms: number; end_ms: number },
  /** The learner's trim and mirror, sent exactly as practiceStep sends them. No trim scores the whole take. */
  options: PracticeOptions = {},
  signal?: AbortSignal,
): Promise<AnalysisResult> {
  if (!API_URL) return mockAnalyze(practice);

  const body = new FormData();
  const savedYouTube = reference.youtube?.serverFilename;
  if (savedYouTube) body.append('reference_video', savedYouTube);
  else await appendVideo(body, 'reference', reference);
  await appendVideo(body, 'practice', practice);
  if (step) {
    body.append('step_start_ms', String(Math.round(step.start_ms)));
    body.append('step_end_ms', String(Math.round(step.end_ms)));
  }
  appendPracticeOptions(body, options);

  return normalizeAnalysis(await postForm<AnalysisResult>(`${API_URL}/analyze`, body, onProgress, {}, signal));
}

/**
 * Asks the backend to download a YouTube video or Short (POST /reference-videos).
 * The backend also runs pose extraction before answering, so this can take minutes.
 */
/** Download a YouTube link and save it as a dance named `title` (unique among the user's dances). */
export function importYouTube(url: string, title?: string): Promise<YouTubeImportResponse> {
  return singleWrite('import', 'An import is still running. Check the Library before trying again.', () => sendImport(url, title));
}

async function sendImport(url: string, title?: string): Promise<YouTubeImportResponse> {
  if (!API_URL) throw new Error('Connect the backend (EXPO_PUBLIC_API_URL) to import YouTube links.');

  const controller = new AbortController();
  // Matches the backend's 10-minute pose-processing limit, plus download time.
  const timer = setTimeout(() => controller.abort(), 12 * 60 * 1000);
  try {
    const response = await fetch(`${API_URL}/reference-videos`, {
      method: 'POST',
      // The login token lets the backend save the dance under this user in Supabase.
      headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
      body: JSON.stringify(title ? { url, title } : { url }),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) throw new Error(errorMessage(text, response.status));
    return JSON.parse(text) as YouTubeImportResponse;
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') throw new Error('The import timed out. Check your Library for the dance before trying again.');
    if (e instanceof TypeError) throw new Error('The import connection was lost. Check the backend and your Library before trying again.');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Score a recording of one step of a saved dance and save the attempt; a score over 80 masters it.
 * A trim scores only that part of the take; `mirrored` reflects the take before scoring. Without
 * options this is the whole-take request.
 */
export async function practiceStep(
  danceId: string,
  stepId: string,
  practice: PickedVideo,
  onProgress?: (fraction: number) => void,
  options: PracticeOptions = {},
  signal?: AbortSignal,
): Promise<StepPracticeResult> {
  if (!API_URL) throw new Error('Connect the backend (EXPO_PUBLIC_API_URL) to score your step.');
  const path = `/dances/${encodeURIComponent(danceId)}/steps/${encodeURIComponent(stepId)}/practice`;
  return singleWrite(path, 'This step is already being evaluated. Wait for it to finish before trying again.', async () => {
    const body = new FormData();
    await appendVideo(body, 'practice', practice);
    appendPracticeOptions(body, options);
    return normalizeAnalysis(await postForm<StepPracticeResult>(`${API_URL}${path}`, body, onProgress, await authHeader(), signal));
  });
}

/** Both trim bounds (or neither) and the mirror flag, shared by analyze and practiceStep. */
function appendPracticeOptions(body: FormData, options: PracticeOptions) {
  if (options.trim) {
    body.append('practice_start_ms', String(Math.round(options.trim.startMs)));
    body.append('practice_end_ms', String(Math.round(options.trim.endMs)));
  }
  if (options.mirrored) body.append('practice_mirrored', 'true');
}

/** A temporary left-right flipped MP4 of a take (POST /practice-previews), so player controls stay upright. */
export async function createMirroredPreview(practice: PickedVideo, signal?: AbortSignal): Promise<{ id: string; uri: string }> {
  if (!API_URL) throw new Error('Connect the backend (EXPO_PUBLIC_API_URL) to mirror recordings.');
  const body = new FormData();
  await appendVideo(body, 'practice', practice);
  const result = await postForm<{ id: string; url: string }>(`${API_URL}/practice-previews`, body, undefined, {}, signal, 3 * 60 * 1000);
  return { id: result.id, uri: `${API_URL}${result.url}` };
}

/** Remove a mirrored preview early; it expires on its own otherwise. */
export function deleteMirroredPreview(id: string): void {
  if (!API_URL) return;
  fetch(`${API_URL}/practice-previews/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
}

/** The signed-in user's dances and public ones, newest first (GET /dances). */
export async function listDances(signal?: AbortSignal): Promise<DanceSummary[]> {
  return (await getJson<{ dances: DanceSummary[] }>('/dances', signal)).dances;
}

/**
 * One saved dance with its steps (GET /dances/{id}). Progress is derived from the recorded attempts.
 * `repairProgress` also rewrites the progress summary from them (after "Progress could not be
 * refreshed"); it is a read of attempts and never submits or records one.
 */
export function getDance(danceId: string, signal?: AbortSignal, options: { repairProgress?: boolean } = {}): Promise<DanceDetail> {
  const query = options.repairProgress ? '?repair_progress=true' : '';
  return getJson<DanceDetail>(`/dances/${encodeURIComponent(danceId)}${query}`, signal);
}

/** Delete one of your dances and everything saved with it (DELETE /dances/{id}). */
export async function deleteDance(danceId: string): Promise<void> {
  if (!API_URL) throw new Error('Connect the backend (EXPO_PUBLIC_API_URL) to delete dances.');
  let response: Response;
  try {
    response = await fetch(`${API_URL}/dances/${encodeURIComponent(danceId)}`, {
      method: 'DELETE',
      headers: await authHeader(),
    });
  } catch {
    throw new Error(unreachable());
  }
  if (!response.ok) throw new Error(errorMessage(await response.text(), response.status));
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  if (!API_URL) throw new Error('Connect the backend (EXPO_PUBLIC_API_URL) to see your dances.');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel);
  const timer = setTimeout(cancel, 20000);
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error('Loading timed out. Check your connection and try again.'));
    if (controller.signal.aborted) onAbort();
    else controller.signal.addEventListener('abort', onAbort);
  });
  try {
    const read = async () => {
      const headers = await authHeader();
      if (controller.signal.aborted) return aborted;
      const response = await fetch(`${API_URL}${path}`, { headers, signal: controller.signal });
      const text = await response.text();
      if (!response.ok) throw new Error(errorMessage(text, response.status));
      return JSON.parse(text) as T;
    };
    return await Promise.race([read(), aborted]);
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Loading timed out. Check your connection and try again.');
    if (error instanceof TypeError) throw new Error(unreachable());
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    if (onAbort) controller.signal.removeEventListener('abort', onAbort);
  }
}

async function authHeader(): Promise<Record<string, string>> {
  if (!supabaseConfigured) return {};
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// fetch() can't report upload progress, so this uses XMLHttpRequest,
// which works the same in React Native and the browser.
function postForm<T>(
  url: string,
  body: FormData,
  onProgress?: (fraction: number) => void,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
  timeout = EVALUATION_TIMEOUT_MS,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    if (signal?.aborted) return reject(cancelled());
    const abort = () => {
      xhr.abort();
      reject(cancelled());
    };
    signal?.addEventListener('abort', abort, { once: true });
    xhr.onloadend = () => signal?.removeEventListener('abort', abort);
    xhr.open('POST', url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.timeout = timeout;

    let uploadComplete = false;
    const markUploaded = () => {
      if (uploadComplete) return;
      uploadComplete = true;
      onProgress?.(1);
    };
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total <= 0 || uploadComplete) return;
      if (event.loaded >= event.total) markUploaded();
      else onProgress?.(event.loaded / event.total);
    };
    xhr.upload.onload = markUploaded;
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new Error(errorMessage(xhr.responseText, xhr.status)));
        return;
      }
      try {
        resolve(JSON.parse(xhr.responseText) as T);
      } catch {
        reject(new Error('The server sent back something that is not JSON.'));
      }
    };
    xhr.onerror = () => reject(new Error(uploadComplete
      ? 'The connection to the backend was lost while waiting for your score. Check the backend, then try evaluating again.'
      : unreachable()));
    xhr.ontimeout = () => reject(new Error(uploadComplete
      ? 'The backend took too long to score your recording. Check the backend logs before trying again.'
      : 'The recording upload timed out. Check your connection and try evaluating again.'));

    xhr.send(body);
  });
}

function cancelled(): Error {
  const error = new Error('The request was cancelled.');
  error.name = 'AbortError';
  return error;
}

function unreachable(): string {
  return (
    `Couldn't reach ${API_URL}. Is the backend running with --host 0.0.0.0, ` +
    'and is your phone on the same Wi-Fi?'
  );
}

// The backend uses two error shapes: FastAPI's {"detail": "..."} and
// Rodrigo's {"error": {"code": "...", "message": "..."}}.
function errorMessage(responseText: string, status: number): string {
  try {
    const body = JSON.parse(responseText);
    if (typeof body?.error?.message === 'string') return body.error.message;
    if (typeof body?.detail === 'string') return body.detail;
  } catch {
    // fall through to the generic message
  }
  return `Request failed (${status}).`;
}

async function appendVideo(body: FormData, field: string, video: PickedVideo) {
  if (Platform.OS === 'web') {
    // In the browser the picked uri is a blob: URL, so read it into a real Blob.
    const blob = await (await fetch(video.uri)).blob();
    body.append(field, blob, video.fileName);
    return;
  }
  // React Native's FormData takes a { uri, name, type } object for file uploads.
  body.append(field, {
    uri: video.uri,
    name: video.fileName,
    type: video.mimeType,
  } as unknown as Blob);
}

/** URL the video player can stream a backend-saved video from (GET /videos/{filename}). */
export function savedVideoUrl(filename: string): string | null {
  return API_URL ? `${API_URL}/videos/${encodeURIComponent(filename)}` : null;
}

/**
 * Save steps edited in the app: cuts moved, steps split or merged (PUT /dances/{id}/steps).
 * Returns the steps with fresh pace and body-part labels.
 */
export async function updateSteps(
  danceId: string,
  steps: { start_ms: number; end_ms: number; source: number | null }[],
  savedCount: number,
): Promise<DanceStep[]> {
  if (!API_URL) throw new Error('Connect the backend (EXPO_PUBLIC_API_URL) to save steps.');
  return singleWrite(`edit:${danceId}`, 'A save is already in progress. Reopen the editor to check the saved steps.', async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch(`${API_URL}/dances/${encodeURIComponent(danceId)}/steps`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
        signal: controller.signal,
        // Keep the source step ID when a boundary changes or the step is split.
        body: JSON.stringify({
          steps: steps.map(({ start_ms, end_ms, source }) => ({ start_ms, end_ms, source })),
          saved_count: savedCount,
        }),
      });
      const text = await response.text();
      if (!response.ok) throw new Error(errorMessage(text, response.status));
      return (JSON.parse(text) as { steps: DanceStep[] }).steps;
    } catch (error) {
      if (controller.signal.aborted || error instanceof TypeError) {
        throw new Error('The save could not be confirmed. Reopen the editor to check your saved steps before retrying.');
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  });
}

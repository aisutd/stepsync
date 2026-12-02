/**
 * Opens the browser camera. A denial never triggers a second prompt. Practice takes are camera
 * only (the reference configuration); `withAudio` keeps optional microphone capture for callers
 * that want it, asked only after the camera succeeds.
 */
export async function openBrowserCamera(video: MediaTrackConstraints, isCurrent: () => boolean, withAudio = false) {
  const media = await navigator.mediaDevices.getUserMedia({ video, audio: false });
  if (!isCurrent()) {
    media.getTracks().forEach((track) => track.stop());
    return null;
  }
  if (withAudio) {
    try {
      const permission = await navigator.permissions?.query({ name: 'microphone' as PermissionName });
      if (isCurrent() && permission?.state !== 'denied') {
        const audio = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
        for (const track of audio.getTracks()) {
          if (isCurrent()) media.addTrack(track);
          else track.stop();
        }
      }
    } catch {
      // Older browsers may not support querying microphone permission.
    }
  }
  if (isCurrent()) return media;
  media.getTracks().forEach((track) => track.stop());
  return null;
}

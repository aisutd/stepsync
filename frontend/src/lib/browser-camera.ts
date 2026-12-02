/** A camera denial never triggers a second camera prompt. Audio remains optional. */
export async function openBrowserCamera(video: MediaTrackConstraints, isCurrent: () => boolean) {
  const media = await navigator.mediaDevices.getUserMedia({ video, audio: false });
  if (!isCurrent()) {
    media.getTracks().forEach((track) => track.stop());
    return null;
  }
  // Ask for audio only after camera access succeeds. A denied mic still allows silent recording.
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
  if (isCurrent()) return media;
  media.getTracks().forEach((track) => track.stop());
  return null;
}

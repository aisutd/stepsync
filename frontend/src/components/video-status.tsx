import { useEvent } from 'expo';
import type { VideoPlayer, VideoView } from 'expo-video';
import { useEffect, useState, type RefObject } from 'react';
import { Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { Pending } from '@/components/pending';
import { colors, ink, type } from '@/theme';

function webVideo(view: VideoView | null) {
  return Platform.OS === 'web'
    ? (view as (VideoView & { nativeRef?: RefObject<HTMLVideoElement | null> }) | null)?.nativeRef?.current
    : null;
}

export function playVideo(player: VideoPlayer, view: VideoView | null) {
  const video = webVideo(view);
  if (video) void video.play().catch(() => {});
  else if (Platform.OS !== 'web') player.play();
}

export function VideoStatus({ player, source, thumbnail, view, resume = false }: {
  player: VideoPlayer;
  view: RefObject<VideoView | null>;
  source: string | null;
  thumbnail?: string | null;
  resume?: boolean;
}) {
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  const [failedImage, setFailedImage] = useState<string>();
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState(false);
  const [stalled, setStalled] = useState(false);
  const waiting = !!source && (retrying || (!retryError && (status === 'idle' || status === 'loading')));

  useEffect(() => {
    setStalled(false);
    if (!waiting) return;
    const timer = setTimeout(() => setStalled(true), 15000);
    return () => clearTimeout(timer);
  }, [source, waiting]);

  if (source && !waiting && !retryError && status === 'readyToPlay') return null;
  const unavailable = !source || stalled || retryError || (!retrying && status === 'error');
  return (
    <View style={styles.layer} pointerEvents="box-none">
      {!!thumbnail && failedImage !== thumbnail && (
        <Image accessible={false} pointerEvents="none" source={{ uri: thumbnail }} style={StyleSheet.absoluteFill}
          resizeMode="cover" onError={() => setFailedImage(thumbnail)} />
      )}
      {unavailable ? (
        <View style={styles.message} pointerEvents="box-none">
          <Text style={styles.label}>{source ? 'The video could not play.' : 'Video unavailable'}</Text>
          {source && <Pressable accessibilityRole="button" style={styles.retry} onPress={async () => {
            if (retrying) return;
            setStalled(false);
            setRetryError(false);
            setRetrying(true);
            try {
              const video = webVideo(view.current);
              if (video) video.load();
              else if (Platform.OS !== 'web') await player.replaceAsync(source);
              if (resume) playVideo(player, view.current);
            } catch {
              setRetryError(true);
            } finally {
              setRetrying(false);
            }
          }}><Text style={type.bold}>Retry video</Text></Pressable>}
        </View>
      ) : (
        <View pointerEvents="none" style={styles.message}>
          <Pending label="Loading video…" reassurance="The video is still buffering." />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  message: { alignItems: 'center', gap: 4 },
  label: { ...type.bold, color: colors.onPrimary, backgroundColor: colors.scrim, paddingHorizontal: 12 },
  retry: { ...ink, backgroundColor: colors.surface, minHeight: 44, justifyContent: 'center', paddingHorizontal: 12 },
});

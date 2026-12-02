import { useEvent } from 'expo';
import type { VideoPlayer, VideoView } from 'expo-video';
import { useEffect, useState, type RefObject } from 'react';
import { Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { Pending } from '@/components/pending';
import { colors, ink, type } from '@/theme';

export function webVideo(view: VideoView | null) {
  return Platform.OS === 'web'
    ? (view as (VideoView & { nativeRef?: RefObject<HTMLVideoElement | null> }) | null)?.nativeRef?.current
    : null;
}

export function playVideo(player: VideoPlayer, view: VideoView | null) {
  const video = webVideo(view);
  if (video) void video.play().catch(() => {});
  else if (Platform.OS !== 'web') player.play();
}

/** The full-screen wait a call site shows while its real source is genuinely buffering. */
export type BufferingLoader = { label: string; long: string; size: number; priority?: number };
export const STEP_BUFFERING: BufferingLoader = { label: 'Buffering step video…', long: 'Your step video is taking a moment to load…', size: 88 };
export const DANCE_BUFFERING: BufferingLoader = { label: 'Buffering dance video…', long: 'The video is taking a moment to load…', size: 96 };
export const TAKE_LOADING: BufferingLoader = { label: 'Loading your recording…', long: 'Still working. Hang tight for the next round.', size: 88 };

/**
 * Poster, failure and retry state of a player. While a real source is loading, the call site's
 * full-screen loader shows (unless `suppress`, for an active timeline drag); after a 15-second stall
 * or a player error the poster stays with a Retry control. A missing source or idle player never
 * blocks the screen.
 */
export function VideoStatus({ player, source, thumbnail, view, resume = false, loader, suppress = false }: {
  player: VideoPlayer;
  view: RefObject<VideoView | null>;
  source: string | null;
  thumbnail?: string | null;
  resume?: boolean;
  loader?: BufferingLoader | null;
  suppress?: boolean;
}) {
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  const [failedImage, setFailedImage] = useState<string>();
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState(false);
  const [stalled, setStalled] = useState(false);
  const waiting = !!source && (retrying || (!retryError && (status === 'idle' || status === 'loading')));
  const [waitStartedAt, setWaitStartedAt] = useState<number>();

  useEffect(() => {
    setStalled(false);
    if (!waiting) return setWaitStartedAt(undefined);
    setWaitStartedAt(Date.now());
    const timer = setTimeout(() => setStalled(true), 15000);
    return () => clearTimeout(timer);
  }, [source, waiting]);

  if (source && !waiting && !retryError && status === 'readyToPlay') return null;
  const unavailable = !source || stalled || retryError || (!retrying && status === 'error');
  const buffering = !unavailable && !!source && (retrying || status === 'loading');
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
      ) : buffering && loader && !suppress ? (
        <Pending label={loader.label} long={loader.long} size={loader.size} priority={loader.priority ?? 1} startedAt={waitStartedAt} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  message: { alignItems: 'center', gap: 4, padding: 8 },
  label: { ...type.bold, color: colors.onPrimary, backgroundColor: colors.scrim, paddingHorizontal: 12, textAlign: 'center' },
  retry: { ...ink, backgroundColor: colors.surface, minHeight: 44, justifyContent: 'center', paddingHorizontal: 12 },
});

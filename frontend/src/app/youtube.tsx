import Ionicons from '@expo/vector-icons/Ionicons';
import { useIsFocused, useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { importYouTube, listDances, savedVideoUrl, usingMockApi } from '@/api/client';
import type { DanceStep, PickedVideo, YouTubeImportResponse, YouTubeSource } from '@/api/types';
import { parseYouTubeUrl, youtubeThumbnail } from '@/api/youtube';
import { Cover, Pending } from '@/components/editorial';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PrimaryButton } from '@/components/primary-button';
import { StepPlayer } from '@/components/step-player';
import { colors, editorial, ink, radius, spacing, type } from '@/theme';

type Uploaded = { video: PickedVideo; result: YouTubeImportResponse };

/**
 * Paste a YouTube Short (or video) link, name the dance and upload it. The backend downloads it,
 * extracts the dancer's keypoints and saves them with motion features to Supabase.
 * Names are unique among the user's dances (ignoring capitals and extra spaces).
 * Once it's saved, the dance's step scene opens; without a Supabase save it shows the steps here.
 */
export default function UploadDanceScreen() {
  const router = useRouter();

  const [link, setLink] = useState('');
  const [name, setName] = useState('');
  // Names of the user's dances, to warn about a taken name before uploading (the backend checks too).
  const [taken, setTaken] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [startedAt, setStartedAt] = useState<number>();
  const [error, setError] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<Uploaded | null>(null);
  const alive = useRef(true);
  const busyRef = useRef(false);
  const focused = useIsFocused();
  const isFocused = useRef(focused);
  isFocused.current = focused;

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    if (!focused || usingMockApi) return;
    const controller = new AbortController();
    listDances(controller.signal)
      .then((dances) => {
        if (!controller.signal.aborted) setTaken(new Set(dances.filter((d) => d.mine).map((d) => nameKey(d.title))));
      })
      .catch(() => {}); // the backend still rejects a taken name
    return () => controller.abort();
  }, [focused]);

  const parsed = parseYouTubeUrl(link);
  const cleanName = name.replace(/\s+/g, ' ').trim();
  const nameTaken = taken.has(nameKey(cleanName));
  const nameError = nameTaken
    ? `You already have a dance called "${cleanName}". Pick a different name.`
    : cleanName.length > 80
      ? 'Keep the name under 80 characters.'
      : null;
  const nameOk = usingMockApi || (cleanName.length > 0 && !nameError);
  const valid = 'videoId' in parsed;
  const kind = valid && parsed.isShort ? 'YouTube Short' : 'YouTube video';

  async function onUpload() {
    if (!valid || !nameOk || busyRef.current) return;
    setError(null);
    const url = `https://www.youtube.com/watch?v=${parsed.videoId}`;
    const base = { url, videoId: parsed.videoId, isShort: parsed.isShort };

    if (usingMockApi) {
      setError('Dance import is unavailable until the backend is connected.');
      return;
    }

    Keyboard.dismiss();
    busyRef.current = true;
    setStartedAt(Date.now());
    setBusy(true);
    try {
      const result = await importYouTube(url, cleanName);
      if (!alive.current) return;
      if (!result.persisted) throw new Error("The backend couldn't save that video.");
      const video = toVideo(
        {
          ...base,
          title: cleanName || result.filename.replace(/\.[^.]+$/, ''),
          serverFilename: result.filename,
          poseWarning: result.status === 'failed' ? (result.pose_error ?? 'Pose extraction failed.') : undefined,
          steps: result.steps ?? [],
        },
        result.metadata.duration_seconds * 1000,
      );
      if (result.supabase_status === 'saved' && result.supabase_dance_id) {
        // Straight to the dance's step scene, starting on step 1.
        const id = result.supabase_dance_id;
        if (!isFocused.current) return;
        if (router.canGoBack()) {
          router.back();
          router.push({ pathname: '/dance/[id]', params: { id } });
        } else router.replace({ pathname: '/dance/[id]', params: { id } });
      } else setUploaded({ video, result });
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }

  // Opened directly (a reload or a link), there is nothing underneath: Close returns to Home.
  const close = () => (router.canGoBack() ? router.back() : router.replace('/'));

  return (
    <Overlay title={uploaded ? undefined : 'Upload a dance'} onClose={close} busy={busy} startedAt={startedAt}>
      {uploaded ? (
        <UploadedView
          uploaded={uploaded}
          onAnother={() => {
            setUploaded(null);
            setLink('');
          }}
          onDone={close}
          onStepsSaved={(steps) =>
            // Keep the shown steps in sync with edited steps.
            setUploaded((current) =>
              current && current.video.youtube
                ? { ...current, video: { ...current.video, youtube: { ...current.video.youtube, steps } } }
                : current,
            )
          }
        />
      ) : (
        <>
          <Cover title={"FROM THE FEED.\nTO YOUR FEET."} variant="wave" compact />
          <Text style={styles.lead}>Paste a link to a YouTube Short of the dance you want to learn.</Text>

          <Text style={styles.label}>YouTube link</Text>
          <View style={[styles.field, !!link && !valid && parsed.error ? styles.fieldError : null]}>
            <TextInput
              accessibilityLabel="YouTube link"
              value={link}
              onChangeText={(text) => {
                setLink(text);
                setError(null);
              }}
              placeholder="youtube.com/shorts/…"
              placeholderTextColor={colors.muted}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              textContentType="URL"
              returnKeyType="go"
              onSubmitEditing={onUpload}
              editable={!busy}
              style={styles.input}
            />
          </View>
          {!valid && !!parsed.error && <Text style={styles.error}>{parsed.error}</Text>}

          {!usingMockApi && (
            <>
              <Text style={styles.label}>Dance name</Text>
              <View style={[styles.field, nameError ? styles.fieldError : null]}>
                <TextInput
                  value={name}
                  onChangeText={(text) => {
                    setName(text);
                    setError(null);
                  }}
                  placeholder="e.g. Perfect Night chorus"
                  placeholderTextColor={colors.muted}
                  autoCapitalize="words"
                  maxLength={100}
                  returnKeyType="go"
                  onSubmitEditing={onUpload}
                  editable={!busy}
                  accessibilityLabel="Dance name"
                  style={styles.input}
                />
              </View>
              {nameError && <Text style={styles.error}>{nameError}</Text>}
            </>
          )}

          {valid && <Thumbnail key={parsed.videoId} videoId={parsed.videoId} kind={kind} />}

          {error && <Text style={styles.error}>{error}</Text>}

          <PrimaryButton label={error ? 'Retry upload' : 'Upload'} style={!valid || !nameOk ? styles.unavailableUpload : undefined} labelStyle={!valid || !nameOk ? styles.unavailableLabel : undefined} onPress={onUpload} disabled={busy || !valid || !nameOk} arrow={false} />
          {valid && !cleanName && !usingMockApi && <Text style={styles.note}>Give the dance a name to upload it.</Text>}

        </>
      )}
    </Overlay>
  );
}

/** The link's thumbnail. A failed image has its own retry, separate from the upload. */
function Thumbnail({ videoId, kind }: { videoId: string; kind: string }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  return (
    <View style={styles.preview}>
      {failed ? (
        <View style={[styles.thumbnail, styles.thumbnailFallback]}>
          <Text style={styles.fallbackText}>The preview image didn't load. The link can still be uploaded.</Text>
          <Pressable accessibilityRole="button" onPress={() => { setFailed(false); setAttempt((n) => n + 1); }} style={styles.previewRetry}>
            <Text style={type.label}>Retry preview</Text>
          </Pressable>
        </View>
      ) : (
        <Image key={attempt} source={{ uri: `${youtubeThumbnail(videoId)}${attempt ? `?retry=${attempt}` : ''}` }} style={styles.thumbnail}
          resizeMode="cover" accessibilityLabel={`${kind} thumbnail`} onError={() => setFailed(true)} />
      )}
      {!failed && <View style={styles.badge}>
        <Ionicons name="logo-youtube" size={14} color={colors.onPrimary} />
        <Text style={styles.badgeText}>{kind}</Text>
      </View>}
    </View>
  );
}

/** Web dialog behavior: focus moves into the card, Tab stays inside, Escape closes, focus returns after. */
function useWebDialog(card: React.RefObject<ComponentRef<typeof View> | null>, onEscape: () => void) {
  const escape = useRef(onEscape);
  escape.current = onEscape;
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const root = card.current as unknown as HTMLElement | null;
    const previous = document.activeElement as HTMLElement | null;
    const focusables = () => Array.from(root?.querySelectorAll<HTMLElement>(
      'a[href],button,input,textarea,select,[tabindex]:not([tabindex="-1"]),[role="button"]') ?? [])
      .filter((element) => !element.hasAttribute('disabled') && element.getAttribute('aria-disabled') !== 'true');
    (focusables()[0] ?? root)?.focus?.();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        escape.current();
      } else if (event.key === 'Tab' && root) {
        const list = focusables();
        if (!list.length) return;
        const [first, last] = [list[0], list[list.length - 1]];
        const active = document.activeElement as HTMLElement | null;
        if (event.shiftKey && (active === first || !root.contains(active))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (active === last || !root.contains(active))) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      if (previous && document.contains(previous)) previous.focus?.();
    };
  }, [card]);
}

/** Dimmed backdrop with a centered card, so the screen underneath stays visible. */
function Overlay({ title, onClose, children, busy, startedAt }: { title?: string; onClose: () => void; children: React.ReactNode; busy: boolean; startedAt?: number }) {
  const insets = useSafeAreaInsets();
  const card = useRef<ComponentRef<typeof View>>(null);
  useWebDialog(card, () => { if (!busy) onClose(); });
  return (
    <KeyboardAvoidingView style={[styles.backdrop, { paddingTop: Math.max(12, insets.top), paddingBottom: Math.max(12, insets.bottom), paddingLeft: Math.max(16, insets.left), paddingRight: Math.max(16, insets.right) }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Pressable style={StyleSheet.absoluteFill} onPress={busy ? undefined : onClose} accessible={false} focusable={false} />
      <View ref={card} style={styles.card} accessibilityViewIsModal role="dialog" aria-modal aria-label={title ?? 'Import summary'}>
        <View style={styles.cardHeader}>
          <Text accessibilityRole="header" style={styles.cardTitle}>{title ?? 'Import summary'}</Text>
          <Pressable
            onPress={onClose}
            disabled={!onClose}
            accessibilityRole="button"
            accessibilityLabel="Close"
            style={[styles.close, !onClose && styles.disabled]}
          >
            <Text style={styles.closeText}>Close</Text>
          </Pressable>
        </View>
        <View style={styles.importBody}>
          <ScrollView contentContainerStyle={styles.cardBody} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" bounces={false}>
            {children}
          </ScrollView>
          {busy && <Pending size={128} startedAt={startedAt} label="Uploading and preparing your dance…"
            short="Getting your dance ready…" long="Still breaking down the footwork. Your steps will appear when they're ready." />}
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

function UploadedView({
  uploaded: { video, result },
  onAnother,
  onDone,
  onStepsSaved,
}: {
  uploaded: Uploaded;
  onAnother: () => void;
  onDone: () => void;
  onStepsSaved: (steps: DanceStep[]) => void;
}) {
  const saved = result.supabase_status === 'saved';
  const yt = video.youtube!;
  const steps = yt.steps ?? [];
  return (
    <>
      <View style={styles.successHeader}>
        <View style={[styles.successIcon, !saved && styles.warnIcon]}>
          <Ionicons name={saved ? 'checkmark' : 'alert'} size={28} color={colors.onPrimary} />
        </View>
        <Text style={styles.successTitle}>{saved ? 'Dance uploaded' : 'Uploaded, not saved to Supabase'}</Text>
      </View>

      <Text style={styles.videoTitle} numberOfLines={2}>
        {yt.title}
      </Text>

      <View style={styles.stats}>
        <Stat label="Length" value={video.durationMs ? formatClock(Math.round(video.durationMs / 1000)) : '–'} />
        <Stat label="Steps" value={String(steps.length)} />
        <Stat label="Supabase" value={saved ? 'Saved' : 'Not saved'} />
      </View>

      {saved ? (
        <Text style={styles.note}>
          {result.frames_saved ?? 0} frames of keypoints, joint angles, movement speed and the steps below are
          stored in Supabase.
        </Text>
      ) : (
        <Text style={styles.warning}>{result.supabase_error ?? result.pose_error ?? 'Supabase save failed.'}</Text>
      )}

      <StepPlayer
        source={yt.serverFilename ? savedVideoUrl(yt.serverFilename) : null}
        thumbnail={youtubeThumbnail(yt.videoId)}
        steps={steps}
        durationMs={video.durationMs}
        danceId={saved ? result.supabase_dance_id : null}
        onStepsSaved={onStepsSaved}
      />

      <View style={styles.secondaryRow}>
        <Pressable onPress={onAnother} hitSlop={8}>
          <Text style={styles.link}>Upload another</Text>
        </Pressable>
        <Pressable onPress={onDone} hitSlop={8}>
          <Text style={styles.link}>Done</Text>
        </Pressable>
      </View>
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

/** Names match ignoring capitals and extra spaces (same rule as the backend). */
function nameKey(title: string): string {
  return title.replace(/\s+/g, ' ').trim().toLowerCase();
}

function toVideo(youtube: YouTubeSource, durationMs: number | null): PickedVideo {
  return {
    uri: youtubeThumbnail(youtube.videoId),
    fileName: youtube.serverFilename ?? `${youtube.videoId}.mp4`,
    mimeType: 'video/mp4',
    durationMs,
    youtube,
  };
}

function formatClock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.scrim },
  card: { ...editorial, width: '100%', maxWidth: 540, maxHeight: '100%', flexShrink: 1, backgroundColor: colors.background, overflow: 'hidden' },
  cardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingTop: spacing.md, gap: spacing.md },
  cardTitle: { ...type.title, flexShrink: 1 },
  close: { ...ink, backgroundColor: colors.surface, paddingHorizontal: spacing.lg, minHeight: 48, borderRadius: 18, justifyContent: 'center', alignItems: 'center' },
  importBody: { flexShrink: 1 },
  cardBody: { padding: 20, paddingBottom: 32, gap: spacing.lg },
  closeText: { ...type.bold, color: colors.primary },
  unavailableUpload: { backgroundColor: colors.surfaceAlt, opacity: 1 },
  unavailableLabel: { color: colors.muted },
  disabled: { opacity: 0.4 },
  lead: { ...type.body, color: colors.muted },
  label: { ...type.bold, marginBottom: -8 },
  field: { ...ink, flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 56, paddingHorizontal: spacing.md, backgroundColor: colors.surface },
  fieldError: { borderColor: colors.bad },
  input: { ...type.body, flex: 1, minWidth: 0, minHeight: 52 },
  preview: { ...ink, overflow: 'hidden', backgroundColor: colors.media },
  thumbnail: { width: '100%', aspectRatio: 16 / 9 },
  thumbnailFallback: { alignItems: 'center', justifyContent: 'center', gap: spacing.sm, padding: spacing.md, backgroundColor: colors.periwinkle },
  fallbackText: { ...type.body, textAlign: 'center' },
  previewRetry: { ...ink, minHeight: 48, paddingHorizontal: spacing.md, justifyContent: 'center', backgroundColor: colors.surface },
  badge: {
    position: 'absolute',
    left: 10,
    bottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: colors.scrim,
  },
  badgeText: { ...type.bold, color: colors.onPrimary, fontSize: 13, },
  error: { ...type.body, color: colors.bad, fontSize: 14, lineHeight: 20 },
  warning: { ...type.body, color: colors.okay, fontSize: 14, lineHeight: 20 },
  note: { ...type.body, color: colors.muted, fontSize: 13, lineHeight: 19, textAlign: 'center' },

  successHeader: { alignItems: 'center', gap: 10, marginTop: 8 },
  successIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.good,
    alignItems: 'center',
    justifyContent: 'center',
  },
  warnIcon: { backgroundColor: colors.okay },
  successTitle: { ...type.section, textAlign: 'center' },
  videoTitle: { ...type.bold, color: colors.text, fontSize: 16, },
  stats: { flexDirection: 'row', gap: 10 },
  stat: {
    ...ink,
    flex: 1,
    alignItems: 'center',
    gap: 2,
    paddingVertical: 12,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
  statValue: { ...type.bold, color: colors.text, fontSize: 18, },
  statLabel: { ...type.body, color: colors.muted, fontSize: 12 },
  secondaryRow: { flexDirection: 'row', justifyContent: 'space-around', paddingTop: 4 },
  link: { ...type.bold, color: colors.accent, fontSize: 15, },
});

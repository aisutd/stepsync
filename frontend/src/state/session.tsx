import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';

import { deleteMirroredPreview } from '@/api/client';
import type { AnalysisResult, PickedVideo, PracticeTrim } from '@/api/types';

/** How a take is shown and scored. The original recording is never changed. */
export type TakeEdit = {
  /** Part of the take to evaluate; null evaluates the whole take. */
  trim: PracticeTrim | null;
  /** The take's own mirror, independent of the tutorial mirror. */
  mirrored: boolean;
  /** Server-made flipped MP4 for a mirrored take, so player controls stay upright. */
  preview: { id: string; uri: string } | null;
};

const NO_EDIT: TakeEdit = { trim: null, mirrored: false, preview: null };

type Session = {
  userId: string | null;
  reference: PickedVideo | null;
  practice: PickedVideo | null;
  result: AnalysisResult | null;
  /** Recorded takes of single steps, keyed by recordingKey(danceId, stepId). */
  stepRecordings: Record<string, PickedVideo>;
  /** Replaces (or with null clears) a take, discarding its trim, mirror and preview file. */
  setStepRecording: (key: string, video: PickedVideo | null) => void;
  takeEdit: (key: string) => TakeEdit;
  updateTakeEdit: (key: string, change: Partial<TakeEdit>) => void;
  /** Display-only tutorial mirror shared by the lesson, camera and review. Never scored. */
  tutorialMirrored: boolean;
  setTutorialMirrored: (mirrored: boolean) => void;
  setReference: (video: PickedVideo | null) => void;
  setPractice: (video: PickedVideo | null) => void;
  setResult: (result: AnalysisResult | null) => void;
};

const SessionContext = createContext<Session | null>(null);

/**
 * Key of a step take. Saved dances use the stable step id, so a take can't follow a different step
 * after a split or merge; the sample lesson uses its count index. The provider is keyed by user.
 */
export function recordingKey(danceId: string | null | undefined, step: string | number): string {
  return danceId ? `${danceId}:${step}` : `sample:${step}`;
}

export function SessionProvider({ children, userId = null }: { children: ReactNode; userId?: string | null }) {
  const [reference, setReference] = useState<PickedVideo | null>(null);
  const [practice, setPractice] = useState<PickedVideo | null>(null);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [stepRecordings, setStepRecordings] = useState<Record<string, PickedVideo>>({});
  const [edits, setEdits] = useState<Record<string, TakeEdit>>({});
  const [tutorialMirrored, setTutorialMirrored] = useState(false);
  const ownedUrls = useRef(new Set<string>());
  const previews = useRef(new Map<string, string>());

  // Browser takes are object URLs; release the ones no longer held.
  useEffect(() => {
    const current = new Set(Object.values(stepRecordings).map((video) => video.uri));
    for (const uri of ownedUrls.current) {
      if (!current.has(uri)) URL.revokeObjectURL(uri);
    }
    ownedUrls.current = new Set([...current].filter((uri) => uri.startsWith('blob:')));
  }, [stepRecordings]);

  // Mirrored preview files on the backend: delete the ones no take uses any more.
  useEffect(() => {
    const live = new Set(Object.values(edits).map((edit) => edit.preview?.id).filter(Boolean));
    for (const [id] of previews.current) {
      if (!live.has(id)) {
        deleteMirroredPreview(id);
        previews.current.delete(id);
      }
    }
    for (const edit of Object.values(edits)) if (edit.preview) previews.current.set(edit.preview.id, edit.preview.uri);
  }, [edits]);

  // Sign-out or teardown: release everything this session made.
  useEffect(() => () => {
    if (Platform.OS === 'web') for (const uri of ownedUrls.current) URL.revokeObjectURL(uri);
    for (const [id] of previews.current) deleteMirroredPreview(id);
  }, []);

  const setStepRecording = useCallback((key: string, video: PickedVideo | null) => {
    setStepRecordings((previous) => {
      const next = { ...previous };
      if (video) next[key] = video;
      else delete next[key];
      return next;
    });
    setEdits((previous) => {
      if (!(key in previous)) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
  }, []);

  const takeEdit = useCallback((key: string) => edits[key] ?? NO_EDIT, [edits]);
  const updateTakeEdit = useCallback((key: string, change: Partial<TakeEdit>) => {
    setEdits((previous) => ({ ...previous, [key]: { ...(previous[key] ?? NO_EDIT), ...change } }));
  }, []);

  return (
    <SessionContext.Provider
      value={{
        userId,
        reference,
        practice,
        result,
        setReference,
        setPractice,
        setResult,
        stepRecordings,
        setStepRecording,
        takeEdit,
        updateTakeEdit,
        tutorialMirrored,
        setTutorialMirrored,
      }}
    >
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession must be used inside SessionProvider');
  return session;
}

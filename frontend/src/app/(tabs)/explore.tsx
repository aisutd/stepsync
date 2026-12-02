import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Bunny } from '@/components/bunny';
import { Pending, usePage } from '@/components/editorial';

import { deleteDance } from '@/api/client';
import type { DanceSummary } from '@/api/types';
import { DanceImage } from '@/components/dance-image';
import { ActionSheet, ConfirmDialog } from '@/components/dialogs';
import { useDances } from '@/lib/use-dances';
import { colors, editorial, ink, spacing, type } from '@/theme';

/**
 * Every dance: your own and the ones teammates shared. Tap one to open its step scene.
 * Your own dances have a "⋯" menu with Delete, which asks for confirmation first.
 */
export default function ExploreScreen() {
  const router = useRouter();
  const { page, width } = usePage();
  const columns = width >= 1000 ? 3 : width >= 640 ? 2 : 1;
  const { dances, error, startedAt, reload, available } = useDances();
  const [query, setQuery] = useState('');
  const [menuFor, setMenuFor] = useState<DanceSummary | null>(null);
  const [confirmFor, setConfirmFor] = useState<DanceSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [removed, setRemoved] = useState<Set<string>>(new Set());

  async function confirmDelete() {
    if (!confirmFor || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteDance(confirmFor.id);
      setRemoved((ids) => new Set(ids).add(confirmFor.id)); // hide it now; the reload confirms
      setConfirmFor(null);
      reload();
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : 'Could not delete this dance.');
    } finally {
      setDeleting(false);
    }
  }

  const unavailable = !available || (dances === null && !!error);
  const search = query.trim().toLowerCase();
  const shown = (dances ?? []).filter(
    (d) => !removed.has(d.id) && (!search || d.title.toLowerCase().includes(search)),
  );
  const mine = shown.filter((d) => d.mine);
  const shared = shown.filter((d) => !d.mine);
  const open = (id: string) => router.push({ pathname: '/dance/[id]', params: { id } });
  const upload = () => router.push('/youtube?from=home');

  // The first read shows the full-screen carrot at once; later reads keep the cards in place.
  const firstLoad = available && dances === null && !error;

  return (
    <ScrollView
      style={styles.fill}
      contentContainerStyle={[styles.content, page]}
      keyboardShouldPersistTaps="handled"
    >
      {firstLoad && <Pending immediate size={96} label="Loading dances…" startedAt={startedAt ?? undefined}
        long="Finding your dances. Just a moment…" />}
      <View style={styles.titleRow}>
        <Text accessibilityRole="header" style={styles.title}>Dance library</Text>
        {!unavailable && <Pressable
          onPress={upload}
          accessibilityRole="button" accessibilityLabel="Add dance"
          style={({ pressed }) => [styles.uploadButton, pressed && styles.pressed]}
        >
          <Text style={styles.uploadText}>Add dance</Text>
        </Pressable>}
      </View>

      {firstLoad ? null : unavailable ? (
        <>
          <LibraryNotice title="Your dance library" message="Your library is unavailable right now. Try the sample lesson from Home." />
          {available && <Pressable onPress={reload} style={styles.clear} accessibilityRole="button">
            <Text style={styles.clearLabel}>Retry</Text>
          </Pressable>}
        </>
      ) : (
        <>
          <View style={styles.search}>
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search dances"
              placeholderTextColor={colors.muted}
              autoCorrect={false}
              returnKeyType="search"
              accessibilityLabel="Search dances"
              style={styles.searchInput}
            />
            <Bunny variant="wave" size={44} still />
          </View>

          {!!query && (
            <Pressable onPress={() => setQuery('')} style={styles.clear} accessibilityRole="button">
              <Text style={styles.clearLabel}>Clear search</Text>
            </Pressable>
          )}

          {error && (
            <Pressable onPress={reload} style={styles.errorRow} accessibilityLabel="Retry loading dances">
              <Text style={styles.errorText}>{error}</Text>
              <Text style={styles.retry}>Retry</Text>
            </Pressable>
          )}

          {dances === null ? null : dances.length === 0 ? (
            <View style={styles.empty}>
              <Ionicons name="musical-notes-outline" size={40} color={colors.accentSoft} />
              <Text style={styles.emptyTitle}>No dances yet</Text>
              <Text style={styles.note}>Upload a YouTube Short to split it into steps and start learning it.</Text>
              <Pressable onPress={upload} style={({ pressed }) => [styles.uploadButton, pressed && styles.pressed]}>
                <Ionicons name="cloud-upload-outline" size={18} color={colors.onPrimary} />
                <Text style={styles.uploadText}>Add dance</Text>
              </Pressable>
            </View>
          ) : shown.length === 0 ? (
            <LibraryNotice title="No matching dances" message={`No dances match “${query.trim()}”.`} />
          ) : (
            <>
              <Section
                title="Your dances"
                columns={columns}
                dances={mine}
                onOpen={open}
                onMenu={setMenuFor}
                empty="You haven't uploaded a dance yet."
              />
              {shared.length > 0 && <Section columns={columns} title="Shared by others" dances={shared} onOpen={open} />}
            </>
          )}
        </>
      )}

      <ActionSheet
        visible={menuFor !== null}
        title={menuFor?.title}
        onClose={() => setMenuFor(null)}
        actions={[
          {
            label: 'Delete dance',
            icon: 'trash-outline',
            destructive: true,
            onPress: () => {
              setDeleteError(null);
              setConfirmFor(menuFor);
              setMenuFor(null);
            },
          },
        ]}
      />
      <ConfirmDialog
        visible={confirmFor !== null}
        title={`Delete "${confirmFor?.title ?? ''}"?`}
        message="This removes the dance, its steps and all practice progress on it. This can't be undone."
        confirmLabel="Delete"
        destructive
        busy={deleting}
        error={deleteError}
        onConfirm={confirmDelete}
        onCancel={() => setConfirmFor(null)}
      />
    </ScrollView>
  );
}

function Section({
  title,
  columns,
  dances,
  onOpen,
  onMenu,
  empty,
}: {
  title: string;
  columns: number;
  dances: DanceSummary[];
  onOpen: (id: string) => void;
  /** Shows the "⋯" button (your own dances only). */
  onMenu?: (dance: DanceSummary) => void;
  empty?: string;
}) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle} accessibilityRole="header">{title}</Text>
        <Text style={styles.count} accessibilityLabel={`${dances.length} ${dances.length === 1 ? 'dance' : 'dances'}`}>{dances.length}</Text>
      </View>
      {dances.length === 0 && empty ? <Text style={styles.note}>{empty}</Text> : null}
      <View style={styles.grid}>
        {dances.map((dance) => (
          <DanceCard
            key={dance.id}
            dance={dance}
            columns={columns}
            onPress={() => onOpen(dance.id)}
            onMenu={onMenu ? () => onMenu(dance) : undefined}
          />
        ))}
      </View>
    </View>
  );
}

function DanceCard({ dance, columns, onPress, onMenu }: { dance: DanceSummary; columns: number; onPress: () => void; onMenu?: () => void }) {
  const done = Math.min(dance.steps_completed ?? 0, dance.step_count);
  const total = dance.step_count;
  const status = total > 0 ? `${done} of ${total} ${total === 1 ? 'step' : 'steps'} mastered` : 'No steps yet';
  return (
    <View style={[styles.card, { width: columns === 3 ? '32%' : columns === 2 ? '48.5%' : '100%' }]}>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={`Open ${dance.title}, ${status}`}
        style={({ pressed }) => pressed && styles.pressed}
      >
        <View style={styles.cardImage}>
          <DanceImage dance={dance} />
        </View>
        <View style={styles.cardBody}>
          <Text style={styles.cardTitle}>{dance.title}</Text>
          <Text style={styles.caption}>{status}</Text>
        </View>
      </Pressable>
      {onMenu && (
        <Pressable
          onPress={onMenu}
          accessibilityRole="button"
          accessibilityLabel={`More options for ${dance.title}`}
          style={({ pressed }) => [styles.menuButton, pressed && styles.pressed]}
        >
          <Ionicons name="ellipsis-horizontal" size={18} color={colors.text} />
        </Pressable>
      )}
    </View>
  );
}

function LibraryNotice({ title, message }: { title: string; message: string }) {
  return (
    <View style={styles.notice}>
      <Bunny variant="wave" size={72} still />
      <Text style={type.section}>{title}</Text>
      <Text style={styles.note}>{message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.background },
  content: { paddingVertical: spacing.xl, gap: spacing.lg },
  pressed: { opacity: 0.78 },
  titleRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  title: { ...type.title, fontSize: 42, lineHeight: 50 },
  uploadButton: { ...ink, flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minHeight: 48, paddingHorizontal: spacing.md, backgroundColor: colors.primary },
  uploadText: { ...type.bold, color: colors.onPrimary },
  search: { ...ink, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 56, paddingHorizontal: spacing.md, backgroundColor: colors.surface },
  searchInput: { ...type.body, flex: 1, minWidth: 0, minHeight: 52 },
  clear: { ...ink, alignSelf: 'flex-start', backgroundColor: colors.surface, minHeight: 48, paddingHorizontal: 12, justifyContent: 'center' },
  clearLabel: { ...type.bold, color: colors.blue },
  notice: { backgroundColor: colors.periwinkle, borderRadius: 16, padding: spacing.xl, gap: spacing.sm },
  section: { gap: spacing.md },
  sectionHeader: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  sectionTitle: type.section,
  count: type.caption,
  grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: '2%', rowGap: spacing.lg },
  card: { ...editorial, backgroundColor: colors.surface, padding: spacing.md, paddingBottom: spacing.sm },
  cardImage: { width: '100%', aspectRatio: 1, backgroundColor: colors.periwinkle, overflow: 'hidden' },
  menuButton: { ...ink, position: 'absolute', top: 20, right: 20, width: 48, height: 48, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.lime, borderRadius: 24 },
  cardBody: { paddingHorizontal: spacing.xs, paddingTop: spacing.md, paddingBottom: spacing.sm, gap: spacing.xs },
  cardTitle: { ...type.body, fontSize: 20, lineHeight: 28 },
  caption: { ...type.body, color: colors.muted },
  empty: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xxxl },
  emptyTitle: type.section,
  note: { ...type.body, color: colors.muted },
  errorRow: { ...ink, backgroundColor: colors.surfaceAlt, minHeight: 48, padding: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  errorText: { ...type.body, flex: 1, color: colors.bad },
  retry: { ...type.bold, color: colors.bad },
});

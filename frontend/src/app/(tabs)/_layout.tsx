import { Tabs } from 'expo-router';
import { PlatformPressable } from 'expo-router/react-navigation';

import { StyleSheet, Text, View } from 'react-native';

import { Masthead, usePage } from '@/components/editorial';
import { colors, editorial, spacing, type } from '@/theme';

export default function TabsLayout() {
  const { desktop, insets, width } = usePage();
  return (
    <View style={styles.shell}>
      <Masthead />
      <Tabs
        safeAreaInsets={{ top: 0, bottom: desktop ? 0 : insets.bottom, left: insets.left, right: insets.right }}
        screenOptions={{
          headerShown: false,
          animation: 'none',
          tabBarPosition: desktop ? 'top' : 'bottom',
          tabBarActiveTintColor: colors.text,
          tabBarInactiveTintColor: colors.muted,
          tabBarStyle: desktop ? [styles.topBar, { paddingHorizontal: Math.max(spacing.xl, (width - 1080) / 2 + spacing.xl) }] : [styles.bottomBar, { minHeight: 64 + insets.bottom }],
          tabBarItemStyle: styles.item,
          tabBarButton: ({ children, ...props }) => (
            <PlatformPressable {...props} style={[props.style, styles.tab]}>
              <View style={[styles.chip, props['aria-selected'] && styles.selected]}>
                <Text style={styles.label}>{props['aria-label']}</Text>
              </View>
            </PlatformPressable>
          ),
          sceneStyle: styles.scene,
        }}
      >
        <Tabs.Screen name="index" options={{ title: 'Home', tabBarAccessibilityLabel: 'Home' }} />
        <Tabs.Screen name="explore" options={{ title: 'Library', tabBarAccessibilityLabel: 'Library' }} />
        <Tabs.Screen name="profile" options={{ title: 'Profile', tabBarAccessibilityLabel: 'Profile' }} />
      </Tabs>
    </View>
  );
}

const styles = StyleSheet.create({
  shell: { flex: 1, backgroundColor: colors.background },
  scene: { backgroundColor: colors.background },
  label: { ...type.bold, fontSize: 16, lineHeight: 22 },
  item: { marginVertical: spacing.xs },
  tab: { justifyContent: 'center', alignItems: 'center' },
  chip: { ...editorial, borderColor: 'transparent', minHeight: 44, justifyContent: 'center', paddingHorizontal: 14 },
  selected: { borderColor: colors.text, backgroundColor: colors.lime },
  bottomBar: { backgroundColor: colors.surface, borderTopColor: colors.hairline, borderTopWidth: 2, elevation: 0, paddingHorizontal: 0 },
  topBar: { height: 56, backgroundColor: colors.surface, borderBottomColor: colors.border, borderBottomWidth: 2, elevation: 0, paddingHorizontal: spacing.xl },
});

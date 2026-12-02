import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router';
import { PlatformPressable } from 'expo-router/react-navigation';

import type { ComponentProps } from 'react';
import { StyleSheet, View, type ColorValue } from 'react-native';

import { Masthead, usePage } from '@/components/editorial';
import { colors, radius, spacing, type } from '@/theme';

type Icon = ComponentProps<typeof Ionicons>['name'];

function tabIcon(active: Icon, inactive: Icon) {
  return function TabIcon({ color, focused }: { color: ColorValue; focused: boolean }) {
    return <Ionicons name={focused ? active : inactive} size={20} color={color as string} />;
  };
}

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
          tabBarLabelPosition: desktop ? 'beside-icon' : 'below-icon',
          tabBarLabelStyle: styles.label,
          tabBarStyle: desktop ? [styles.topBar, { paddingHorizontal: Math.max(spacing.xl, (width - 1080) / 2 + spacing.xl) }] : [styles.bottomBar, { minHeight: 64 + insets.bottom }],
          tabBarItemStyle: styles.item,
          tabBarButton: (props) => (
            <PlatformPressable {...props} style={[props.style, styles.tab, props['aria-selected'] && styles.selected]} />
          ),
          tabBarActiveBackgroundColor: colors.lime,
          sceneStyle: styles.scene,
        }}
      >
        <Tabs.Screen name="index" options={{ title: 'Home', tabBarIcon: tabIcon('home', 'home-outline') }} />
        <Tabs.Screen name="explore" options={{ title: 'Library', tabBarIcon: tabIcon('albums', 'albums-outline') }} />
        <Tabs.Screen name="profile" options={{ title: 'Profile', tabBarIcon: tabIcon('person', 'person-outline') }} />
      </Tabs>
    </View>
  );
}

const styles = StyleSheet.create({
  shell: { flex: 1, backgroundColor: colors.background },
  scene: { backgroundColor: colors.background },
  label: { ...type.bold, fontSize: 14, lineHeight: 18 },
  item: { marginHorizontal: spacing.xs, marginVertical: spacing.xs },
  tab: { borderWidth: 2, borderColor: 'transparent', borderRadius: radius.sm },
  selected: { borderColor: colors.border },
  bottomBar: { backgroundColor: colors.surface, borderTopColor: colors.border, borderTopWidth: 2, elevation: 0, paddingHorizontal: spacing.md },
  topBar: { height: 56, backgroundColor: colors.surface, borderBottomColor: colors.border, borderBottomWidth: 2, elevation: 0, paddingHorizontal: spacing.xl },
});

import Ionicons from '@expo/vector-icons/Ionicons';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type ViewStyle, type TextStyle, type StyleProp } from 'react-native';

import { colors, editorial, type } from '@/theme';

type Props = {
  label: string;
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
  arrow?: boolean;
  style?: StyleProp<ViewStyle>;
  labelStyle?: StyleProp<TextStyle>;
  variant?: 'primary' | 'lime' | 'outline';
};

export function PrimaryButton({ label, onPress, loading, disabled, arrow = true, style, labelStyle, variant = 'primary' }: Props) {
  const foreground = variant === 'primary' ? colors.onPrimary : colors.text;
  const inactive = disabled || loading;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={inactive}
      accessibilityState={{ disabled: !!inactive, busy: !!loading }}
      style={({ pressed }) => [styles.button, variant === 'lime' && styles.lime, variant === 'outline' && styles.outline, disabled && !loading && styles.disabled, pressed && styles.pressed, style]}
    >
      {loading ? (
        <ActivityIndicator color={foreground} />
      ) : (
        <View style={styles.row}>
          <Text style={[styles.label, { color: foreground }, labelStyle]}>{label}</Text>
          {arrow && <Ionicons name="arrow-forward" size={20} color={foreground} style={styles.arrow} />}
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    ...editorial,
    minHeight: 52,
    paddingVertical: 8,
    backgroundColor: colors.primary,
    justifyContent: 'center',
    paddingHorizontal: 22,
  },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  label: { ...type.bold, flexShrink: 1, textAlign: 'center' },
  arrow: { flexShrink: 0 },
  lime: { backgroundColor: colors.lime },
  outline: { backgroundColor: colors.surface },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.85 },
});

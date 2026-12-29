import React from 'react';
import { Pressable } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { ui, motion } from '../theme';

// A row's delete: a small, quiet trash glyph (destructive, so never prominent)
// with a 44pt touch target and a spoken label naming what it deletes. The
// caller still puts the actual delete behind ConfirmDialog.
export default function DeleteButton({ label, onPress, size = 17, style }) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
        pressed && { opacity: motion.pressOpacity },
        style,
      ]}
    >
      {/* subtle, not faint: an icon that does something needs 3:1 contrast. */}
      <MaterialCommunityIcons name="trash-can-outline" size={size} color={ui.subtle} />
    </Pressable>
  );
}

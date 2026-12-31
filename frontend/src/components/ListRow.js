import React from 'react';
import { View, Text, Pressable, useWindowDimensions } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { ui, type } from '../theme';

// Standard tappable row inside a Card: icon · title/subtitle · value · chevron.
// Rows draw their own hairline divider; pass `last` on the final row.
// `danger` marks a destructive or alarming action (danger icon + title, danger
// press tint, no chevron) so it never looks like a harmless one.
export default function ListRow({
  icon,
  title,
  subtitle,
  value,
  valueStyle,
  right,
  stackRight = false,
  chevron,
  onPress,
  last,
  danger,
  style,
}) {
  const { fontScale } = useWindowDimensions();
  const stackValue = fontScale >= 1.3 && !!value;
  const stackRightNode = stackRight && fontScale >= 1.3 && !!right;
  const baseStyle = {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 15,
    paddingHorizontal: 18,
    minHeight: 52,
    borderBottomWidth: last ? 0 : 1,
    borderBottomColor: ui.hairline,
  };
  const Row = onPress ? Pressable : View;
  return (
    <Row
      onPress={onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      style={
        onPress
          ? ({ pressed }) => [
              baseStyle,
              pressed && { backgroundColor: danger ? ui.dangerPressTint : ui.pressTint },
              style,
            ]
          : [baseStyle, style]
      }
    >
      {icon ? <MaterialCommunityIcons name={icon} size={19} color={danger ? ui.danger : ui.accent} /> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[type.rowTitle, { color: danger ? ui.dangerText : ui.ink }]}>{title}</Text>
        {subtitle ? (
          <Text style={[type.secondary, { color: ui.sub, marginTop: 1 }]}>{subtitle}</Text>
        ) : null}
        {stackValue ? (
          <Text style={[type.secondary, { color: ui.sub, marginTop: 2 }, valueStyle]}>{value}</Text>
        ) : null}
        {stackRightNode ? (
          <View style={{ alignSelf: 'flex-start', marginTop: 6 }}>{right}</View>
        ) : null}
      </View>
      {value && !stackValue ? (
        <Text style={[type.secondary, { color: ui.sub, flexShrink: 1, maxWidth: '50%', textAlign: 'right' }, valueStyle]}>
          {value}
        </Text>
      ) : null}
      {!stackRightNode ? right : null}
      {chevron && !danger ? <MaterialCommunityIcons name="chevron-right" size={20} color={ui.faint} /> : null}
    </Row>
  );
}

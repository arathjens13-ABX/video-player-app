import { useState } from 'react';
import { StyleSheet } from 'react-native';

import { Text, View } from '@/components/Themed';
import { useColors } from '@/components/useColors';
import { timeLeft } from '@/lib/expiry-logic';
import { currentExpiry } from '@/lib/expiry';

/** Shown in the last two days before the app's SideStore signature runs out. */
export function ExpiryBanner() {
  const colors = useColors();
  // Read once per mount: the Library remounts often enough for a two-day warning.
  const [state] = useState(() => currentExpiry());
  if (state.kind !== 'soon') return null;
  return (
    <View style={[styles.banner, { backgroundColor: colors.card, borderColor: colors.danger }]}>
      <Text style={styles.title}>Refresh VidStash in SideStore</Text>
      <Text style={[styles.body, { color: colors.muted }]}>
        It stops opening {timeLeft(state.msLeft)}. Open SideStore, go to My Apps and tap the days left next to VidStash. Your downloads are
        kept.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { marginHorizontal: 16, marginTop: 12, padding: 12, borderRadius: 10, borderWidth: 1, gap: 4 },
  title: { fontSize: 15, fontWeight: '700' },
  body: { fontSize: 13, lineHeight: 18 },
});

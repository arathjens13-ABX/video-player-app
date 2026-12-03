import * as Clipboard from 'expo-clipboard';
import Constants from 'expo-constants';
import { Paths } from 'expo-file-system';
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, Share, StyleSheet, Switch } from 'react-native';

import { Text, View } from '@/components/Themed';
import { useColors } from '@/components/useColors';
import { lastClean } from '@/lib/autopilot';
import { CLEAN_AFTER_DAYS_OPTIONS, KEEP_AHEAD_OPTIONS, STORAGE_LIMIT_GB_OPTIONS } from '@/lib/autopilot-logic';
import { applyRestore, pickBackup, shareBackup } from '@/lib/backup';
import { cleanUpFiles, temporaryFilesSize, videoFile } from '@/lib/downloads';
import { currentExpiry } from '@/lib/expiry';
import { timeLeft } from '@/lib/expiry-logic';
import { formatBytes } from '@/lib/format';
import { useEpisodes } from '@/lib/hooks';
import { clearLog, getLogEntries } from '@/lib/log';
import { BUILD, buildReport } from '@/lib/report';
import {
  QUALITY_OPTIONS,
  setAutopilot,
  setStartLandscape,
  setStreamQuality,
  useAutopilot,
  useStartLandscape,
  useStreamQuality,
  type AutopilotSetting,
} from '@/lib/settings';

export default function SettingsScreen() {
  const colors = useColors();
  const episodes = useEpisodes();
  const quality = useStreamQuality();
  const startLandscape = useStartLandscape();
  const [temp, setTemp] = useState(0);
  const [logCount, setLogCount] = useState(0);
  // Filled in (and refreshed) each time the tab is shown.
  useFocusEffect(
    useCallback(() => {
      setLogCount(getLogEntries().length);
      setTemp(temporaryFilesSize());
    }, [])
  );

  const { count, used } = useMemo(() => {
    let total = 0;
    let n = 0;
    for (const e of episodes) {
      if (e.status !== 'done') continue;
      n++;
      try {
        total += videoFile(e).size ?? 0;
      } catch {
        // Missing file; counts as zero.
      }
    }
    return { count: n, used: total };
  }, [episodes]);

  const [expiry] = useState(() => currentExpiry());
  const last = lastClean();
  const cleaned = last ? `${last.count} episode${last.count === 1 ? '' : 's'}, ${formatBytes(last.bytes)}, ${new Date(last.at).toLocaleDateString()}` : null;
  const expiresText = expiry.kind === 'expired' ? 'now' : expiry.kind === 'ok' || expiry.kind === 'soon' ? timeLeft(expiry.msLeft) : null;

  async function backUp() {
    try {
      await shareBackup();
    } catch (e) {
      Alert.alert('Couldn’t make the backup', e instanceof Error ? e.message : String(e));
    }
  }

  async function restore() {
    let plan;
    try {
      plan = await pickBackup();
    } catch (e) {
      Alert.alert('Couldn’t read that file', e instanceof Error ? e.message : String(e));
      return;
    }
    if (!plan) return;
    const parts = [
      `${plan.history.length} watched or started episode${plan.history.length === 1 ? '' : 's'}`,
      `${plan.follows.length} followed show${plan.follows.length === 1 ? '' : 's'}`,
      `${Object.keys(plan.settings).length} settings`,
    ];
    const missing = plan.missing.length;
    Alert.alert(
      'Restore this backup?',
      `Adds ${parts.join(', ')}. Nothing here is deleted.` +
        (missing ? `\n\n${missing} episode${missing === 1 ? ' that was' : 's that were'} downloaded before ${missing === 1 ? 'isn’t' : 'aren’t'} here.` : ''),
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Restore', onPress: () => applyRestore(plan, { redownload: false }) },
        ...(missing
          ? [{ text: `Restore and download ${missing}`, onPress: () => applyRestore(plan, { redownload: true }) }]
          : []),
      ]
    );
  }

  let free = -1;
  try {
    free = Paths.availableDiskSpace;
  } catch {
    // Not available on this platform.
  }

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.container}>
      <Text style={styles.heading}>Storage</Text>
      <View style={[styles.card, { backgroundColor: colors.card }]}>
        <Row label="Downloaded videos" value={String(count)} />
        <Row label="Space used" value={formatBytes(used)} />
        <Row label="Free on phone" value={formatBytes(free)} last />
      </View>
      <Text style={[styles.hint, { color: colors.muted }]}>
        To free space, long-press a video in the Library and choose Delete. On iPhone, downloaded files are also
        visible in the Files app under “On My iPhone › VidStash”.
      </Text>

      <Text style={styles.heading}>Temporary files</Text>
      <View style={[styles.card, { backgroundColor: colors.card }]}>
        <Row label="Unfinished stream pieces" value={formatBytes(temp)} last />
      </View>
      <Pressable
        onPress={() => {
          const freed = cleanUpFiles();
          setTemp(temporaryFilesSize());
          Alert.alert('Cleaned up', freed > 0 ? `Freed ${formatBytes(freed)}.` : 'Nothing to clean up.');
        }}
        hitSlop={8}>
        <Text style={[styles.action, { color: colors.tint }]}>Clean up leftover files</Text>
      </Pressable>
      <Text style={[styles.hint, { color: colors.muted }]}>
        Pieces of downloads that are still in your queue are kept so they can resume.
      </Text>

      <Text style={styles.heading}>Stream quality</Text>
      <View style={[styles.card, { backgroundColor: colors.card }]}>
        {QUALITY_OPTIONS.map((o, i) => (
          <Pressable key={o.value} onPress={() => setStreamQuality(o.value)}>
            <View
              style={[
                styles.row,
                i < QUALITY_OPTIONS.length - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
              ]}
              lightColor="transparent"
              darkColor="transparent">
              <View lightColor="transparent" darkColor="transparent">
                <Text style={styles.rowLabel}>{o.label}</Text>
                <Text style={[styles.rowHint, { color: colors.muted }]}>{o.hint}</Text>
              </View>
              <Text style={[styles.check, { color: colors.tint }]}>{quality === o.value ? '✓' : ''}</Text>
            </View>
          </Pressable>
        ))}
      </View>
      <Text style={[styles.hint, { color: colors.muted }]}>
        Applies to stream downloads you add from now on. MP4 files come in whatever quality the site offers.
      </Text>

      <Text style={styles.heading}>Autopilot</Text>
      <View style={[styles.card, { backgroundColor: colors.card }]}>
        <Choice
          label="Keep ready in followed shows"
          hint="Episodes after the last one you watched"
          setting="keepAhead"
          options={KEEP_AHEAD_OPTIONS}
          format={(n) => (n ? `${n} ahead` : 'Off')}
        />
        <Choice
          label="Delete watched episodes"
          hint="After you’ve watched them"
          setting="cleanAfterDays"
          options={CLEAN_AFTER_DAYS_OPTIONS}
          format={(n) => (n ? `${n} day${n === 1 ? '' : 's'}` : 'Never')}
        />
        <Choice
          label="Storage limit"
          hint={`Videos use ${formatBytes(used)} now`}
          setting="storageLimitGB"
          options={STORAGE_LIMIT_GB_OPTIONS}
          format={(n) => (n ? `${n} GB` : 'None')}
          last
        />
      </View>
      <Text style={[styles.hint, { color: colors.muted }]}>
        Only watched episodes are ever deleted, and never one played in the last hour. Over the limit, the ones watched longest ago
        go first; if everything left is unwatched, nothing is deleted and no more are downloaded ahead. What you’ve watched is
        remembered, so a deleted episode downloads again already marked.{cleaned ? ` Last cleaned: ${cleaned}.` : ''}
      </Text>

      <Text style={styles.heading}>Player</Text>
      <View style={[styles.card, { backgroundColor: colors.card }]}>
        <View style={styles.row} lightColor="transparent" darkColor="transparent">
          <View style={{ flex: 1 }} lightColor="transparent" darkColor="transparent">
            <Text style={styles.rowLabel}>Open videos sideways</Text>
            <Text style={[styles.rowHint, { color: colors.muted }]}>Full screen in landscape, even with rotation lock on</Text>
          </View>
          <Switch value={startLandscape} onValueChange={setStartLandscape} />
        </View>
      </View>
      <Text style={[styles.hint, { color: colors.muted }]}>
        The rotate button in the player switches between sideways and upright at any time.
      </Text>

      <Text style={styles.heading}>Backup</Text>
      <View style={styles.actions}>
        <Pressable onPress={backUp} hitSlop={8}>
          <Text style={[styles.action, { color: colors.tint }]}>Back up…</Text>
        </Pressable>
        <Pressable onPress={restore} hitSlop={8}>
          <Text style={[styles.action, { color: colors.tint }]}>Restore…</Text>
        </Pressable>
      </View>
      <Text style={[styles.hint, { color: colors.muted }]}>
        Saves what you’ve watched, followed shows, posters, intro lengths and settings, plus the list of downloaded episodes, to a
        file. Save it to Files or iCloud Drive (not “On My iPhone › VidStash”, which is deleted with the app). Videos aren’t in the
        backup; after a reinstall, Restore can download them again.
      </Text>

      <Text style={styles.heading}>Diagnostics</Text>
      <View style={[styles.card, { backgroundColor: colors.card }]}>
        <Row label="Log entries" value={String(logCount)} last />
      </View>
      <View style={styles.actions}>
        <Pressable
          onPress={async () => {
            try {
              await Clipboard.setStringAsync(buildReport());
              Alert.alert('Report copied', 'Paste it into a message to send it.');
            } catch (e) {
              Alert.alert('Couldn’t copy the report', e instanceof Error ? e.message : String(e));
            }
          }}
          hitSlop={8}>
          <Text style={[styles.action, { color: colors.tint }]}>Copy report</Text>
        </Pressable>
        <Pressable onPress={() => Share.share({ message: buildReport() }).catch(() => {})} hitSlop={8}>
          <Text style={[styles.action, { color: colors.tint }]}>Share report</Text>
        </Pressable>
        <Pressable
          onPress={() =>
            Alert.alert('Clear the log?', 'Start fresh before reproducing a problem.', [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Clear',
                style: 'destructive',
                onPress: () => {
                  clearLog();
                  setLogCount(0);
                },
              },
            ])
          }
          hitSlop={8}>
          <Text style={[styles.action, { color: colors.danger }]}>Clear</Text>
        </Pressable>
      </View>
      <Text style={[styles.hint, { color: colors.muted }]}>
        The report lists what the browser found, why links were rejected, and how each download went. It contains the
        web addresses (without their access tokens) and episode names involved, plus the app and phone system
        versions.
      </Text>

      <Text style={styles.heading}>About</Text>
      <View style={[styles.card, { backgroundColor: colors.card }]}>
        <Row label="Version" value={Constants.expoConfig?.version ?? '?'} />
        <Row label="Build" value={BUILD.slice(0, 7)} last={!expiresText} />
        {expiresText ? <Row label="Refresh in SideStore" value={expiresText} last /> : null}
      </View>
    </ScrollView>
  );
}

function Row({ label, value, last }: { label: string; value: string; last?: boolean }) {
  const colors = useColors();
  return (
    <View
      style={[styles.row, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }]}
      lightColor="transparent"
      darkColor="transparent">
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, { color: colors.muted }]}>{value}</Text>
    </View>
  );
}

/** A setting with a few numeric choices, shown as a row of pills. */
function Choice({
  label,
  hint,
  setting,
  options,
  format,
  last,
}: {
  label: string;
  hint: string;
  setting: AutopilotSetting;
  options: readonly number[];
  format: (n: number) => string;
  last?: boolean;
}) {
  const colors = useColors();
  const value = useAutopilot(setting);
  return (
    <View
      style={[styles.choice, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }]}
      lightColor="transparent"
      darkColor="transparent">
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowHint, { color: colors.muted }]}>{hint}</Text>
      <View style={styles.pills} lightColor="transparent" darkColor="transparent">
        {options.map((n) => {
          const on = n === value;
          return (
            <Pressable
              key={n}
              onPress={() => setAutopilot(setting, n)}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              style={[styles.pill, { borderColor: on ? colors.tint : colors.border, backgroundColor: on ? colors.tint : 'transparent' }]}>
              <Text style={[styles.pillText, { color: on ? '#fff' : colors.text }]}>{format(n)}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  choice: { paddingVertical: 12 },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  pill: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 6, minHeight: 32, justifyContent: 'center' },
  pillText: { fontSize: 14, fontWeight: '600' },
  container: { padding: 16 },
  heading: { fontSize: 13, fontWeight: '600', textTransform: 'uppercase', marginTop: 16, marginBottom: 8 },
  card: { borderRadius: 10, paddingHorizontal: 14 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 12 },
  rowLabel: { fontSize: 16 },
  rowValue: { fontSize: 16 },
  rowHint: { fontSize: 13, marginTop: 2 },
  check: { fontSize: 18, fontWeight: '700' },
  action: { fontSize: 16, fontWeight: '600', marginTop: 10 },
  actions: { flexDirection: 'row', gap: 24 },
  hint: { fontSize: 13, marginTop: 8, lineHeight: 18 },
});

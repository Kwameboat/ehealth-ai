import { useEffect, useRef } from 'react';
import { Animated, Easing, Platform, StyleSheet, Text, View } from 'react-native';

const mark = require('../../assets/images/ehealth-mark.png');
const useNative = Platform.OS !== 'web';

/** One heartbeat cycle (ms). The beat, the pulse waves and the ring share it. */
const BEAT_MS = 1100;
const TEAL = '#14B8A6';

/**
 * The app's loader: the eHealth AI heart beating ("lub-dub"), sending out
 * pulse waves on every beat, inside a turning two-colour ring.
 *
 * <LogoLoader />                        — 56 px, centred
 * <LogoLoader size={24} ring={false} /> — small, inline (e.g. "Agyenim is typing…")
 * <LogoLoader label="Loading visits…" />
 */
export default function LogoLoader({ size = 56, ring = true, label, color = '#0052D4', labelColor, style }) {
  const beat = useRef(new Animated.Value(0)).current;
  const spin = useRef(new Animated.Value(0)).current;
  const wave1 = useRef(new Animated.Value(0)).current;
  const wave2 = useRef(new Animated.Value(0)).current;
  const dots = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const t = (v, toValue, duration, easing = Easing.inOut(Easing.quad)) =>
      Animated.timing(v, { toValue, duration, easing, useNativeDriver: useNative });
    const loops = [
      // lub-dub, rest
      Animated.loop(
        Animated.sequence([
          t(beat, 1, 130, Easing.out(Easing.quad)),
          t(beat, 0.3, 110, Easing.in(Easing.quad)),
          t(beat, 0.85, 120, Easing.out(Easing.quad)),
          t(beat, 0, 320),
          Animated.delay(BEAT_MS - 680),
        ])
      ),
      // a pulse wave leaves the heart on the "lub", a second on the "dub"
      Animated.loop(Animated.sequence([t(wave1, 1, BEAT_MS - 100, Easing.out(Easing.cubic)), t(wave1, 0, 0), Animated.delay(100)])),
      Animated.loop(
        Animated.sequence([Animated.delay(240), t(wave2, 1, BEAT_MS - 340, Easing.out(Easing.cubic)), t(wave2, 0, 0), Animated.delay(100)])
      ),
      Animated.loop(t(spin, 1, BEAT_MS, Easing.linear)),
      Animated.loop(Animated.sequence([t(dots, 3, 1500, Easing.linear), t(dots, 0, 0)])),
    ];
    loops.forEach((l) => l.start());
    return () => loops.forEach((l) => l.stop());
  }, [beat, spin, wave1, wave2, dots]);

  const box = ring ? Math.round(size * 1.5) : size;
  const waves = size >= 28; // tiny inline loaders just beat
  const stroke = Math.max(2, Math.round(size / 18));
  const scale = beat.interpolate({ inputRange: [0, 1], outputRange: [1, ring ? 1.18 : 1.14] });
  const glow = beat.interpolate({ inputRange: [0, 1], outputRange: [0.25, 0.6] });
  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const waveStyle = (v, c) => ({
    position: 'absolute',
    width: size,
    height: size,
    borderRadius: size / 2,
    borderWidth: Math.max(1.5, size / 26),
    borderColor: c,
    opacity: v.interpolate({ inputRange: [0, 0.1, 1], outputRange: [0, 0.55, 0] }),
    transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.7, ring ? 1.45 : 1.6] }) }],
  });

  return (
    <View style={[styles.wrap, style]} accessibilityRole="progressbar" accessibilityLabel={label || 'Loading'}>
      <View style={{ width: box, height: box, alignItems: 'center', justifyContent: 'center' }}>
        {/* soft glow that swells with each beat */}
        {waves ? <Animated.View
          style={{
            position: 'absolute',
            width: size * 0.9,
            height: size * 0.9,
            borderRadius: size,
            backgroundColor: `${TEAL}33`,
            opacity: glow,
            transform: [{ scale }],
          }}
        /> : null}
        {waves ? <Animated.View style={waveStyle(wave1, TEAL)} /> : null}
        {waves ? <Animated.View style={waveStyle(wave2, color)} /> : null}
        {ring ? (
          <>
            <View style={[StyleSheet.absoluteFill, { borderRadius: box / 2, borderWidth: stroke, borderColor: `${color}1A` }]} />
            <Animated.View
              style={[
                StyleSheet.absoluteFill,
                {
                  borderRadius: box / 2,
                  borderWidth: stroke,
                  borderColor: 'transparent',
                  borderTopColor: TEAL,
                  borderRightColor: color,
                  transform: [{ rotate }],
                },
              ]}
            />
          </>
        ) : null}
        <Animated.Image source={mark} resizeMode="contain" style={{ width: size, height: size, transform: [{ scale }] }} />
      </View>
      {label ? (
        <View style={styles.labelRow}>
          <Text style={[styles.label, labelColor ? { color: labelColor } : null]}>{label.replace(/[.…]+$/, '')}</Text>
          {[0, 1, 2].map((i) => (
            <Animated.Text
              key={i}
              style={[
                styles.label,
                labelColor ? { color: labelColor } : null,
                { opacity: dots.interpolate({ inputRange: [i, i + 0.5, 3], outputRange: [0.15, 1, 1], extrapolate: 'clamp' }) },
              ]}
            >
              .
            </Animated.Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** Full-screen version, for whole-page loading. */
export function LogoLoaderScreen({ label, background = '#F8FAFC', style }) {
  return (
    <View style={[styles.screen, { backgroundColor: background }, style]}>
      <LogoLoader size={64} label={label} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center' },
  labelRow: { flexDirection: 'row', marginTop: 12, alignItems: 'flex-end' },
  label: { fontSize: 14, color: '#64748B', textAlign: 'center' },
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});

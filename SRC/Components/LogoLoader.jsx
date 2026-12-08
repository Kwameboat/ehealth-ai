import { useEffect, useRef } from 'react';
import { Animated, Easing, Platform, StyleSheet, Text, View } from 'react-native';

const mark = require('../../assets/images/ehealth-mark.png');
const useNative = Platform.OS !== 'web';

/**
 * The app's loader: the eHealth AI heart beating inside a turning ring.
 *
 * <LogoLoader />                     — 56 px, centred
 * <LogoLoader size={24} ring={false} /> — small, inline (e.g. "Agyenim is typing…")
 * <LogoLoader label="Loading visits…" />
 */
export default function LogoLoader({ size = 56, ring = true, label, color = '#0052D4', labelColor, style }) {
  const beat = useRef(new Animated.Value(0)).current;
  const spin = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    // lub-dub, rest: like a heartbeat
    const b = Animated.loop(
      Animated.sequence([
        Animated.timing(beat, { toValue: 1, duration: 140, easing: Easing.out(Easing.quad), useNativeDriver: useNative }),
        Animated.timing(beat, { toValue: 0.35, duration: 120, easing: Easing.in(Easing.quad), useNativeDriver: useNative }),
        Animated.timing(beat, { toValue: 0.8, duration: 130, easing: Easing.out(Easing.quad), useNativeDriver: useNative }),
        Animated.timing(beat, { toValue: 0, duration: 330, easing: Easing.inOut(Easing.quad), useNativeDriver: useNative }),
        Animated.delay(380),
      ])
    );
    const s = Animated.loop(
      Animated.timing(spin, { toValue: 1, duration: 1100, easing: Easing.linear, useNativeDriver: useNative })
    );
    b.start();
    if (ring) s.start();
    return () => {
      b.stop();
      s.stop();
    };
  }, [beat, spin, ring]);

  const box = ring ? Math.round(size * 1.45) : size;
  const scale = beat.interpolate({ inputRange: [0, 1], outputRange: [1, 1.14] });
  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const stroke = Math.max(2, Math.round(size / 18));

  return (
    <View style={[styles.wrap, style]} accessibilityRole="progressbar" accessibilityLabel={label || 'Loading'}>
      <View style={{ width: box, height: box, alignItems: 'center', justifyContent: 'center' }}>
        {ring ? (
          <>
            <View
              style={[
                StyleSheet.absoluteFill,
                { borderRadius: box / 2, borderWidth: stroke, borderColor: `${color}22` },
              ]}
            />
            <Animated.View
              style={[
                StyleSheet.absoluteFill,
                {
                  borderRadius: box / 2,
                  borderWidth: stroke,
                  borderColor: 'transparent',
                  borderTopColor: color,
                  borderRightColor: `${color}88`,
                  transform: [{ rotate }],
                },
              ]}
            />
          </>
        ) : null}
        <Animated.Image
          source={mark}
          resizeMode="contain"
          style={{ width: size, height: size, transform: [{ scale }] }}
        />
      </View>
      {label ? <Text style={[styles.label, labelColor ? { color: labelColor } : null]}>{label}</Text> : null}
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
  label: { marginTop: 12, fontSize: 14, color: '#64748B', textAlign: 'center' },
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});


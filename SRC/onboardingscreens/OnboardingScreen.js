import AsyncStorage from '@react-native-async-storage/async-storage';
import { LinearGradient } from 'expo-linear-gradient';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Image,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ThemeToggleButton from '../Components/ThemeToggleButton';
import { useMedTheme } from '../hooks/useMedTheme';
import { CareIllustration, ChatIllustration, TrackIllustration } from './OnboardingIllustrations';

const mark = require('../../assets/images/ehealth-mark.png');

const SLIDES = [
  {
    id: 'chat',
    eyebrow: 'AI HEALTH ASSISTANT',
    title: 'Talk about your health,\nanytime',
    subtitle: 'Ask about symptoms, medicines or lab results and get clear, friendly answers in seconds.',
    Illustration: ChatIllustration,
    tint: { light: ['#EFF6FF', '#DBEAFE'], dark: ['rgba(37,99,235,0.18)', 'rgba(37,99,235,0.06)'] },
    accent: '#2563EB',
  },
  {
    id: 'care',
    eyebrow: 'CARE NEAR YOU',
    title: 'Find care fast,\nor get a nurse at home',
    subtitle: 'See nearby pharmacies, labs and hospitals, and book a trusted health worker to visit you.',
    Illustration: CareIllustration,
    tint: { light: ['#ECFDF5', '#D1FAE5'], dark: ['rgba(16,185,129,0.18)', 'rgba(16,185,129,0.05)'] },
    accent: '#059669',
  },
  {
    id: 'track',
    eyebrow: 'STAY ON TRACK',
    title: 'Keep your health\nin one place',
    subtitle: 'Log blood pressure, set medicine reminders and keep your family’s health records together.',
    Illustration: TrackIllustration,
    tint: { light: ['#F5F3FF', '#EDE9FE'], dark: ['rgba(139,92,246,0.2)', 'rgba(139,92,246,0.05)'] },
    accent: '#7C3AED',
  },
];

/** Shrinks an illustration to fit the space it gets, so small phones never clip it. */
function FitToBox({ children }) {
  const [box, setBox] = useState(null);
  const [natural, setNatural] = useState(null);
  const scale = box && natural ? Math.min(1, (box.height - 8) / natural.height, (box.width - 8) / natural.width) : 1;
  return (
    <View style={styles.fitBox} onLayout={(e) => setBox(e.nativeEvent.layout)}>
      <View
        style={{ transform: [{ scale }], opacity: box && natural ? 1 : 0 }}
        onLayout={(e) => {
          const { width, height } = e.nativeEvent.layout;
          if (!natural || Math.abs(natural.height - height) > 1 || Math.abs(natural.width - width) > 1) setNatural({ width, height });
        }}
      >
        {children}
      </View>
    </View>
  );
}

export default function OnboardingScreen({ navigation }) {
  const med = useMedTheme();
  const dark = med.isDarkMode;
  const themed = useMemo(() => createThemed(med), [dark]);
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [index, setIndex] = useState(0);
  const [listHeight, setListHeight] = useState(0);
  const listRef = useRef(null);

  const pad = width < 360 ? 16 : 20;
  const contentWidth = Math.min(width, 480);
  const illoWidth = Math.min(contentWidth - pad * 2 - 40, 330);
  const compact = height < 700;
  const slide = SLIDES[index];
  const isLast = index === SLIDES.length - 1;

  // Keep the current slide in view when the window is resized (web / tablets).
  useEffect(() => {
    listRef.current?.scrollToOffset({ offset: index * width, animated: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width]);

  const goTo = useCallback(
    (i) => {
      const next = Math.max(0, Math.min(i, SLIDES.length - 1));
      setIndex(next);
      listRef.current?.scrollToOffset({ offset: next * width, animated: true });
    },
    [width]
  );

  const finish = useCallback(
    async (mode) => {
      await AsyncStorage.setItem('hasSeenOnboarding', 'true');
      const { isBackendConfigured } = await import('../services/authApi');
      const route = isBackendConfigured() ? { name: 'Auth', params: { mode } } : { name: 'MedicalHome' };
      navigation.reset({ index: 0, routes: [route] });
    },
    [navigation]
  );

  const onScroll = (e) => {
    const i = Math.round(e.nativeEvent.contentOffset.x / Math.max(width, 1));
    if (i !== index && i >= 0 && i < SLIDES.length) setIndex(i);
  };

  const renderSlide = ({ item }) => {
    const { Illustration } = item;
    return (
      <View style={{ width, height: listHeight || undefined, alignItems: 'center' }}>
        <View style={[styles.slide, { width: contentWidth, paddingHorizontal: pad }]}>
          <LinearGradient colors={dark ? item.tint.dark : item.tint.light} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.hero}>
            <View style={[styles.blob, { backgroundColor: item.accent, top: -40, right: -30 }]} />
            <View style={[styles.blob, { backgroundColor: item.accent, bottom: -50, left: -40, width: 140, height: 140 }]} />
            <FitToBox>
              <Illustration dark={dark} width={illoWidth} />
            </FitToBox>
          </LinearGradient>

          <View style={[styles.copy, compact && { paddingTop: 18 }]}>
            <Text style={[styles.eyebrow, { color: item.accent }]}>{item.eyebrow}</Text>
            <Text style={[themed.title, compact && { fontSize: 24, lineHeight: 30 }]}>{item.title}</Text>
            <Text style={[themed.subtitle, compact && { fontSize: 14, lineHeight: 21 }]}>{item.subtitle}</Text>
          </View>
        </View>
      </View>
    );
  };

  return (
    <View style={[themed.container, { paddingTop: insets.top }]}>
      <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} backgroundColor={med.bg} />

      <View style={[styles.topBar, { width: contentWidth, paddingHorizontal: pad }]}>
        <View style={styles.brand}>
          <Image source={mark} style={styles.brandMark} resizeMode="contain" accessibilityIgnoresInvertColors />
          <Text style={themed.brandText}>
            eHealth <Text style={{ color: med.primary }}>AI</Text>
          </Text>
        </View>
        <View style={styles.topActions}>
          <ThemeToggleButton compact />
          {!isLast ? (
            <Pressable onPress={() => finish('register')} hitSlop={10} accessibilityRole="button" accessibilityLabel="Skip introduction">
              {({ pressed }) => <Text style={[themed.skip, pressed && { opacity: 0.6 }]}>Skip</Text>}
            </Pressable>
          ) : null}
        </View>
      </View>

      <FlatList
        ref={listRef}
        data={SLIDES}
        keyExtractor={(s) => s.id}
        renderItem={renderSlide}
        horizontal
        pagingEnabled
        bounces={false}
        showsHorizontalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={32}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        style={styles.list}
        onLayout={(e) => setListHeight(e.nativeEvent.layout.height)}
        contentContainerStyle={{ alignItems: 'stretch' }}
      />

      <View style={[styles.footer, { width: contentWidth, paddingHorizontal: pad, paddingBottom: Math.max(insets.bottom, 16) + (Platform.OS === 'web' ? 4 : 0) }]}>
        <View style={styles.dots}>
          {SLIDES.map((s, i) => (
            <Pressable key={s.id} onPress={() => goTo(i)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Go to slide ${i + 1} of ${SLIDES.length}`}>
              <View style={[styles.dot, i === index ? [styles.dotActive, { backgroundColor: slide.accent }] : themed.dotIdle]} />
            </Pressable>
          ))}
        </View>

        <Pressable
          onPress={() => (isLast ? finish('register') : goTo(index + 1))}
          style={({ pressed }) => [styles.primary, { backgroundColor: med.primary }, pressed && { opacity: 0.9, transform: [{ scale: 0.99 }] }]}
          accessibilityRole="button"
          accessibilityLabel={isLast ? 'Create a free account' : 'Next'}
        >
          <Text style={styles.primaryText}>{isLast ? 'Get started — it’s free' : 'Continue'}</Text>
        </Pressable>

        <Pressable onPress={() => finish('login')} hitSlop={6} style={styles.secondary} accessibilityRole="button">
          {({ pressed }) => (
            <Text style={[themed.secondaryText, pressed && { opacity: 0.6 }]}>
              Already have an account? <Text style={{ color: med.primary, fontWeight: '700' }}>Sign in</Text>
            </Text>
          )}
        </Pressable>

        <Text style={themed.disclaimer}>AI assistant, not a doctor · Emergency? Call 112</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  topBar: { alignSelf: 'center', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 10, paddingBottom: 6 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  brandMark: { width: 30, height: 30 },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  list: { flex: 1 },
  slide: { flex: 1, paddingTop: 8 },
  hero: { flex: 1, borderRadius: 28, overflow: 'hidden', minHeight: 220, justifyContent: 'center' },
  blob: { position: 'absolute', width: 180, height: 180, borderRadius: 90, opacity: 0.08 },
  fitBox: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 12 },
  copy: { paddingTop: 24, paddingBottom: 4, paddingHorizontal: 4 },
  eyebrow: { fontSize: 12, fontWeight: '800', letterSpacing: 1.2, marginBottom: 8 },
  footer: { alignSelf: 'center', paddingTop: 12 },
  dots: { flexDirection: 'row', gap: 8, marginBottom: 16, paddingHorizontal: 4 },
  dot: { height: 8, borderRadius: 4, width: 8 },
  dotActive: { width: 28 },
  primary: { height: 54, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  secondary: { alignItems: 'center', paddingVertical: 12 },
});

const createThemed = (med) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: med.bg, alignItems: 'stretch' },
    brandText: { fontSize: 18, fontWeight: '800', color: med.text, letterSpacing: -0.3 },
    skip: { fontSize: 15, fontWeight: '600', color: med.textMuted },
    title: { fontSize: 28, lineHeight: 34, fontWeight: '800', color: med.text, letterSpacing: -0.5 },
    subtitle: { fontSize: 15, lineHeight: 23, color: med.textMuted, marginTop: 10 },
    dotIdle: { backgroundColor: med.isDarkMode ? 'rgba(148,163,184,0.35)' : '#CBD5E1' },
    secondaryText: { fontSize: 14, color: med.textMuted },
    disclaimer: { fontSize: 11, color: med.textDim, textAlign: 'center', marginTop: 2 },
  });

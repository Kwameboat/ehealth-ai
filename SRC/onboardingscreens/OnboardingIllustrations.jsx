import { MaterialCommunityIcons } from '@expo/vector-icons';
import React from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';

const mark = require('../../assets/images/ehealth-mark.png');

/** Palette shared by the three hero illustrations. */
function palette(dark) {
  return {
    card: dark ? '#152033' : '#FFFFFF',
    border: dark ? 'rgba(148,163,184,0.16)' : 'rgba(15,23,42,0.06)',
    text: dark ? '#F1F5F9' : '#0F172A',
    muted: dark ? '#94A3B8' : '#64748B',
    soft: dark ? 'rgba(255,255,255,0.06)' : '#F1F5F9',
    shadow: dark
      ? {}
      : { shadowColor: '#0F172A', shadowOpacity: 0.08, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 4 },
  };
}

function Card({ c, style, children }) {
  return <View style={[s.card, { backgroundColor: c.card, borderColor: c.border }, c.shadow, style]}>{children}</View>;
}

function Chip({ c, icon, color, label, style }) {
  return (
    <View style={[s.chip, { backgroundColor: c.card, borderColor: c.border }, c.shadow, style]}>
      <MaterialCommunityIcons name={icon} size={14} color={color} />
      <Text style={[s.chipText, { color: c.text }]}>{label}</Text>
    </View>
  );
}

/** 1 — Talk to the AI like a friendly nurse. */
export function ChatIllustration({ dark, width = 320 }) {
  const c = palette(dark);
  return (
    <View style={[s.stage, { width }]}>
      <Card c={c} style={{ width: '100%', padding: 14 }}>
        <View style={s.chatHeader}>
          <View style={[s.avatar, { backgroundColor: c.soft }]}>
            <Image source={mark} style={{ width: 22, height: 22 }} resizeMode="contain" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[s.chatName, { color: c.text }]}>Agyenim</Text>
            <View style={s.onlineRow}>
              <View style={s.onlineDot} />
              <Text style={[s.small, { color: c.muted }]}>Online · replies in seconds</Text>
            </View>
          </View>
        </View>

        <View style={[s.bubbleUser]}>
          <Text style={s.bubbleUserText}>I've had a headache and fever since yesterday</Text>
        </View>
        <View style={[s.bubbleAi, { backgroundColor: c.soft }]}>
          <Text style={[s.bubbleAiText, { color: c.text }]}>
            Sorry you're feeling unwell. How high is the fever, and are you having any chills or body pains?
          </Text>
        </View>
        <View style={[s.typing, { backgroundColor: c.soft }]}>
          {[0.9, 0.6, 0.35].map((o, i) => (
            <View key={i} style={[s.typingDot, { opacity: o, backgroundColor: c.muted }]} />
          ))}
        </View>
      </Card>
      <Chip c={c} icon="clock-outline" color="#0EA5E9" label="Available 24/7" style={{ position: 'absolute', top: -14, right: 8 }} />
      <Chip c={c} icon="paperclip" color="#8B5CF6" label="Send a photo or PDF" style={{ position: 'absolute', bottom: -14, left: 8 }} />
    </View>
  );
}

/** 2 — Find care nearby or get a nurse at home. */
export function CareIllustration({ dark, width = 320 }) {
  const c = palette(dark);
  const places = [
    { icon: 'pill', color: '#10B981', name: 'Madina Pharmacy', meta: '350 m · Open now' },
    { icon: 'hospital-building', color: '#EF4444', name: 'Ridge Hospital', meta: '2.4 km · Emergency' },
  ];
  return (
    <View style={[s.stage, { width }]}>
      <Card c={c} style={{ width: '100%', padding: 14 }}>
        <View style={s.rowBetween}>
          <Text style={[s.cardTitle, { color: c.text }]}>Near you</Text>
          <View style={[s.pill, { backgroundColor: c.soft }]}>
            <MaterialCommunityIcons name="crosshairs-gps" size={12} color="#0052D4" />
            <Text style={[s.small, { color: c.muted, marginLeft: 4 }]}>Accra</Text>
          </View>
        </View>
        {places.map((p) => (
          <View key={p.name} style={[s.place, { borderColor: c.border }]}>
            <View style={[s.placeIcon, { backgroundColor: `${p.color}1F` }]}>
              <MaterialCommunityIcons name={p.icon} size={18} color={p.color} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[s.placeName, { color: c.text }]}>{p.name}</Text>
              <Text style={[s.small, { color: c.muted }]}>{p.meta}</Text>
            </View>
            <MaterialCommunityIcons name="directions" size={20} color="#0052D4" />
          </View>
        ))}
      </Card>

      <Card c={c} style={[s.visit]}>
        <View style={[s.placeIcon, { backgroundColor: 'rgba(14,165,233,0.14)' }]}>
          <MaterialCommunityIcons name="home-heart" size={18} color="#0EA5E9" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[s.placeName, { color: c.text }]}>Nurse home visit</Text>
          <Text style={[s.small, { color: c.muted }]}>Sat · 9 am – 12 pm</Text>
        </View>
        <View style={s.confirmed}>
          <MaterialCommunityIcons name="check" size={12} color="#fff" />
          <Text style={s.confirmedText}>Booked</Text>
        </View>
      </Card>
    </View>
  );
}

/** 3 — Track BP, reminders and lab results. */
export function TrackIllustration({ dark, width = 320 }) {
  const c = palette(dark);
  const bars = [0.55, 0.7, 0.5, 0.62, 0.48, 0.58, 0.45];
  return (
    <View style={[s.stage, { width }]}>
      <Card c={c} style={{ width: '100%', padding: 14 }}>
        <View style={s.rowBetween}>
          <View>
            <Text style={[s.small, { color: c.muted }]}>Blood pressure</Text>
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', marginTop: 2 }}>
              <Text style={[s.bigNum, { color: c.text }]}>118/76</Text>
              <Text style={[s.small, { color: c.muted, marginBottom: 5, marginLeft: 4 }]}>mmHg</Text>
            </View>
          </View>
          <View style={s.normal}>
            <Text style={s.normalText}>Normal</Text>
          </View>
        </View>
        <View style={s.bars}>
          {bars.map((h, i) => (
            <View key={i} style={{ flex: 1, alignItems: 'center' }}>
              <View style={[s.bar, { height: 54 * h, backgroundColor: i === bars.length - 1 ? '#0052D4' : dark ? 'rgba(96,165,250,0.35)' : '#BFDBFE' }]} />
              <Text style={[s.tiny, { color: c.muted }]}>{['M', 'T', 'W', 'T', 'F', 'S', 'S'][i]}</Text>
            </View>
          ))}
        </View>
      </Card>

      <View style={s.twoUp}>
        <Card c={c} style={s.mini}>
          <MaterialCommunityIcons name="bell-ring-outline" size={18} color="#F59E0B" />
          <Text style={[s.placeName, { color: c.text, marginTop: 6 }]}>Amlodipine</Text>
          <Text style={[s.small, { color: c.muted }]}>Today · 8:00 PM</Text>
        </Card>
        <Card c={c} style={s.mini}>
          <MaterialCommunityIcons name="file-document-outline" size={18} color="#8B5CF6" />
          <Text style={[s.placeName, { color: c.text, marginTop: 6 }]}>Lab results</Text>
          <Text style={[s.small, { color: c.muted }]}>Explained simply</Text>
        </Card>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  stage: { alignSelf: 'center', paddingVertical: 14 },
  card: { borderRadius: 20, borderWidth: 1 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  chipText: { fontSize: 12, fontWeight: '600' },
  chatHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 },
  avatar: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  chatName: { fontSize: 14, fontWeight: '700' },
  onlineRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 },
  onlineDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#22C55E' },
  small: { fontSize: 12 },
  tiny: { fontSize: 10, marginTop: 4 },
  bubbleUser: {
    alignSelf: 'flex-end',
    backgroundColor: '#0052D4',
    borderRadius: 16,
    borderBottomRightRadius: 4,
    paddingHorizontal: 12,
    paddingVertical: 9,
    maxWidth: '82%',
    marginBottom: 8,
  },
  bubbleUserText: { color: '#fff', fontSize: 13, lineHeight: 18 },
  bubbleAi: { alignSelf: 'flex-start', borderRadius: 16, borderBottomLeftRadius: 4, paddingHorizontal: 12, paddingVertical: 9, maxWidth: '88%', marginBottom: 8 },
  bubbleAiText: { fontSize: 13, lineHeight: 18 },
  typing: { alignSelf: 'flex-start', flexDirection: 'row', gap: 4, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 14 },
  typingDot: { width: 6, height: 6, borderRadius: 3 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  cardTitle: { fontSize: 15, fontWeight: '700' },
  pill: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999 },
  place: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 12, marginTop: 12, borderTopWidth: 1 },
  placeIcon: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  placeName: { fontSize: 13, fontWeight: '700' },
  visit: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, marginTop: 12, marginLeft: 24, marginRight: -6 },
  confirmed: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: '#16A34A', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999 },
  confirmedText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  bigNum: { fontSize: 26, fontWeight: '800', letterSpacing: -0.5 },
  normal: { backgroundColor: 'rgba(34,197,94,0.15)', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  normalText: { color: '#16A34A', fontSize: 12, fontWeight: '700' },
  bars: { flexDirection: 'row', alignItems: 'flex-end', height: 76, marginTop: 12 },
  bar: { width: 14, borderRadius: 6 },
  twoUp: { flexDirection: 'row', gap: 12, marginTop: 12 },
  mini: { flex: 1, padding: 12 },
});

import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import ScreenHeaderBar from '../Components/ScreenHeaderBar';
import { useMedTheme } from '../hooks/useMedTheme';
import { useAuth } from '../Context/AuthContext';
import {
  kickVerify,
  startWatching,
  stopWatching,
  subscribePaymentDropped,
  subscribePaymentVerified,
} from '../services/pendingPaymentAutoVerify';
import {
  clearPendingPayment,
  fetchPointPackages,
  getPendingPaymentReference,
  initializePayment,
} from '../services/paymentsApi';
import LogoLoader from '../Components/LogoLoader';

function formatMoney(amountMinor, currency = 'GHS', amountDisplay) {
  if (amountDisplay) return amountDisplay;
  const amount = amountMinor / 100;
  if (currency === 'GHS') return `GHC ${amount.toLocaleString('en-GH', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
  if (currency === 'NGN') return `₦${amount.toLocaleString('en-NG', { minimumFractionDigits: 0 })}`;
  return `${currency} ${amount.toFixed(2)}`;
}

const BuyPointsScreen = () => {
  const navigation = useNavigation();
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const { user, updatePointsBalance, refreshUser } = useAuth();
  const [packages, setPackages] = useState([]);
  const [paystackEnabled, setPaystackEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [pendingRef, setPendingRef] = useState(null);
  const [autoVerifying, setAutoVerifying] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchPointPackages();
      setPackages(data.packages || []);
      setPaystackEnabled(!!data.paystackEnabled);
      const ref = await getPendingPaymentReference();
      setPendingRef(ref);
      if (ref) {
        setAutoVerifying(true);
        startWatching();
      }
    } catch (e) {
      Alert.alert('Error', e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    return subscribePaymentVerified(async (result) => {
      setPendingRef(null);
      setAutoVerifying(false);
      setBusy(false);
      updatePointsBalance(result.balance);
      await refreshUser();
    });
  }, [refreshUser, updatePointsBalance]);

  // The waiting payment can never complete (failed, or Paystack does not know it): let them buy again.
  useEffect(() => {
    return subscribePaymentDropped(() => {
      setPendingRef(null);
      setAutoVerifying(false);
      setBusy(false);
    });
  }, []);

  const cancelPending = async () => {
    stopWatching();
    await clearPendingPayment();
    setPendingRef(null);
    setAutoVerifying(false);
  };

  useFocusEffect(
    useCallback(() => {
      if (!pendingRef) return undefined;
      setAutoVerifying(true);
      startWatching();
      kickVerify();
      return undefined;
    }, [pendingRef])
  );

  const handleBuy = async (packageId) => {
    setBusy(true);
    try {
      const { authorizationUrl, reference, points } = await initializePayment(packageId);
      setPendingRef(reference);
      setAutoVerifying(true);
      stopWatching();
      startWatching();

      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        // Same tab: a new tab opened after waiting for the server is often blocked as a pop-up.
        // Paystack sends them back to /payment/callback.html, which adds the points.
        window.location.assign(authorizationUrl);
        return;
      }
      await Linking.openURL(authorizationUrl);

      Alert.alert(
        'Complete payment on Paystack',
        `When payment succeeds, ${points} points will be added to your balance automatically — no extra steps needed.`,
        [{ text: 'OK' }]
      );
    } catch (e) {
      Alert.alert('Payment', e.message);
      setAutoVerifying(false);
    } finally {
      setBusy(false);
    }
  };

  const handleRetryVerify = async () => {
    setBusy(true);
    setAutoVerifying(true);
    startWatching();
    const ok = await kickVerify();
    if (!ok) {
      Alert.alert(
        'Still processing',
        'If you already paid, wait a few seconds or check that Paystack shows success. We will keep checking automatically.'
      );
    }
    setBusy(false);
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeaderBar title="Points" />
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.inner}>
        <View style={styles.balanceCard}>
          <View style={styles.balanceIcon}>
            <MaterialCommunityIcons name="star-circle" size={30} color="#F59E0B" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.balanceLabel}>Your balance</Text>
            <Text style={styles.balanceValue}>{user?.pointsBalance ?? 0} points</Text>
          </View>
          <TouchableOpacity onPress={() => navigation.navigate('PointsHistory')}>
            <Text style={styles.historyLink}>History</Text>
          </TouchableOpacity>
        </View>
        <Text style={styles.explain}>AI features use a few points each. Top up any time with MoMo or card.</Text>

        {loading ? (
          <LogoLoader size={36} style={{ marginTop: 40 }} />
        ) : !paystackEnabled ? (
          <View style={styles.notice}>
            <MaterialCommunityIcons name="information-outline" size={20} color={med.textMuted} />
            <Text style={styles.hint}>Buying points online isn't available right now. Please try again later.</Text>
          </View>
        ) : (
          <>
            <Text style={styles.sectionTitle}>Buy more points</Text>
            {packages.map((pkg) => (
              <TouchableOpacity
                key={pkg.id}
                style={styles.packageCard}
                onPress={() => handleBuy(pkg.id)}
                disabled={busy}
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.pkgName}>{pkg.name}</Text>
                  {pkg.description ? <Text style={styles.pkgDesc}>{pkg.description}</Text> : null}
                  <Text style={styles.pkgPoints}>{pkg.points} points</Text>
                </View>
                <View style={styles.pricePill}>
                  <Text style={styles.pkgPrice}>{formatMoney(pkg.amountMinor, pkg.currency, pkg.amountDisplay)}</Text>
                </View>
              </TouchableOpacity>
            ))}

            {pendingRef && autoVerifying && (
              <View style={styles.pendingBox}>
                <LogoLoader size={36} style={{ marginBottom: 12 }} />
                <Text style={styles.pendingTitle}>Waiting for your payment…</Text>
                <Text style={styles.pendingHint}>
                  When you finish paying on Paystack, your points are added automatically, usually within a few seconds.
                </Text>
                <TouchableOpacity style={styles.retryBtn} onPress={handleRetryVerify} disabled={busy}>
                  <Text style={styles.retryBtnText}>I have paid: check again</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.cancelBtn} onPress={cancelPending} disabled={busy}>
                  <Text style={styles.cancelBtnText}>I didn't pay: cancel this payment</Text>
                </TouchableOpacity>
              </View>
            )}
          </>
        )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
};

const createStyles = (med) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: med.bg },
    scroll: { padding: 16, paddingTop: 20, paddingBottom: 48 },
    inner: { width: '100%', maxWidth: 560, alignSelf: 'center' },
    balanceCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 14,
      backgroundColor: med.card,
      borderRadius: 18,
      padding: 18,
      borderWidth: 1,
      borderColor: med.cardBorder,
    },
    balanceIcon: {
      width: 52,
      height: 52,
      borderRadius: 16,
      backgroundColor: 'rgba(245, 158, 11, 0.12)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    balanceLabel: { color: med.textMuted, fontSize: 13 },
    balanceValue: { color: med.text, fontSize: 26, fontWeight: '800', marginTop: 2 },
    historyLink: { color: med.primary, fontWeight: '700' },
    explain: { color: med.textMuted, fontSize: 13, lineHeight: 19, marginTop: 12, marginBottom: 24 },
    sectionTitle: { color: med.text, fontSize: 17, fontWeight: '700', marginBottom: 12 },
    packageCard: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: 12,
      backgroundColor: med.card,
      borderRadius: 16,
      padding: 16,
      marginBottom: 12,
      borderWidth: 1,
      borderColor: med.cardBorder,
    },
    pkgName: { color: med.text, fontWeight: '700', fontSize: 16 },
    pkgDesc: { color: med.textMuted, fontSize: 12, marginTop: 4 },
    pkgPoints: { color: '#10B981', fontWeight: '700', marginTop: 6, fontSize: 14 },
    pricePill: { backgroundColor: med.primary, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 14 },
    pkgPrice: { color: '#fff', fontWeight: '800', fontSize: 15 },
    pendingBox: {
      marginTop: 12,
      padding: 18,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: 'rgba(16, 185, 129, 0.35)',
      backgroundColor: 'rgba(16, 185, 129, 0.08)',
      alignItems: 'center',
    },
    pendingTitle: { color: med.text, fontWeight: '700', marginBottom: 8, textAlign: 'center' },
    pendingHint: { color: med.textMuted, fontSize: 13, lineHeight: 20, textAlign: 'center' },
    retryBtn: { marginTop: 16, paddingVertical: 8 },
    retryBtnText: { color: med.primary, fontWeight: '600', fontSize: 13 },
    cancelBtn: { marginTop: 4, paddingVertical: 8 },
    cancelBtnText: { color: med.textMuted, fontWeight: '600', fontSize: 13 },
    notice: {
      flexDirection: 'row',
      gap: 10,
      alignItems: 'flex-start',
      padding: 16,
      borderRadius: 14,
      backgroundColor: med.card,
      borderWidth: 1,
      borderColor: med.cardBorder,
    },
    hint: { flex: 1, color: med.textMuted, lineHeight: 20 },
  });

export default BuyPointsScreen;

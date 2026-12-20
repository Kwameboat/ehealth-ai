import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  deleteMe,
  saveConsent,
  fetchMe,
  isBackendConfigured,
  loginUser,
  refreshDeviceKey,
  registerUser,
  resetPasswordOnDevice,
  resetPasswordWithCode,
  updateMe,
} from '../services/authApi';
import { rememberDeviceKey } from '../services/deviceResetKeys';
import { clearSession, getStoredToken, getStoredUser, saveSession } from '../services/authStorage';
import {
  resumeWatchingIfPending,
  stopWatching,
  subscribePaymentVerified,
} from '../services/pendingPaymentAutoVerify';
import { setPointsBalanceHandler } from '../services/pointsBridge';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(true);
  const [pointsEnabled, setPointsEnabled] = useState(true);

  const backendRequired = isBackendConfigured();

  const hydrate = useCallback(async () => {
    if (!backendRequired) {
      setLoading(false);
      return;
    }
    try {
      const storedToken = await getStoredToken();
      const storedUser = await getStoredUser();
      if (!storedToken) {
        setLoading(false);
        return;
      }
      setToken(storedToken);
      setUser(storedUser);
      const me = await fetchMe();
      setUser(me.user);
      setPointsEnabled(me.pointsEnabled !== false);
      // Keep this phone remembered for "Forgot password?" (in the background).
      refreshDeviceKey()
        .then((r) => rememberDeviceKey(r?.deviceKey))
        .catch(() => {});
    } catch {
      await clearSession();
      setToken(null);
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, [backendRequired]);

  useEffect(() => {
    hydrate();
  }, [hydrate]);

  useEffect(() => {
    setPointsBalanceHandler((balance) => {
      setUser((prev) => (prev ? { ...prev, pointsBalance: balance } : prev));
    });
    return () => setPointsBalanceHandler(null);
  }, []);

  useEffect(() => {
    if (!token) {
      stopWatching();
      return undefined;
    }

    resumeWatchingIfPending();

    const unsub = subscribePaymentVerified(async (result) => {
      setUser((prev) => (prev ? { ...prev, pointsBalance: result.balance } : prev));
      try {
        const me = await fetchMe();
        setUser(me.user);
        if (token) await saveSession(token, me.user);
      } catch {
        /* balance already updated from verify response */
      }
      Alert.alert(
        'Payment successful',
        `+${result.pointsAdded} points added. Your balance is now ${result.balance} points.`
      );
    });

    return () => unsub();
  }, [token]);

  const applySession = async (sessionToken, sessionUser, deviceKey) => {
    if (deviceKey) await rememberDeviceKey(deviceKey);
    await saveSession(sessionToken, sessionUser);
    setToken(sessionToken);
    setUser(sessionUser);
  };

  const login = async (email, password) => {
    const data = await loginUser({ email, password });
    await applySession(data.token, data.user, data.deviceKey);
    setPointsEnabled(true);
    return data.user;
  };

  const register = async (email, password, fullName, phone) => {
    const data = await registerUser({ email, password, fullName, phone });
    await applySession(data.token, data.user, data.deviceKey);
    setPointsEnabled(true);
    return data.user;
  };

  /** Forgot password: the code from SMS (or from support) and a new password; signs in. */
  const resetPassword = async (identifier, code, newPassword) => {
    const data = await resetPasswordWithCode({ identifier, code, newPassword });
    await applySession(data.token, data.user, data.deviceKey);
    setPointsEnabled(true);
    return data.user;
  };

  /** Forgot password on a remembered phone: a new password with no code; signs in. */
  const resetPasswordHere = async (identifier, newPassword) => {
    const data = await resetPasswordOnDevice({ identifier, newPassword });
    await applySession(data.token, data.user, data.deviceKey);
    setPointsEnabled(true);
    return data.user;
  };

  const logout = async () => {
    // Stop this person's alerts on this device (don't wait long if offline).
    await Promise.race([
      require('../services/pushRegistration').forgetThisDevice().catch(() => {}),
      new Promise((r) => setTimeout(r, 2500)),
    ]);
    await clearSession();
    setToken(null);
    setUser(null);
  };

  const refreshUser = async () => {
    if (!token) return;
    const me = await fetchMe();
    setUser(me.user);
    setPointsEnabled(me.pointsEnabled !== false);
    await saveSession(token, me.user);
  };

  const updatePointsBalance = (balance) => {
    if (balance == null) return;
    setUser((prev) => (prev ? { ...prev, pointsBalance: balance } : prev));
  };

  const updateProfile = async (fields) => {
    const data = await updateMe(fields);
    if (data.deviceKey) await rememberDeviceKey(data.deviceKey);
    // A password change signs out other phones and sends this one a fresh token.
    const nextToken = data.token || token;
    if (data.token) setToken(data.token);
    setUser(data.user);
    if (nextToken) await saveSession(nextToken, data.user);
    return data.user;
  };

  /** Patient agrees to the privacy notice (and optional choices). */
  const acceptConsent = async (optional, source) => {
    await saveConsent({ accepted: true, optional, source });
    const me = await fetchMe();
    setUser(me.user);
    if (token) await saveSession(token, me.user);
    return me.user;
  };

  const deleteAccount = async (password) => {
    await deleteMe({ password });
    // Chats and drafts live only on this device: remove them too.
    try {
      await AsyncStorage.multiRemove(['@ehealth_smart_chat_v2', '@ehealth_recent_chats_v1', 'ehealth_pending_payment_ref']);
    } catch {
      /* ignore */
    }
    await clearSession();
    setToken(null);
    setUser(null);
  };

  const value = useMemo(
    () => ({
      user,
      token,
      loading,
      backendRequired,
      isAuthenticated: !!token && !!user,
      pointsEnabled,
      login,
      register,
      resetPassword,
      resetPasswordHere,
      logout,
      refreshUser,
      updateProfile,
      deleteAccount,
      acceptConsent,
      updatePointsBalance,
    }),
    [user, token, loading, backendRequired, pointsEnabled]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

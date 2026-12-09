import React, { createContext, useContext, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as signalR from '@microsoft/signalr';
import { apiFetch, getApiBase, getSessionEmail, setSessionEmail } from './api';
import {
  acquireEntraAccessToken,
  getActiveEntraAccount,
  isEntraMode,
  loginWithEntraPopup,
  logoutEntra,
} from './msal';
import type { NotificationItem, UserProfile } from '../types/api';

interface AuthContextValue {
  user: UserProfile | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  loginWithEmail: (email: string) => Promise<UserProfile>;
  loginWithMicrosoft: () => Promise<UserProfile>;
  signUp: (fullName: string, email: string, preferredCampusId: string | null) => Promise<UserProfile>;
  logout: () => void;
  latestToast: NotificationItem | null;
  dismissToast: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const entra = isEntraMode();
  const [sessionKey, setSessionKey] = useState<string | null>(entra ? null : getSessionEmail());
  const [latestToast, setLatestToast] = useState<NotificationItem | null>(null);

  useEffect(() => {
    if (!entra) return;
    getActiveEntraAccount().then((acct) => {
      if (acct?.username) setSessionKey(acct.username.toLowerCase());
    });
  }, [entra]);

  const meQuery = useQuery({
    queryKey: ['auth-me', sessionKey],
    queryFn: () => apiFetch<UserProfile>('/api/v1/auth/me'),
    enabled: !!sessionKey,
    retry: false,
  });

  useEffect(() => {
    if (!meQuery.data || !sessionKey) return;

    const hubUrl = entra
      ? `${getApiBase()}/hubs/notifications`
      : `${getApiBase()}/hubs/notifications?access_token=${encodeURIComponent(sessionKey)}`;

    const connection = new signalR.HubConnectionBuilder()
      .withUrl(
        hubUrl,
        entra
          ? { accessTokenFactory: async () => (await acquireEntraAccessToken()) ?? '' }
          : {},
      )
      .withAutomaticReconnect()
      .configureLogging(signalR.LogLevel.Warning)
      .build();

    connection.on('ReceiveNotification', (notification: NotificationItem) => {
      setLatestToast(notification);
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    });

    connection.start().catch(() => {});

    return () => {
      connection.stop().catch(() => {});
    };
  }, [meQuery.data?.id, sessionKey, entra, queryClient]);

  const loginWithEmail = async (email: string): Promise<UserProfile> => {
    const normalized = email.trim().toLowerCase();
    setSessionEmail(normalized);
    setSessionKey(normalized);
    try {
      const profile = await apiFetch<UserProfile>('/api/v1/auth/me');
      queryClient.setQueryData(['auth-me', normalized], profile);
      return profile;
    } catch (err) {
      setSessionEmail(null);
      setSessionKey(null);
      throw err;
    }
  };

  const loginWithMicrosoft = async (): Promise<UserProfile> => {
    const account = await loginWithEntraPopup();
    const key = account.username.toLowerCase();
    setSessionKey(key);
    const profile = await apiFetch<UserProfile>('/api/v1/auth/me');
    queryClient.setQueryData(['auth-me', key], profile);
    return profile;
  };

  const signUp = async (
    fullName: string,
    email: string,
    preferredCampusId: string | null,
  ): Promise<UserProfile> => {
    const profile = await apiFetch<UserProfile>('/api/v1/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ fullName, email, preferredCampusId }),
    });
    const normalized = profile.email.toLowerCase();
    setSessionEmail(normalized);
    setSessionKey(normalized);
    queryClient.setQueryData(['auth-me', normalized], profile);
    return profile;
  };

  const logout = () => {
    setSessionEmail(null);
    setSessionKey(null);
    queryClient.clear();
    if (entra) {
      logoutEntra().catch(() => {});
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user: sessionKey ? (meQuery.data ?? null) : null,
        isAuthenticated: !!sessionKey && !!meQuery.data,
        isLoading: !!sessionKey && meQuery.isLoading,
        loginWithEmail,
        loginWithMicrosoft,
        signUp,
        logout,
        latestToast,
        dismissToast: () => setLatestToast(null),
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

export function isAdmin(user: UserProfile | null): boolean {
  return user?.role === 'Admin';
}

export function isLeadership(user: UserProfile | null): boolean {
  return user?.role === 'Admin' || user?.role === 'CampusHead' || user?.role === 'Deputy';
}

export function isDeptHead(user: UserProfile | null): boolean {
  return (
    user?.role === 'Admin' ||
    user?.role === 'EventsHead' ||
    user?.role === 'ClubsHead' ||
    user?.role === 'MarketingHead'
  );
}

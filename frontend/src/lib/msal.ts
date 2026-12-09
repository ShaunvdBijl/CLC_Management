import { PublicClientApplication, type AccountInfo } from '@azure/msal-browser';

export function isEntraMode(): boolean {
  return (import.meta.env.VITE_AUTH_MODE || 'DevMock').toLowerCase() === 'entraid';
}

let msalInstance: PublicClientApplication | null = null;
let initialized = false;

async function getMsal(): Promise<PublicClientApplication> {
  if (!msalInstance) {
    const clientId = import.meta.env.VITE_ENTRA_CLIENT_ID || '';
    const tenantId = import.meta.env.VITE_ENTRA_TENANT_ID || 'common';
    const redirectUri = import.meta.env.VITE_ENTRA_REDIRECT_URI || window.location.origin;

    msalInstance = new PublicClientApplication({
      auth: {
        clientId,
        authority: `https://login.microsoftonline.com/${tenantId}`,
        redirectUri,
      },
      cache: {
        cacheLocation: 'localStorage',
      },
    });
  }

  if (!initialized) {
    await msalInstance.initialize();
    initialized = true;
  }

  return msalInstance;
}

function getScopes(): string[] {
  const scope = import.meta.env.VITE_ENTRA_API_SCOPE;
  if (scope) return [scope];
  const clientId = import.meta.env.VITE_ENTRA_CLIENT_ID || '';
  return clientId ? [`api://${clientId}/access_as_user`] : ['User.Read'];
}

export async function loginWithEntraPopup(): Promise<AccountInfo> {
  const msal = await getMsal();
  const result = await msal.loginPopup({ scopes: getScopes() });
  if (result.account) {
    msal.setActiveAccount(result.account);
    return result.account;
  }
  throw new Error('Microsoft sign-in did not return an account.');
}

export async function getActiveEntraAccount(): Promise<AccountInfo | null> {
  if (!isEntraMode()) return null;
  const msal = await getMsal();
  return msal.getActiveAccount() ?? msal.getAllAccounts()[0] ?? null;
}

export async function acquireEntraAccessToken(): Promise<string | null> {
  if (!isEntraMode()) return null;
  const msal = await getMsal();
  const account = msal.getActiveAccount() ?? msal.getAllAccounts()[0];
  if (!account) return null;

  try {
    const res = await msal.acquireTokenSilent({ account, scopes: getScopes() });
    return res.accessToken;
  } catch {
    const res = await msal.acquireTokenPopup({ account, scopes: getScopes() });
    return res.accessToken;
  }
}

export async function logoutEntra(): Promise<void> {
  if (!isEntraMode()) return;
  const msal = await getMsal();
  const account = msal.getActiveAccount() ?? msal.getAllAccounts()[0];
  if (account) {
    await msal.logoutPopup({ account });
  }
}

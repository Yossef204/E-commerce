export type CheckoutIntentStatus =
  | 'NEW'
  | 'IN_FLIGHT'
  | 'OUTCOME_UNKNOWN'
  | 'COMPLETED'
  | 'DEFINITIVELY_FAILED';

export interface CheckoutIntentState {
  key: string;
  status: CheckoutIntentStatus;
  userId: string;
  createdAt: number;
}

const STORAGE_PREFIX = 'chk_intent_';

function generateUuidV4(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function getStorageKey(userId: string): string {
  return `${STORAGE_PREFIX}${userId || 'guest'}`;
}

export function getOrCreateCheckoutIntent(userId: string): CheckoutIntentState {
  const storageKey = getStorageKey(userId);
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as CheckoutIntentState;
      if (parsed && parsed.key && parsed.userId === userId) {
        return parsed;
      }
    }
  } catch {
    // Fallback if sessionStorage is unavailable
  }

  const fresh: CheckoutIntentState = {
    key: generateUuidV4(),
    status: 'NEW',
    userId,
    createdAt: Date.now(),
  };
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(fresh));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
  return fresh;
}

export function updateCheckoutIntentStatus(
  userId: string,
  status: CheckoutIntentStatus,
): CheckoutIntentState {
  const current = getOrCreateCheckoutIntent(userId);
  const updated: CheckoutIntentState = { ...current, status };
  try {
    sessionStorage.setItem(getStorageKey(userId), JSON.stringify(updated));
  } catch {
    // Ignore
  }
  return updated;
}

/**
 * Rotates the checkout intent key ONLY if the current intent is resolved
 * (NEW, COMPLETED, or DEFINITIVELY_FAILED). Never rotates an unresolved
 * (IN_FLIGHT or OUTCOME_UNKNOWN) intent.
 */
export function rotateCheckoutIntentIfResolved(
  userId: string,
): { rotated: boolean; intent: CheckoutIntentState } {
  const current = getOrCreateCheckoutIntent(userId);
  if (current.status === 'IN_FLIGHT' || current.status === 'OUTCOME_UNKNOWN') {
    return { rotated: false, intent: current };
  }

  const fresh: CheckoutIntentState = {
    key: generateUuidV4(),
    status: 'NEW',
    userId,
    createdAt: Date.now(),
  };
  try {
    sessionStorage.setItem(getStorageKey(userId), JSON.stringify(fresh));
  } catch {
    // Ignore
  }
  return { rotated: true, intent: fresh };
}

export function clearCheckoutIntentOnLogout(userId?: string): void {
  try {
    if (userId) {
      sessionStorage.removeItem(getStorageKey(userId));
    } else {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(STORAGE_PREFIX)) {
          sessionStorage.removeItem(k);
        }
      }
    }
  } catch {
    // Ignore
  }
}

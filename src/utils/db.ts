// ============================================================
// IndexedDB Storage Engine — Wealth AI (v14.1 slim)
// ------------------------------------------------------------
// v13.5 cleanup: of the 6 original object stores only aiChatHistory
// (NeuralChat memory) was ever live — the other 5 were dead weight
// (transactions/priceHistory/offlineQueue/portfolioSnapshots were
// never read; userPreferences was only written by the paper-desk
// paperMirror module, which retired with the India/CoinDCX tabs in
// v14.1). DB_VERSION 3 deletes every dead store from existing
// browsers and this module now exposes ONLY the chat surface.
// ============================================================

export interface DBChatMessage {
  id: string;
  role: 'user' | 'model' | 'system';
  text: string;
  timestamp: number;
  model?: string;
  latencyMs?: number;
  confidence?: number;
  sentiment?: string;
}

const DB_NAME = 'wealthai_idb_v18';
const DB_VERSION = 3;

class IndexedDBStorage {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private isAvailable: boolean = typeof window !== 'undefined' && 'indexedDB' in window;

  private async getDB(): Promise<IDBDatabase> {
    if (!this.isAvailable) {
      throw new Error('IndexedDB not available in current environment');
    }

    if (this.dbPromise) {
      return this.dbPromise;
    }

    this.dbPromise = new Promise((resolve, reject) => {
      try {
        const request = window.indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = (event) => {
          const db = (event.target as IDBOpenDBRequest).result;

          // v13.5 cleanup: v1 created 6 stores; only aiChatHistory was
          // ever live. The upgrade path DELETES every dead store from
          // existing browsers (v2: transactions/priceHistory/offlineQueue/
          // portfolioSnapshots; v14.1: userPreferences — its only consumer
          // was the retired paperMirror module) so the junk is reclaimed.
          for (const dead of ['transactions', 'priceHistory', 'offlineQueue', 'portfolioSnapshots', 'userPreferences']) {
            if (db.objectStoreNames.contains(dead)) {
              try { db.deleteObjectStore(dead); } catch { /* best-effort */ }
            }
          }

          // AI Chat history store — the only live surface.
          if (!db.objectStoreNames.contains('aiChatHistory')) {
            const chatStore = db.createObjectStore('aiChatHistory', { keyPath: 'id' });
            chatStore.createIndex('timestamp', 'timestamp', { unique: false });
          }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => {
          // v10.13 (deep-recheck M7): reset the cached promise on failure —
          // a transient open failure (private mode, blocked upgrade, quota)
          // used to leave the REJECTED promise cached forever, so every call
          // this session took the localStorage fallback even after IndexedDB
          // recovered.
          this.dbPromise = null;
          reject(request.error);
        };
        request.onblocked = () => {
          console.warn('[IndexedDB] Database upgrade blocked');
          this.dbPromise = null; // v10.13: allow a retry once the blocker clears
        };
      } catch (err) {
        reject(err);
      }
    });

    return this.dbPromise;
  }

  // --- AI Chat History ---
  async saveChatMessage(msg: DBChatMessage): Promise<void> {
    try {
      const db = await this.getDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('aiChatHistory', 'readwrite');
        const store = tx.objectStore('aiChatHistory');
        const req = store.put(msg);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch {
      try {
        const list = JSON.parse(localStorage.getItem('neural_chat_v5') || '[]');
        list.push(msg);
        localStorage.setItem('neural_chat_v5', JSON.stringify(list.slice(-50)));
      } catch {}
    }
  }

  async getChatHistory(limit = 100): Promise<DBChatMessage[]> {
    try {
      const db = await this.getDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('aiChatHistory', 'readonly');
        const store = tx.objectStore('aiChatHistory');
        const req = store.getAll();
        req.onsuccess = () => {
          const results = (req.result || []) as DBChatMessage[];
          results.sort((a, b) => a.timestamp - b.timestamp);
          resolve(results.slice(-limit));
        };
        req.onerror = () => reject(req.error);
      });
    } catch {
      try {
        return JSON.parse(localStorage.getItem('neural_chat_v5') || '[]');
      } catch {
        return [];
      }
    }
  }

  async clearChatHistory(): Promise<void> {
    try {
      const db = await this.getDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('aiChatHistory', 'readwrite');
        const store = tx.objectStore('aiChatHistory');
        const req = store.clear();
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch {
      try {
        localStorage.removeItem('neural_chat_v5');
      } catch {}
    }
  }
}

export const appDB = new IndexedDBStorage();

import {
  DEFAULT_FACING_SHEET_CONFIG,
  type FacingSheetConfig,
  type FacingSheetTemplate,
} from '../types/facingSheet';

const CONFIG_STORAGE_KEY = 'facing_sheet_config_v1';
const TEMPLATES_STORAGE_KEY = 'facing_sheet_templates_v1';
const IDB_NAME = 'facing_sheet_assets_db';
const IDB_STORE = 'assets';
const SHEET_ASSET_KEY = 'sheet_image_data_url';
const SIG_ASSET_KEY = 'signature_image_data_url';

export function loadFacingSheetConfig(): FacingSheetConfig {
  try {
    const raw = window.localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return DEFAULT_FACING_SHEET_CONFIG;
    const parsed = JSON.parse(raw) as Partial<FacingSheetConfig>;
    return {
      enabled: Boolean(parsed.enabled),
      sheetFileName: typeof parsed.sheetFileName === 'string' ? parsed.sheetFileName : '',
      sheetIsPdf: Boolean(parsed.sheetIsPdf),
      fields: Array.isArray(parsed.fields)
        ? parsed.fields
        : DEFAULT_FACING_SHEET_CONFIG.fields,
      style: {
        ...DEFAULT_FACING_SHEET_CONFIG.style,
        ...(parsed.style ?? {}),
      },
      signature: {
        ...DEFAULT_FACING_SHEET_CONFIG.signature,
        ...(parsed.signature ?? {}),
      },
    };
  } catch {
    return DEFAULT_FACING_SHEET_CONFIG;
  }
}

export function saveFacingSheetConfig(config: FacingSheetConfig): void {
  try {
    window.localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export function loadFacingSheetTemplates(): FacingSheetTemplate[] {
  try {
    const raw = window.localStorage.getItem(TEMPLATES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as FacingSheetTemplate[]) : [];
  } catch {
    return [];
  }
}

export function saveFacingSheetTemplates(templates: FacingSheetTemplate[]): void {
  try {
    window.localStorage.setItem(TEMPLATES_STORAGE_KEY, JSON.stringify(templates));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function openAssetDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key: string): Promise<string | null> {
  try {
    const db = await openAssetDb();
    return await new Promise<string | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbSet(key: string, value: string | null): Promise<void> {
  try {
    const db = await openAssetDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = value === null ? store.delete(key) : store.put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Ignore private mode / IndexedDB errors
  }
}

export const loadSheetAssetDataUrl = (): Promise<string | null> => idbGet(SHEET_ASSET_KEY);
export const saveSheetAssetDataUrl = (dataUrl: string | null): Promise<void> =>
  idbSet(SHEET_ASSET_KEY, dataUrl);

export const loadSignatureAssetDataUrl = (): Promise<string | null> => idbGet(SIG_ASSET_KEY);
export const saveSignatureAssetDataUrl = (dataUrl: string | null): Promise<void> =>
  idbSet(SIG_ASSET_KEY, dataUrl);

export async function clearAllFacingSheetBrowserData(): Promise<void> {
  try {
    window.localStorage.removeItem(CONFIG_STORAGE_KEY);
    window.localStorage.removeItem(TEMPLATES_STORAGE_KEY);
  } catch {
    // ignore
  }
  await saveSheetAssetDataUrl(null);
  await saveSignatureAssetDataUrl(null);
}

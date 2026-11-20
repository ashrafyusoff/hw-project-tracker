import { TABLE_NAMES, db, type TableName } from '@/database/db'

// ---------- JSON backup ----------

export interface BackupFile {
  app: 'npi-project-manager'
  version: 1
  exportedAt: string
  data: Record<TableName, unknown[]>
}

export async function buildBackup(): Promise<BackupFile> {
  const data = {} as Record<TableName, unknown[]>
  for (const name of TABLE_NAMES) data[name] = await db[name].toArray()
  return { app: 'npi-project-manager', version: 1, exportedAt: new Date().toISOString(), data }
}

/** Checks the file looks like one of our backups. Returns the typed backup or throws a readable error. */
export function validateBackup(raw: unknown): BackupFile {
  if (!raw || typeof raw !== 'object') throw new Error('This is not a valid backup file.')
  const f = raw as Partial<BackupFile>
  if (f.app !== 'npi-project-manager') throw new Error('This file was not created by NPI Project Manager.')
  if (f.version !== 1) throw new Error('Unsupported backup version.')
  if (!f.data || typeof f.data !== 'object') throw new Error('Backup file has no data section.')
  for (const name of TABLE_NAMES) {
    const rows = (f.data as Record<string, unknown>)[name]
    if (!Array.isArray(rows)) throw new Error(`Backup is missing the "${name}" table.`)
    for (const r of rows) {
      if (!r || typeof r !== 'object' || typeof (r as { id?: unknown }).id !== 'string') {
        throw new Error(`Backup table "${name}" contains a record without a valid id.`)
      }
    }
  }
  return f as BackupFile
}

/** Replaces ALL current data with the backup (done in one transaction: all or nothing). */
export async function restoreBackup(backup: BackupFile) {
  await db.transaction('rw', db.tables, async () => {
    for (const name of TABLE_NAMES) {
      await db[name].clear()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (db[name] as any).bulkAdd(backup.data[name])
    }
  })
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export async function exportJsonBackup() {
  const backup = await buildBackup()
  const stamp = new Date().toISOString().slice(0, 10)
  downloadBlob(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }), `npi-backup-${stamp}.json`)
}

export async function resetAllData() {
  await db.transaction('rw', db.tables, async () => {
    for (const name of TABLE_NAMES) await db[name].clear()
  })
  try {
    window.localStorage.removeItem(PERMANENT_SNAPSHOT_KEY)
  } catch { /* ignore */ }
}

const PERMANENT_SNAPSHOT_KEY = 'npi.permanentSnapshot.v1'

let serverAvailable: boolean | null = null
let syncingFromServer = false
let serverSaveTimer: number | undefined
let hooksInstalled = false

async function pushToServerDb(backup?: BackupFile): Promise<void> {
  if (serverAvailable === false || typeof fetch === 'undefined') return
  try {
    const payload = backup ?? (await buildBackup())
    const res = await fetch('/api/db', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    serverAvailable = res.ok
  } catch {
    serverAvailable = false
  }
}

function scheduleServerSync() {
  if (syncingFromServer || serverAvailable === false) return
  if (serverSaveTimer) window.clearTimeout(serverSaveTimer)
  serverSaveTimer = window.setTimeout(() => {
    void savePermanentSnapshot()
  }, 400)
}

function installAutoSyncHooks() {
  if (hooksInstalled) return
  hooksInstalled = true
  for (const name of TABLE_NAMES) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tbl = db[name] as any
    tbl.hook('creating', () => { scheduleServerSync() })
    tbl.hook('updating', () => { scheduleServerSync() })
    tbl.hook('deleting', () => { scheduleServerSync() })
  }
}

/** Saves a full snapshot of all database tables into localStorage and server data/db.json. */
export async function savePermanentSnapshot(): Promise<void> {
  try {
    const backup = await buildBackup()
    try {
      window.localStorage.setItem(PERMANENT_SNAPSHOT_KEY, JSON.stringify(backup))
    } catch { /* ignore quota errors */ }
    await pushToServerDb(backup)
  } catch {
    // ignore serialization errors
  }
}

/** Restores the database to the last committed permanent snapshot (used when discarding unsaved tab changes). */
export async function restorePermanentSnapshot(): Promise<boolean> {
  try {
    const raw = window.localStorage.getItem(PERMANENT_SNAPSHOT_KEY)
    if (!raw) return false
    const parsed = validateBackup(JSON.parse(raw))
    syncingFromServer = true
    try {
      await restoreBackup(parsed)
    } finally {
      syncingFromServer = false
    }
    await pushToServerDb(parsed)
    return true
  } catch {
    return false
  }
}

let snapshotChecked = false
/** Hydrates from server data/db.json (if available) or localStorage snapshot, and enables auto-sync to data/db.json. */
export async function ensurePermanentSnapshotLoaded(): Promise<void> {
  if (snapshotChecked) return
  snapshotChecked = true
  installAutoSyncHooks()

  // 1. Try syncing with server.mjs (/api/db -> data/db.json)
  try {
    const res = await fetch('/api/db', { cache: 'no-store' })
    const contentType = res.headers.get('content-type') || ''
    if (res.ok && contentType.includes('application/json')) {
      serverAvailable = true
      const parsed = validateBackup(await res.json())
      const serverRowCount = TABLE_NAMES.reduce((sum, t) => sum + (parsed.data[t]?.length ?? 0), 0)
      const localCount = await db.projects.count()
      if (serverRowCount > 0) {
        syncingFromServer = true
        try {
          await restoreBackup(parsed)
        } finally {
          syncingFromServer = false
        }
        try {
          window.localStorage.setItem(PERMANENT_SNAPSHOT_KEY, JSON.stringify(parsed))
        } catch { /* ignore */ }
        return
      } else if (localCount > 0) {
        // Seed server data/db.json with existing local IndexedDB data
        await savePermanentSnapshot()
        return
      }
    } else {
      serverAvailable = false
    }
  } catch {
    serverAvailable = false
  }

  // 2. Fallback: restore from localStorage snapshot if IndexedDB was cleared
  try {
    const raw = window.localStorage.getItem(PERMANENT_SNAPSHOT_KEY)
    const count = await db.projects.count()
    if (count === 0 && raw) {
      const parsed = validateBackup(JSON.parse(raw))
      if (Array.isArray(parsed.data.projects) && parsed.data.projects.length > 0) {
        syncingFromServer = true
        try {
          await restoreBackup(parsed)
        } finally {
          syncingFromServer = false
        }
        if (serverAvailable) await pushToServerDb(parsed)
        return
      }
    }
    if (!raw) {
      await savePermanentSnapshot()
    }
  } catch {
    // ignore
  }
}

export async function getDatabaseStatus() {
  const counts = {} as Record<TableName, number>
  for (const name of TABLE_NAMES) counts[name] = await db[name].count()
  const total = Object.values(counts).reduce((a, b) => a + b, 0)
  let storage: { usage?: number; quota?: number } = {}
  try {
    storage = (await navigator.storage?.estimate?.()) ?? {}
  } catch { /* not supported */ }
  return { counts, total, storage, dbName: db.name, open: db.isOpen() }
}

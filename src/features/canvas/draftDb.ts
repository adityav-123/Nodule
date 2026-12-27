import type { Draft, UploadRecord } from './types'

const databaseName = 'nodule-drafts'
const storeName = 'items'
const uploadStore = 'uploads'
let dbPromise: Promise<IDBDatabase> | null = null

function database() {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, 2)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(storeName)) {
          const store = db.createObjectStore(storeName, { keyPath: 'key' })
          store.createIndex('projectKey', 'projectKey')
        }
        if (!db.objectStoreNames.contains(uploadStore)) {
          const store = db.createObjectStore(uploadStore, { keyPath: 'key' })
          store.createIndex('projectKey', 'projectKey')
        }
      }
      request.onsuccess = () => {
        request.result.onversionchange = () => request.result.close()
        resolve(request.result)
      }
      request.onerror = () => reject(request.error ?? new Error('IndexedDB could not open.'))
      request.onblocked = () => reject(new Error('Another tab is blocking local storage. Close it and retry.'))
    }).catch((error) => {
      dbPromise = null
      throw error
    })
  }
  return dbPromise!
}

export function projectKey(userId: string, projectId: string) {
  return `${userId}:${projectId}`
}

export function draftKey(userId: string, projectId: string, itemId: string) {
  return `${projectKey(userId, projectId)}:${itemId}`
}

export async function readDrafts(key: string): Promise<Draft[]> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly')
    const request = tx.objectStore(storeName).index('projectKey').getAll(key)
    request.onsuccess = () => resolve(request.result as Draft[])
    request.onerror = () => reject(request.error ?? new Error('Local drafts could not load.'))
  })
}

export async function writeDraft(draft: Draft) {
  const db = await database()
  return new Promise<void>((resolve, reject) => {
    const tx = writeTransaction(db)
    tx.objectStore(storeName).put(draft)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Local draft could not be saved.'))
    tx.onabort = () => reject(tx.error ?? new Error('Local draft save was canceled.'))
  })
}

export async function removeDraft(key: string) {
  const db = await database()
  return new Promise<void>((resolve, reject) => {
    const tx = writeTransaction(db)
    tx.objectStore(storeName).delete(key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Local draft could not be cleared.'))
    tx.onabort = () => reject(tx.error ?? new Error('Local draft cleanup was canceled.'))
  })
}

export async function readUploads(key: string): Promise<UploadRecord[]> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(uploadStore, 'readonly')
    const request = tx.objectStore(uploadStore).index('projectKey').getAll(key)
    request.onsuccess = () => resolve(request.result as UploadRecord[])
    request.onerror = () => reject(request.error ?? new Error('Pending uploads could not load.'))
  })
}

export async function writeUpload(upload: UploadRecord) {
  const db = await database()
  return new Promise<void>((resolve, reject) => {
    const tx = writeTransaction(db, uploadStore)
    tx.objectStore(uploadStore).put(upload)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Upload could not be backed up locally.'))
    tx.onabort = () => reject(tx.error ?? new Error('Upload backup was canceled.'))
  })
}

export async function removeUpload(key: string) {
  const db = await database()
  return new Promise<void>((resolve, reject) => {
    const tx = writeTransaction(db, uploadStore)
    tx.objectStore(uploadStore).delete(key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Upload backup could not be cleared.'))
    tx.onabort = () => reject(tx.error ?? new Error('Upload cleanup was canceled.'))
  })
}

function writeTransaction(db: IDBDatabase, store = storeName) {
  try { return db.transaction(store, 'readwrite', { durability: 'strict' }) }
  catch { return db.transaction(store, 'readwrite') }
}

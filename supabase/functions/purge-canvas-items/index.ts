// Daily server-only cleanup. No service key or cleanup token is shipped to Vercel.
type EdgeRuntime = {
  env: { get(name: string): string | undefined }
  serve(handler: (request: Request) => Response | Promise<Response>): void
}
const runtime = (globalThis as typeof globalThis & { Deno: EdgeRuntime }).Deno
const projectUrl = runtime.env.get('SUPABASE_URL')
const legacyKey = runtime.env.get('SUPABASE_SERVICE_ROLE_KEY')
const secretKeys = runtime.env.get('SUPABASE_SECRET_KEYS')
const adminKey = legacyKey || (secretKeys ? (JSON.parse(secretKeys) as Record<string, string>).default : undefined)
const cleanupToken = runtime.env.get('NODULE_CLEANUP_TOKEN')

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

async function api(path: string, init: RequestInit = {}) {
  const response = await fetch(`${projectUrl}${path}`, {
    ...init,
    headers: {
      apikey: adminKey!,
      ...(legacyKey ? { Authorization: `Bearer ${legacyKey}` } : {}),
      'Content-Type': 'application/json',
      ...init.headers,
    },
  })
  if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`)
  const body = await response.text()
  return body ? JSON.parse(body) : null
}

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  return api(`/rest/v1/rpc/${name}`, { method: 'POST', body: JSON.stringify(args) }) as Promise<T>
}

async function queuedPaths(): Promise<{ path: string }[]> {
  return api('/rest/v1/canvas_storage_cleanup?select=path&order=queued_at.asc&limit=100')
}

async function clearQueuePath(path: string) {
  const query = new URLSearchParams({ path: `eq.${path}` })
  await api(`/rest/v1/canvas_storage_cleanup?${query}`, { method: 'DELETE' })
}

runtime.serve(async (request) => {
  if (request.method !== 'POST') return reply({ error: 'Method not allowed' }, 405)
  if (!projectUrl || !adminKey || !cleanupToken || cleanupToken.length < 32) {
    return reply({ error: 'Cleanup function is not configured' }, 503)
  }
  if (request.headers.get('x-nodule-cleanup-token') !== cleanupToken) {
    return reply({ error: 'Unauthorized' }, 401)
  }

  try {
    let purgedItems = 0
    for (let batch = 0; batch < 10; batch++) {
      const count = await rpc<number>('purge_expired_canvas_items', { batch_limit: 100 })
      purgedItems += count
      if (count < 100) break
    }

    let removedFiles = 0
    let retainedFiles = 0
    let failedFiles = 0
    const paths = await queuedPaths()
    for (const { path } of paths) {
      try {
        const stillUsed = await rpc<boolean>('canvas_path_in_use', { file_path: path })
        if (stillUsed) {
          // Another card uses this file. Its later deletion will queue it again.
          await clearQueuePath(path)
          retainedFiles++
          continue
        }
        await api('/storage/v1/object/project-files', {
          method: 'DELETE', body: JSON.stringify({ prefixes: [path] }),
        })
        await clearQueuePath(path)
        removedFiles++
      } catch (error) {
        failedFiles++
        console.error('Canvas file cleanup failed', error)
        // Keep the path in the queue for the next scheduled run.
      }
    }
    return reply({ purgedItems, removedFiles, retainedFiles, failedFiles }, failedFiles ? 500 : 200)
  } catch (error) {
    console.error('Canvas cleanup failed', error)
    return reply({ error: 'Cleanup failed; the next scheduled run can retry.' }, 500)
  }
})

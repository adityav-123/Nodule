import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../supabase/functions/purge-canvas-items/index.ts', import.meta.url), 'utf8')
const javascript = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText
const path = '11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222/image.png'

function harness({ inUse = false, storageFails = false } = {}) {
  let handler
  let purgeCalls = 0
  const calls = []
  const fetch = async (input, init = {}) => {
    const url = new URL(input)
    calls.push({ path: url.pathname, method: init.method ?? 'GET' })
    if (url.pathname.endsWith('/rpc/purge_expired_canvas_items')) return Response.json(++purgeCalls === 1 ? 1 : 0)
    if (url.pathname.endsWith('/rpc/canvas_path_in_use')) return Response.json(inUse)
    if (url.pathname.endsWith('/canvas_storage_cleanup') && (init.method ?? 'GET') === 'GET') return Response.json([{ path }])
    if (url.pathname.endsWith('/canvas_storage_cleanup') && init.method === 'DELETE') return new Response(null, { status: 204 })
    if (url.pathname.endsWith('/storage/v1/object/project-files')) return storageFails ? Response.json({ error: 'Storage failed' }, { status: 500 }) : Response.json([])
    throw new Error(`Unexpected request: ${url.pathname}`)
  }
  vm.runInNewContext(javascript, {
    Deno: {
      env: { get: (name) => ({ SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'server-only-key', NODULE_CLEANUP_TOKEN: 'a'.repeat(64) })[name] },
      serve: (callback) => { handler = callback },
    },
    fetch, Response, URLSearchParams, console: { error() {} },
  })
  return { handler, calls }
}

function request(token = 'a'.repeat(64)) {
  return new Request('https://example.supabase.co/functions/v1/purge-canvas-items', {
    method: 'POST', headers: { 'x-nodule-cleanup-token': token },
  })
}

test('unauthorized callers cannot start cleanup', async () => {
  const { handler, calls } = harness()
  assert.equal((await handler(request('wrong'))).status, 401)
  assert.equal(calls.length, 0)
})

test('unreferenced files are removed and acknowledged', async () => {
  const { handler, calls } = harness()
  const response = await handler(request())
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { purgedItems: 1, removedFiles: 1, retainedFiles: 0, failedFiles: 0 })
  assert.equal(calls.filter((call) => call.path.endsWith('/storage/v1/object/project-files')).length, 1)
  assert.equal(calls.filter((call) => call.path.endsWith('/canvas_storage_cleanup') && call.method === 'DELETE').length, 1)
})

test('a file shared by another item is preserved', async () => {
  const { handler, calls } = harness({ inUse: true })
  const response = await handler(request())
  assert.equal(response.status, 200)
  assert.equal((await response.json()).retainedFiles, 1)
  assert.equal(calls.some((call) => call.path.endsWith('/storage/v1/object/project-files')), false)
})

test('failed Storage deletion keeps the path queued for retry', async () => {
  const { handler, calls } = harness({ storageFails: true })
  const response = await handler(request())
  assert.equal(response.status, 500)
  assert.equal((await response.json()).failedFiles, 1)
  assert.equal(calls.some((call) => call.path.endsWith('/canvas_storage_cleanup') && call.method === 'DELETE'), false)
})

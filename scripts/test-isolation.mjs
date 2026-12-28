import assert from 'node:assert/strict'
import { createClient } from '@supabase/supabase-js'

const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY
const credentials = [
  [process.env.NODULE_TEST_A_EMAIL, process.env.NODULE_TEST_A_PASSWORD],
  [process.env.NODULE_TEST_B_EMAIL, process.env.NODULE_TEST_B_PASSWORD],
]

if (!url || !key || credentials.some(([email, password]) => !email || !password)) {
  console.error('Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in .env, then set NODULE_TEST_A_EMAIL, NODULE_TEST_A_PASSWORD, NODULE_TEST_B_EMAIL, and NODULE_TEST_B_PASSWORD in your shell.')
  process.exit(1)
}

const client = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
const a = client()
const b = client()

async function signIn(supabase, [email, password]) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password })
  if (error) throw error
  assert.ok(data.user?.id)
  return data.user.id
}

async function main() {
  const aId = await signIn(a, credentials[0])
  const bId = await signIn(b, credentials[1])
  assert.notEqual(aId, bId, 'Use two different accounts')

  const { data: project, error: projectError } = await a.from('projects')
    .insert({ title: `RLS check ${new Date().toISOString()}` }).select('id, user_id').single()
  if (projectError) throw projectError
  assert.equal(project.user_id, aId)

  const path = `${aId}/${project.id}/isolation-${crypto.randomUUID()}.txt`
  let copyId = null
  let bProjectId = null
  let bCopyPath = null
  try {
    const { data: item, error: itemError } = await a.from('items')
      .insert({ project_id: project.id, type: 'text', content: { text: 'Private test item' } })
      .select('id, user_id').single()
    if (itemError) throw itemError
    assert.equal(item.user_id, aId)

    const ownDuplicate = await a.rpc('duplicate_project', { source_project_id: project.id })
    if (ownDuplicate.error) throw ownDuplicate.error
    copyId = (Array.isArray(ownDuplicate.data) ? ownDuplicate.data[0] : ownDuplicate.data)?.id
    assert.ok(copyId, 'Duplicate did not return a project ID')
    const copiedItems = await a.from('items').select('id').eq('project_id', copyId)
    assert.ifError(copiedItems.error)
    assert.equal(copiedItems.data?.length, 1, 'Duplicate should copy the text item')

    const { data: tableItem, error: tableError } = await a.from('items')
      .insert({ project_id: project.id, type: 'table', content: { title: 'Private table', cells: [['A only']] } })
      .select('id, user_id').single()
    if (tableError) throw tableError
    assert.equal(tableItem.user_id, aId)

    const { error: uploadError } = await a.storage.from('project-files')
      .upload(path, new Blob(['Private test file'], { type: 'text/plain' }))
    if (uploadError) throw uploadError

    const ownProject = await a.from('projects').select('id').eq('id', project.id).single()
    assert.equal(ownProject.data?.id, project.id)
    const ownFile = await a.storage.from('project-files').createSignedUrl(path, 60)
    assert.ok(ownFile.data?.signedUrl, `Account A should be able to sign its file URL: ${ownFile.error?.message}`)

    const otherProject = await b.from('projects').select('id').eq('id', project.id)
    assert.ifError(otherProject.error)
    assert.deepEqual(otherProject.data, [], 'Account B read account A project')

    const otherItem = await b.from('items').select('id').eq('id', item.id)
    assert.ifError(otherItem.error)
    assert.deepEqual(otherItem.data, [], 'Account B read account A item')
    const otherTable = await b.from('items').select('id, content').eq('id', tableItem.id)
    assert.ifError(otherTable.error)
    assert.deepEqual(otherTable.data, [], 'Account B read account A table')

    const otherUpdate = await b.from('projects').update({ title: 'Changed by B' })
      .eq('id', project.id).select('id')
    assert.ifError(otherUpdate.error)
    assert.deepEqual(otherUpdate.data, [], 'Account B updated account A project')

    const otherInsert = await b.from('items')
      .insert({ project_id: project.id, type: 'text', content: { text: 'Intrusion' } })
    assert.ok(otherInsert.error, 'Account B inserted an item into account A project')

    const otherDuplicate = await b.rpc('duplicate_project', { source_project_id: project.id })
    assert.ok(otherDuplicate.error || !otherDuplicate.data, 'Account B duplicated account A project')

    const otherSignedUrl = await b.storage.from('project-files').createSignedUrl(path, 60)
    assert.ok(otherSignedUrl.error || !otherSignedUrl.data?.signedUrl, 'Account B signed account A file URL')

    const otherDownload = await b.storage.from('project-files').download(path)
    assert.ok(otherDownload.error || !otherDownload.data, 'Account B downloaded account A file')

    const otherUpload = await b.storage.from('project-files')
      .upload(`${aId}/${project.id}/intrusion-${crypto.randomUUID()}.txt`, new Blob(['no']))
    assert.ok(otherUpload.error, 'Account B uploaded into account A project folder')

    const bProject = await b.from('projects').insert({ title: 'RLS copy check' }).select('id').single()
    if (bProject.error) throw bProject.error
    bProjectId = bProject.data.id
    bCopyPath = `${bId}/${bProjectId}/stolen-${crypto.randomUUID()}.txt`
    const otherCopy = await b.storage.from('project-files').copy(path, bCopyPath)
    assert.ok(otherCopy.error, 'Account B copied account A file into its own project')

    console.log('PASS: Account B cannot read, change, or duplicate account A projects, items, or files.')
  } finally {
    await a.storage.from('project-files').remove([path])
    await a.from('projects').update({ deleted_at: new Date().toISOString() }).eq('id', project.id)
    if (copyId) await a.from('projects').update({ deleted_at: new Date().toISOString() }).eq('id', copyId)
    if (bCopyPath) await b.storage.from('project-files').remove([bCopyPath])
    if (bProjectId) await b.from('projects').update({ deleted_at: new Date().toISOString() }).eq('id', bProjectId)
    console.log('Test project moved to account A Trash:', project.id)
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})

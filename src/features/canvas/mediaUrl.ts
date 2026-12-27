import { supabase } from '../../lib/supabase'

const urls = new Map<string, { url: string; until: number }>()

export function clearSignedMediaUrls() { urls.clear() }

export async function signedMediaUrl(path: string, downloadName?: string) {
  const key = `${path}:${downloadName ?? ''}`
  const cached = urls.get(key)
  if (cached && cached.until > Date.now()) return cached.url

  const { data, error } = await supabase.storage.from('project-files')
    .createSignedUrl(path, 3600, downloadName ? { download: downloadName } : undefined)
  if (error || !data?.signedUrl) throw error ?? new Error('Could not open this file.')
  urls.set(key, { url: data.signedUrl, until: Date.now() + 50 * 60 * 1000 })
  if (urls.size > 500) urls.delete(urls.keys().next().value!)
  return data.signedUrl
}

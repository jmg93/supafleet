export function configuredAdminOrigin(): string | null {
  const value = process.env.ADMIN_ORIGIN
  if (!value) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.origin !== value) return null
    return url.origin
  } catch {
    return null
  }
}

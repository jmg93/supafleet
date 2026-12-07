import { NextRequest } from 'next/server'
import { configuredAdminOrigin } from './admin-origin'

export function hasValidOrigin(req: NextRequest): boolean {
  const origin = req.headers.get('origin')
  const host = req.headers.get('host')
  if (!origin || !host) return false

  try {
    const parsedOrigin = new URL(origin)
    if (
      parsedOrigin.origin !== origin ||
      (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') ||
      (process.env.NODE_ENV === 'production' && origin !== configuredAdminOrigin()) ||
      parsedOrigin.host.toLowerCase() !== host.trim().toLowerCase()
    ) {
      return false
    }
    return true
  } catch {
    return false
  }
}

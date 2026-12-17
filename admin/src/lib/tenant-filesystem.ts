export class TenantFilesystemUnavailableError extends Error {
  constructor() {
    super('Tenant management is temporarily unavailable until filesystem isolation is secured.')
    this.name = 'TenantFilesystemUnavailableError'
  }
}

export function requireTenantFilesystem(): void {
  throw new TenantFilesystemUnavailableError()
}

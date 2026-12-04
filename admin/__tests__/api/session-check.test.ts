const mockReadState = jest.fn()
const mockGetSession = jest.fn()

jest.mock('@/lib/state', () => ({
  readState: () => mockReadState(),
}))
jest.mock('@/lib/auth', () => ({
  getSession: () => mockGetSession(),
}))

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GET } = require('@/app/api/auth/session-check/route') as
  typeof import('@/app/api/auth/session-check/route')

beforeEach(() => {
  jest.clearAllMocks()
  mockReadState.mockReturnValue({
    setupComplete: true,
    adminPasswordHash: 'hash',
    sessionSecret: 'secret',
  })
  mockGetSession.mockResolvedValue(false)
})

describe('GET /api/auth/session-check', () => {
  it('returns only an uninitialized status when state is absent', async () => {
    mockReadState.mockReturnValue(null)
    const response = await GET()
    expect(response.status).toBe(404)
    expect(response.headers.get('x-supafleet-session-check')).toBe('uninitialized')
    expect(mockGetSession).not.toHaveBeenCalled()
  })

  it('returns an unauthenticated status without exposing state', async () => {
    const response = await GET()
    expect(response.status).toBe(401)
    expect(response.headers.get('x-supafleet-session-check')).toBe('unauthenticated')
  })

  it('does not convert state read errors into an uninitialized response', async () => {
    mockReadState.mockImplementation(() => {
      throw new Error('State is corrupt.')
    })
    await expect(GET()).rejects.toThrow('State is corrupt.')
  })
})

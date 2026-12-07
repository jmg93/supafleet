const mockGetContainer = jest.fn()

jest.mock('dockerode', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({ getContainer: mockGetContainer })),
}))

import { Readable } from 'stream'
import { reloadNginx, stopContainers, stopTenantContainers } from '../../src/lib/docker'

it('propagates Docker stop errors without removing the container', async () => {
  const error = new Error('Docker unavailable')
  const remove = jest.fn()
  mockGetContainer.mockReturnValue({ stop: jest.fn().mockRejectedValue(error), remove })
  await expect(stopTenantContainers('myapp')).rejects.toBe(error)
  expect(remove).not.toHaveBeenCalled()
})

it('accepts only missing or already stopped containers and propagates removal errors', async () => {
  const removeError = new Error('remove failed')
  const stop = jest.fn().mockRejectedValue({ statusCode: 304 })
  const remove = jest.fn().mockRejectedValue(removeError)
  mockGetContainer.mockReturnValue({ stop, remove })
  await expect(stopContainers(['id'])).rejects.toBe(removeError)
  expect(remove).toHaveBeenCalled()
  stop.mockRejectedValue({ statusCode: 404 })
  remove.mockClear()
  await expect(stopContainers(['id'])).resolves.toBeUndefined()
  expect(remove).not.toHaveBeenCalled()
})

it('reports a nonzero nginx reload exit status', async () => {
  const exec = { start: jest.fn().mockResolvedValue(Readable.from([])), inspect: jest.fn().mockResolvedValue({ ExitCode: 1 }) }
  mockGetContainer.mockReturnValue({ exec: jest.fn().mockResolvedValue(exec) })
  await expect(reloadNginx()).rejects.toThrow('Nginx reload failed.')
})

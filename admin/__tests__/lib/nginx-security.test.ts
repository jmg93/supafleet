import fs from 'fs'
import os from 'os'
import path from 'path'

jest.mock('../../src/lib/tenant-filesystem', () => ({ requireTenantFilesystem: jest.fn() }))

describe('tenant nginx filesystem safety', () => {
  let project: string
  let nginx: typeof import('../../src/lib/nginx')
  const previousProject = process.env.PROJECT_DIR

  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'supafleet-nginx-'))
    process.env.PROJECT_DIR = project
    jest.resetModules()
    nginx = require('../../src/lib/nginx') as typeof import('../../src/lib/nginx')
  })

  afterEach(() => {
    fs.rmSync(project, { recursive: true, force: true })
    if (previousProject === undefined) delete process.env.PROJECT_DIR
    else process.env.PROJECT_DIR = previousProject
  })

  it('does not overwrite an existing tenant configuration', () => {
    nginx.writeTenantNginxConf('myapp', 'example.com')
    const file = path.join(project, 'nginx', 'conf.d', 'myapp.conf')
    const original = fs.readFileSync(file, 'utf8')
    expect(() => nginx.writeTenantNginxConf('myapp', 'other.example')).toThrow()
    expect(fs.readFileSync(file, 'utf8')).toBe(original)
  })

  const symlinkTest = process.platform === 'win32' ? it.skip : it
  symlinkTest('does not overwrite or unlink a symlink target', () => {
    const directory = path.join(project, 'nginx', 'conf.d')
    fs.mkdirSync(directory, { recursive: true })
    const outside = path.join(project, 'outside')
    fs.writeFileSync(outside, 'keep')
    fs.symlinkSync(outside, path.join(directory, 'myapp.conf'))
    expect(() => nginx.writeTenantNginxConf('myapp', 'example.com')).toThrow()
    expect(() => nginx.removeTenantNginxConf('myapp')).toThrow()
    expect(fs.readFileSync(outside, 'utf8')).toBe('keep')
  })
})

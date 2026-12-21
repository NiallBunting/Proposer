import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, renameSync, existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

if (process.platform !== 'darwin') throw Error('macOS required')
const out = resolve('dist')
mkdirSync(out, { recursive: true })
const stage = mkdtempSync(out + '/build-')
const bundle = stage + '/Proposer.app'
const contents = bundle + '/Contents'
const resources = contents + '/Resources'
const plist = contents + '/Info.plist'
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' })
const icon = stage + '/Proposer.iconset'
mkdirSync(icon)
run('swift', '-module-cache-path', stage + '/cache', 'scripts/icon.swift', icon)
run('iconutil', '-c', 'icns', icon, '-o', stage + '/Proposer.icns')
run('ditto', 'node_modules/electron/dist/Electron.app', bundle)
cpSync(stage + '/Proposer.icns', resources + '/Proposer.icns')
const pkg = JSON.parse(readFileSync('package.json'))
for (const [key, value] of Object.entries({
  CFBundleName: 'Proposer',
  CFBundleDisplayName: 'Proposer',
  CFBundleIdentifier: 'local.proposer.desktop',
  CFBundleExecutable: 'Proposer',
  CFBundleIconFile: 'Proposer.icns',
  CFBundleShortVersionString: pkg.version,
  CFBundleVersion: pkg.version
}))
  run('plutil', '-replace', key, '-string', value, plist)
renameSync(contents + '/MacOS/Electron', contents + '/MacOS/Proposer')
renameSync(resources + '/default_app.asar', stage + '/default_app.asar')
run('plutil', '-remove', 'ElectronAsarIntegrity', plist)
const dir = resources + '/app'
mkdirSync(dir + '/desktop', { recursive: true })
for (const f of ['style.css', 'index.html', 'bundle.js', 'main.js', 'phone.js', 'preload.cjs'])
  cpSync('desktop/' + f, dir + '/desktop/' + f)
cpSync('transport/target/debug/proposer-link', contents + '/MacOS/proposer-link')
run('codesign', '--force', '--sign', '-', contents + '/MacOS/proposer-link')
for (const folder of ['src', 'prompts'])
  cpSync(folder, dir + '/' + folder, {
    recursive: true,
    filter: (path) => !path.split('/').pop().startsWith('.')
  })
const lock = JSON.parse(readFileSync('package-lock.json'))
for (const [path, info] of Object.entries(lock.packages)) {
  if (!path.startsWith('node_modules/') || info.dev || path.includes('/node_modules/')) continue
  cpSync(path, dir + '/' + path, { recursive: true })
}
cpSync('package.json', dir + '/package.json')
for (const dep of ['electron', 'react', 'react-dom', 'lucide-react'])
  cpSync('node_modules/' + dep + '/LICENSE', resources + '/' + dep + '.LICENSE')
run('codesign', '--force', '--deep', '--sign', '-', bundle)
run('codesign', '--verify', '--deep', '--strict', bundle)
const dest = out + '/Proposer.app'
if (existsSync(dest)) renameSync(dest, stage + '/previous.app')
renameSync(bundle, dest)
console.log(dest)

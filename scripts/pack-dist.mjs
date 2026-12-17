#!/usr/bin/env node
/**
 * 打一个可分发的能力包：把运行时文件复制到 .dist/pkg，再用 npm pack 生成 tgz。
 * 仓库本身的包名就是发布名 `dsh-baidu-library`（本机以 link: 或 tgz 装进 profile），
 * 分发副本与仓库同名，不需要改写包名。
 *
 *   npm run pack:dist
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

/** 发布用包名：接收方按这个名字安装，patch 行与客户端模块 id 必须一致。 */
const DIST_NAME = 'dsh-baidu-library'

const root = path.resolve(import.meta.dirname, '..')
const outDir = path.join(root, '.dist')
const pkgDir = path.join(outDir, 'pkg')

/** `files` 里声明的运行时文件；目录整体复制。 */
const ENTRIES = ['index.js', 'src/names.js', 'client.js', 'cordis.patch.yml', 'locale', 'docs', 'assets', 'screenshots.json', 'icon.svg', 'README.md', 'LICENSE']

await fs.rm(outDir, { recursive: true, force: true })
await fs.mkdir(pkgDir, { recursive: true })

for (const entry of ENTRIES) {
  const from = path.join(root, entry)
  const to = path.join(pkgDir, entry)
  const stat = await fs.stat(from)
  if (stat.isDirectory()) await fs.cp(from, to, { recursive: true })
  else {
    await fs.mkdir(path.dirname(to), { recursive: true })
    await fs.copyFile(from, to)
  }
}

const manifest = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'))
manifest.name = DIST_NAME
manifest.private = true
delete manifest.devDependencies
delete manifest.scripts
await fs.writeFile(path.join(pkgDir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')

// 三处身份必须一致：包名、cordis.patch.yml 的插件行、client.js 的模块 id。
const patchText = await fs.readFile(path.join(pkgDir, 'cordis.patch.yml'), 'utf8')
if (!patchText.includes(`'${DIST_NAME}'`)) throw new Error('cordis.patch.yml 的插件行包名不是 ' + DIST_NAME)
const clientText = await fs.readFile(path.join(pkgDir, 'client.js'), 'utf8')
if (!clientText.includes(`id: '${DIST_NAME}'`) && !clientText.includes(`id:"${DIST_NAME}"`) && !clientText.includes(`id: "${DIST_NAME}"`)) {
  throw new Error('client.js 的模块 id 不是 ' + DIST_NAME)
}

const packed = execFileSync('npm', ['pack', '--silent'], { cwd: pkgDir, encoding: 'utf8' }).trim()
const tgz = path.join(outDir, 'pkg', packed)
const finalPath = path.join(outDir, path.basename(tgz))
await fs.rename(tgz, finalPath)

console.log(`包名：${DIST_NAME}`)
console.log(`产物：${path.relative(root, finalPath)}`)

// Vercel adapter builds write prerendered pages under .next/server/route-cache,
// so build guards must go through this helper to find both output layouts.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

function readDirectory(dir, recursive = false) {
  try {
    return readdirSync(dir, { withFileTypes: true, recursive })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

function htmlFiles(roots) {
  return roots.flatMap((root) => readDirectory(root, true)
    .filter((entry) => entry.isFile() && entry.name.endsWith('.html'))
    .map((entry) => join(entry.parentPath, entry.name)))
}

export function findBuildOutputs(distDir = '.next') {
  const classicRoots = [join(distDir, 'server', 'app')]
  const adapterCache = join(distDir, 'server', 'route-cache', 'APP_PAGE')
  const adapterRoots = readDirectory(adapterCache)
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(adapterCache, entry.name, '$'))

  const classicHtml = htmlFiles(classicRoots)
  const adapterHtml = htmlFiles(adapterRoots)
  if (classicHtml.length && adapterHtml.length) {
    throw new Error('Prerendered HTML found in both server/app and server/route-cache/APP_PAGE.')
  }
  if (adapterHtml.length) return { html: adapterHtml, roots: adapterRoots }
  return { html: classicHtml, roots: classicRoots }
}

export function findHomepageFiles(distDir = '.next') {
  const { roots } = findBuildOutputs(distDir)
  return ['index.html', 'index.rsc'].map((name) => {
    const matches = roots.filter((root) =>
      readDirectory(root).some((entry) => entry.isFile() && entry.name === name))
    if (matches.length !== 1) {
      throw new Error(`Expected exactly one homepage ${name}; found ${matches.length}.`)
    }
    return join(matches[0], name)
  })
}

// Vercel adapter builds write prerendered pages under .next/server/route-cache,
// so build guards must go through this helper to find both output layouts.
import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

function readDirectory(dir, recursive = false) {
  try {
    return readdirSync(dir, { withFileTypes: true, recursive })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

// Prerendered pages are written as .html with a sibling .rsc payload.
function prerenderedFiles(roots) {
  return roots.flatMap((root) => readDirectory(root, true)
    .filter((entry) => entry.isFile() && /\.(html|rsc)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name)))
}

export function findBuildOutputs(distDir = '.next') {
  const classicRoots = [join(distDir, 'server', 'app')]
  const adapterCache = join(distDir, 'server', 'route-cache', 'APP_PAGE')
  const adapterRoots = readDirectory(adapterCache)
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(adapterCache, entry.name, '$'))

  const classicFiles = prerenderedFiles(classicRoots)
  const adapterFiles = prerenderedFiles(adapterRoots)
  if (classicFiles.length && adapterFiles.length) {
    throw new Error('Prerendered output found in both server/app and server/route-cache/APP_PAGE.')
  }
  const [files, roots] = adapterFiles.length ? [adapterFiles, adapterRoots] : [classicFiles, classicRoots]
  return { html: files.filter((file) => file.endsWith('.html')), roots }
}

export function findHomepageFiles(distDir = '.next') {
  const { roots } = findBuildOutputs(distDir)
  const files = ['index.html', 'index.rsc'].map((name) => {
    const matches = roots.filter((root) =>
      readDirectory(root).some((entry) => entry.isFile() && entry.name === name))
    if (matches.length !== 1) {
      throw new Error(`Expected exactly one homepage ${name}; found ${matches.length}.`)
    }
    return join(matches[0], name)
  })
  if (dirname(files[0]) !== dirname(files[1])) {
    throw new Error('Homepage index.html and index.rsc are in different directories.')
  }
  return files
}

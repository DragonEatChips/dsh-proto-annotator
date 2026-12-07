import { mkdtemp } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const mkdtempAsync = promisify(mkdtemp)

/** A throwaway project root with one page and one asset. */
export async function makeRoot() {
  const root = await mkdtempAsync(path.join(tmpdir(), 'pa-test-'))
  return root
}

/** Deterministic clock for assertions. */
export const clock = () => new Date('2026-12-02T12:00:00.000Z')

/** Deterministic id source. */
export function ids(...values) {
  let index = 0
  return () => values[index++ % values.length]
}

/** Normalized element annotation, ready for storage. */
export function elementItem(overrides = {}) {
  return {
    kind: 'modify',
    status: 'open',
    comment: '把按钮文案改成「提交」',
    capturedRevision: 'rev-old',
    target: {
      mode: 'element',
      selector: 'button.submit',
      path: [{ tag: 'button', nthOfType: 1 }],
      fingerprint: { tag: 'button', role: 'button', text: '提交审批', component: '按钮' },
      rect: { x: 320, y: 180, w: 140, h: 32 },
      viewport: { w: 1920, h: 1080 },
      scroll: { x: 0, y: 0 },
      anchor: 'exact',
    },
    ...overrides,
  }
}

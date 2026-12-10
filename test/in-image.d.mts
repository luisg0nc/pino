import type { MainHost } from '@molda/sdk'

export const IMAGE_PYTHON: string
export const USAGE: string
export function parseArgs(argv: string[]): { image: string | null }
export interface Mount {
  path: string
  mode: 'ro' | 'rw'
}
export function containerRun(spec: {
  runtime: string
  image: string
  name: string
  user: { uid: number; gid: number }
  network: boolean
  mounts: Mount[]
  env: Record<string, string>
  workdir: string
  command: string[]
}): string[]
export function imageEnv(cache: string, env?: Record<string, string>): Record<string, string>
export function imageEngine(
  inner: Pick<MainHost['engine'], 'start'>,
  options: { runtime: string; image: string; user: { uid: number; gid: number }; network: boolean; mounts: Mount[]; cache: string; prefix: string }
): Pick<MainHost['engine'], 'start'>

// pino's sub-agents: each file is held to the rules of docs/toolkits.md ("Sub-agents"), and every tool of pino's it
// names is one pino registers.

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { setUpTools } from './tools/testTools'

const TOOLKIT = fileURLToPath(new URL('..', import.meta.url))
const manifest = JSON.parse(readFileSync(join(TOOLKIT, 'toolkit.json'), 'utf8')) as { agents?: string }

const FIELDS = ['name', 'description', 'model', 'effort', 'maxTurns', 'tools', 'disallowedTools', 'skills']

function agent(name: string): { fields: Record<string, unknown>; body: string } {
  const text = readFileSync(join(TOOLKIT, manifest.agents!, `${name}.md`), 'utf8')
  const parts = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)
  expect(parts, `${name}.md has frontmatter`).not.toBeNull()
  return { fields: parse(parts![1]) as Record<string, unknown>, body: parts![2] }
}

const toolsOf = (fields: Record<string, unknown>): string[] => String(fields.tools).split(',').map((one) => one.trim())

const root = mkdtempSync(join(tmpdir(), 'molda-pino-agents-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("pino's sub-agents", () => {
  it('are in the folder the manifest names', () => {
    expect(manifest.agents).toBe('agents')
    expect(readdirSync(join(TOOLKIT, 'agents'))).toEqual(['drc.md'])
  })

  it.each(['drc'])('%s has only the allowed fields, its own name, a one-line description and a body', (name) => {
    const { fields, body } = agent(name)
    expect(Object.keys(fields).filter((key) => !FIELDS.includes(key))).toEqual([])
    expect(fields.name).toBe(name)
    expect(typeof fields.description).toBe('string')
    const description = (fields.description as string).trim()
    expect(description.length).toBeGreaterThan(0)
    expect(description.length).toBeLessThanOrEqual(300)
    // No line break of any kind, the Unicode line and paragraph separators included.
    expect(description).not.toMatch(/[\n\r\p{Zl}\p{Zp}]/u)
    expect(typeof fields.model).toBe('string')
    expect(body.trim()).not.toBe('')
  })

  it.each(['drc'])('%s names only tools of pino that pino registers', (name) => {
    const registered = [...setUpTools(root).tools.keys()].map((tool) => `mcp__molda__pino_${tool}`)
    const { fields, body } = agent(name)
    const named = [...`${String(fields.tools)}\n${body}`.matchAll(/mcp__molda__pino_[a-z0-9_]+/g)].map((found) => found[0])
    expect(named.length).toBeGreaterThan(0)
    expect(named.filter((tool) => !registered.includes(tool))).toEqual([])
  })

  it('drc runs on Sonnet, with the tools to read, edit, build and check', () => {
    const { fields } = agent('drc')
    expect(fields.model).toBe('sonnet')
    expect(toolsOf(fields)).toEqual([
      'Read',
      'Edit',
      'mcp__molda__build_wait',
      'mcp__molda__builds',
      'mcp__molda__brief',
      'mcp__molda__pino_check',
      'mcp__molda__pino_measure',
      'mcp__molda__pino_nets'
    ])
  })

  it('drc is told of no tool in its text that it was not given', () => {
    const { fields, body } = agent('drc')
    const named = [...body.matchAll(/mcp__molda__[a-z0-9_]+/g)].map((found) => found[0])
    expect(named.filter((tool) => !toolsOf(fields).includes(tool))).toEqual([])
  })

  it('the skill says when to hand the work to drc', () => {
    expect(readFileSync(join(TOOLKIT, 'skill', 'pino-board', 'SKILL.md'), 'utf8')).toContain('`molda:pino:drc`')
  })
})

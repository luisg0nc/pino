// The toolkit's side of the engine (`engine/README.md`, "Serve protocol"): JSON lines on the engine's pipes, which
// the app starts, owns and ends. The shape comes from pino's app/src/main/kernel/client.ts.

import { createInterface } from 'node:readline'
import type { Engine, MainHost } from '@molda/sdk'

/** An ordered request, unless it names its own time. */
const REQUEST_TIMEOUT_MS = 30_000
/** For a `build`: less than the app gives one (10 minutes), so that these words of a timeout come first. */
export const BUILD_TIMEOUT_MS = 590_000
/** A job, unless it names its own time: past the 900 s the engine gives a route. */
const JOB_TIMEOUT_MS = 960_000
/** A second unexpected exit this soon after the first is not restarted. */
const RESTART_WINDOW_MS = 30_000
/** How soon the engine is asked again to cancel a job it said it does not run, though it has not ended it. */
const CANCEL_RETRY_MS = 100
/** How long a cancelled job has to end: past the 5 s after which the engine kills one that does not leave. */
const CANCEL_GRACE_MS = 8_000
/** How long the last lines of an engine that has gone are waited for. */
const LAST_WORDS_MS = 500

/**
 * `refused`: the engine answered that it cannot. `timeout`: it did not answer in time. `crash`: it stopped.
 * `cancelled`: whoever asked gave it up, or the client was disposed. `not_ready`: no engine may be started now.
 */
export type EngineErrorKind = 'refused' | 'timeout' | 'crash' | 'cancelled' | 'not_ready'

export class EngineError extends Error {
  constructor(
    readonly kind: EngineErrorKind,
    message: string
  ) {
    super(message)
    this.name = 'EngineError'
  }
}

export interface EngineSpec {
  command: string[]
  env?: Record<string, string>
}

export interface Pong {
  kernel: string
  schema: string
  serve: number
  [schema: string]: unknown
}

export interface RequestOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

export interface JobOptions extends RequestOptions {
  /** Told of each event of the job as it comes. */
  onEvent?: (event: Record<string, unknown>) => void
}

export interface ClientOptions {
  /** The app's engines, which start the process and own it. */
  engine: Pick<MainHost['engine'], 'start'>
  /** What to run. Asked before every start: it throws, in words, why the engine may not be started now. */
  spec: () => EngineSpec
  cwd: string
  requestTimeoutMs?: number
  restartWindowMs?: number
  /**
   * Whether an engine that stopped by itself is started again at once, asked at each stop; yes without it. No in a
   * container, whose engine sees the project that was open when it started and is ended at that project's close: the
   * next request starts one, with the project open then.
   */
  restartAtOnce?: () => boolean
  cancelRetryMs?: number
  cancelGraceMs?: number
}

const words = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const seconds = (ms: number): string => `${ms / 1000} s`
const lastLine = (said: string): string => said.split('\n').map((line) => line.trim()).filter(Boolean).at(-1) ?? ''
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const cancelled = (): EngineError => new EngineError('cancelled', 'the request to the engine was cancelled')
const shutDown = (): EngineError => new EngineError('cancelled', "pino's engine was shut down")

const parsed = (line: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(line)
    return isRecord(value) ? value : null
  } catch {
    return null
  }
}

/** Starts the engine. Python writes no bytecode: it would leave __pycache__ in the toolkit's `engine/src`. */
function startRaw(engine: ClientOptions['engine'], spec: EngineSpec, cwd: string): Engine {
  return engine.start({ command: spec.command, cwd, env: { ...spec.env, PYTHONDONTWRITEBYTECODE: '1' } })
}

/**
 * Settles once the process has gone and what it wrote to stdout has been read, which may come after it. `read`
 * settles when the reader of that stdout has all of it.
 */
async function gone(proc: Engine,read: Promise<void>): Promise<{ code: number | null; signal: string | null }> {
  const how = await proc.exited
  let late: NodeJS.Timeout | undefined
  await Promise.race([read, new Promise<void>((done) => (late = setTimeout(done, LAST_WORDS_MS)))])
  clearTimeout(late)
  return how
}

function readLines(proc: Engine,hear: (line: string) => void): Promise<void> {
  const lines = createInterface({ input: proc.stdout })
  lines.on('line', hear)
  return new Promise((done) => lines.once('close', () => done()))
}

const howItWent = (proc: Engine,{ code, signal }: { code: number | null; signal: string | null }): string =>
  lastLine(proc.stderrTail()) || (signal ? `it was ended by ${signal}` : code === null ? 'it did not run' : `it exited with status ${code}`)

interface Call {
  op: string
  message: Record<string, unknown>
  job: boolean
  timeoutMs: number
  /** Set once it is sent. */
  id?: number
  timer?: NodeJS.Timeout
  /** Of a cancelled job: when it is asked again, and when it is given up on. */
  retry?: NodeJS.Timeout
  grace?: NodeJS.Timeout
  aborted?: boolean
  onEvent?: JobOptions['onEvent']
  resolve(reply: Record<string, unknown>): void
  reject(error: EngineError): void
  /** Takes away what listens to its signal. */
  detach(): void
}

/**
 * One engine, started when first asked and started anew when the one before has gone.
 *
 * - **Ordered requests** (`request`) are answered in the order they were asked. One is sent at a time, so the time of
 *   one starts when the engine can take it.
 * - **Jobs** (`job`: `route`, `route_net`, `nudge` with `route`, `parts`, `release`) wait their turn to be sent, and
 *   from then run beside what is asked next. Their events come as they go, and their end is a result. `cancel` is sent
 *   at once, and a cancelled job answers what the engine says it ended as.
 * - The engine cannot stop an ordered request it is on. One that times out, or whose signal aborts, **ends the
 *   engine**, and the jobs on it fail: keep the jobs that must outlive a cancelled build on a client of their own.
 * - An engine that stops by itself fails what it was asked, and one more is started at once (unless `restartAtOnce`
 *   says no: then what waits, or the next request, starts it). After a second stop within 30 s what waits fails too,
 *   and only a new request starts another.
 */
export class EngineClient {
  private proc: Engine | null = null
  /** Not sent yet, oldest first. */
  private readonly queue: Call[] = []
  /** Sent and not answered, by id. */
  private readonly sent = new Map<number, Call>()
  /** The ids of the `cancel`s not answered yet, each with the job it was for. */
  private readonly cancels = new Map<number, Call>()
  /** The ordered request the engine is on: none is sent until it is answered. */
  private head: Call | null = null
  private ids = 0
  private lastExitAt: number | null = null
  private disposed: Promise<void> | null = null

  constructor(private readonly opts: ClientOptions) {}

  /** The process there is now; null for none. */
  get running(): Engine | null {
    return this.proc
  }

  /** An ordered op: what the engine answered, without `id` and `ok`. `body` goes as it is, `options` and all. */
  async request<T = Record<string, unknown>>(op: string, body: Record<string, unknown> = {}, options: RequestOptions = {}): Promise<T> {
    const { id: _id, ok: _ok, ...reply } = await this.call(false, op, body, options)
    return reply as T
  }

  /** A job: its events go to `onEvent`, and it answers its result. */
  async job<T = unknown>(op: string, body: Record<string, unknown> = {}, options: JobOptions = {}): Promise<T> {
    return (await this.call(true, op, body, options)).result as T
  }

  async ping(options: RequestOptions = {}): Promise<Pong> {
    return (await this.request<{ pong: Pong }>('ping', {}, options)).pong
  }

  /** The last lines the running engine wrote to stderr; '' with none running. */
  stderrTail(): string {
    return this.proc?.stderrTail() ?? ''
  }

  /** Asks the engine to leave, which ends its jobs; the app kills it if it does not. */
  dispose(): Promise<void> {
    if (this.disposed) return this.disposed
    this.write({ id: ++this.ids, op: 'shutdown' })
    const proc = this.proc
    this.proc = null
    this.disposed = proc?.dispose() ?? Promise.resolve()
    for (const call of [...this.takeSent(), ...this.queue.splice(0)]) this.end(call).reject(shutDown())
    return this.disposed
  }

  private call(job: boolean, op: string, body: Record<string, unknown>, options: JobOptions): Promise<Record<string, unknown>> {
    const { signal } = options
    if (this.disposed) return Promise.reject(shutDown())
    if (signal?.aborted) return Promise.reject(cancelled())
    return new Promise((resolve, reject) => {
      const abort = (): void => this.abort(call)
      const call: Call = {
        op,
        message: { ...body },
        job,
        timeoutMs: options.timeoutMs ?? (job ? JOB_TIMEOUT_MS : (this.opts.requestTimeoutMs ?? REQUEST_TIMEOUT_MS)),
        onEvent: options.onEvent,
        resolve,
        reject,
        detach: () => signal?.removeEventListener('abort', abort)
      }
      signal?.addEventListener('abort', abort, { once: true })
      this.queue.push(call)
      this.pump()
    })
  }

  /** Sends what waits, up to the next ordered request. */
  private pump(): void {
    while (!this.disposed && !this.head && this.queue.length > 0) {
      const call = this.queue.shift()!
      const why = this.proc ? null : this.start()
      if (why !== null) {
        this.end(call).reject(new EngineError('not_ready', why))
        continue
      }
      call.id = ++this.ids
      this.sent.set(call.id, call)
      if (!call.job) this.head = call
      call.timer = setTimeout(() => this.timedOut(call), call.timeoutMs)
      try {
        this.write({ ...call.message, id: call.id, op: call.op })
      } catch (e) {
        // A body that is no JSON fails its own request alone.
        this.forget(call).reject(new EngineError('refused', words(e)))
      }
    }
  }

  private write(message: object): void {
    const line = `${JSON.stringify(message)}\n`
    const stdin = this.proc?.stdin
    if (stdin?.writable) stdin.write(line)
  }

  /** Starts a process, unless something stands in the way: then why. */
  private start(): string | null {
    let proc: Engine
    try {
      proc = startRaw(this.opts.engine, this.opts.spec(), this.opts.cwd)
    } catch (e) {
      return words(e)
    }
    this.proc = proc
    const read = readLines(proc, (line) => {
      if (this.proc === proc) this.receive(line)
    })
    void gone(proc, read).then((how) => this.exited(proc, how))
    return null
  }

  private receive(line: string): void {
    const reply = parsed(line)
    if (!reply || typeof reply.id !== 'number') return
    const asked = this.cancels.get(reply.id)
    if (asked) {
      this.cancels.delete(reply.id)
      // Not running there: not started yet, or ended with its result on the way. It is asked again until it ends.
      if (reply.cancelled !== true && asked.id !== undefined && this.sent.has(asked.id)) {
        asked.retry = setTimeout(() => this.askToCancel(asked), this.opts.cancelRetryMs ?? CANCEL_RETRY_MS)
      }
      return
    }
    // A reply with no request is of one that was given up on.
    const call = this.sent.get(reply.id)
    if (!call) return
    if (isRecord(reply.event)) {
      try {
        call.onEvent?.(reply.event)
      } catch (e) {
        console.error(e)
      }
      return
    }
    this.forget(call)
    if (reply.ok === true) call.resolve(reply)
    else if (call.aborted) call.reject(cancelled())
    else call.reject(new EngineError('refused', typeof reply.error === 'string' && reply.error ? reply.error : 'the engine refused without saying why'))
    this.pump()
  }

  private askToCancel(job: Call): void {
    const id = ++this.ids
    this.cancels.set(id, job)
    this.write({ id, op: 'cancel', job: job.id })
  }

  private abort(call: Call): void {
    const waiting = this.queue.indexOf(call)
    if (waiting !== -1) {
      this.queue.splice(waiting, 1)
      this.end(call).reject(cancelled())
      return
    }
    if (call.id === undefined || !this.sent.has(call.id)) return
    if (call.job) {
      call.aborted = true
      this.askToCancel(call)
      call.grace = setTimeout(() => {
        this.forget(call).reject(cancelled())
      }, this.opts.cancelGraceMs ?? CANCEL_GRACE_MS)
      return
    }
    // The engine cannot stop one it is on. It is answered once the engine has gone, and writes nothing more.
    this.forget(call)
    const ended = this.drop(`pino's engine was ended to cancel ${call.op}`)
    void ended.then(() => call.reject(cancelled()))
    this.pump()
  }

  private timedOut(call: Call): void {
    const why = `pino's engine did not answer ${call.op} in ${seconds(call.timeoutMs)}.`
    if (call.job) this.askToCancel(call)
    this.forget(call)
    // One that sits on an ordered request would answer nothing more.
    if (!call.job) void this.drop(`pino's engine was ended: it did not answer ${call.op} in ${seconds(call.timeoutMs)}`)
    call.reject(new EngineError('timeout', why))
    this.pump()
  }

  /** Ends the running engine, and fails what else it was asked. */
  private drop(why: string): Promise<void> {
    const proc = this.proc
    this.proc = null
    for (const call of this.takeSent()) this.end(call).reject(new EngineError('crash', why))
    return proc?.dispose() ?? Promise.resolve()
  }

  private exited(proc: Engine,how: { code: number | null; signal: string | null }): void {
    // One that was dropped or disposed is not this client's any more.
    if (this.proc !== proc) return
    this.proc = null
    const error = new EngineError('crash', `pino's engine stopped: ${howItWent(proc, how)}`)
    const failed = this.takeSent()
    const now = Date.now()
    const again = this.lastExitAt !== null && now - this.lastExitAt < (this.opts.restartWindowMs ?? RESTART_WINDOW_MS)
    this.lastExitAt = now
    if (again) failed.push(...this.queue.splice(0))
    else if (this.opts.restartAtOnce?.() ?? true) this.start()
    for (const call of failed) this.end(call).reject(error)
    this.pump()
  }

  /** What was sent and not answered, which the client no longer waits for. */
  private takeSent(): Call[] {
    const calls = [...this.sent.values()]
    this.sent.clear()
    this.cancels.clear()
    this.head = null
    return calls
  }

  /** A sent call that is no longer waited for. */
  private forget(call: Call): Call {
    if (call.id !== undefined) this.sent.delete(call.id)
    if (this.head === call) this.head = null
    return this.end(call)
  }

  /** Clears what a call has running beside it. */
  private end(call: Call): Call {
    clearTimeout(call.timer)
    clearTimeout(call.retry)
    clearTimeout(call.grace)
    call.detach()
    return call
  }
}

export interface RunOptions {
  cwd: string
  timeoutMs: number
  signal?: AbortSignal
  /** Told of each JSON line as it comes. */
  onLine?: (line: Record<string, unknown>) => void
}

/**
 * One run of a command of the engine that is not `serve`, such as `version` or `router status`: its exit status and
 * the last JSON line it printed. A status other than 0 is an answer too. It throws, once the process has gone, for one
 * that printed none, took too long or was cancelled.
 */
export async function runEngine(
  engine: ClientOptions['engine'],
  spec: EngineSpec,
  { cwd, timeoutMs, signal, onLine }: RunOptions
): Promise<{ code: number | null; last: Record<string, unknown> }> {
  if (signal?.aborted) throw cancelled()
  let proc: Engine
  try {
    proc = startRaw(engine, spec, cwd)
  } catch (e) {
    throw new EngineError('not_ready', words(e))
  }
  let last: Record<string, unknown> | null = null
  const read = readLines(proc, (line) => {
    const heard = parsed(line)
    if (!heard) return
    last = heard
    try {
      onLine?.(heard)
    } catch (e) {
      console.error(e)
    }
  })
  let stopped: EngineError | undefined
  const stop = (why: EngineError): void => {
    stopped ??= why
    void proc.dispose()
  }
  const abort = (): void => stop(cancelled())
  signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => stop(new EngineError('timeout', `pino's engine did not answer in ${seconds(timeoutMs)}.`)), timeoutMs)
  try {
    const how = await gone(proc, read)
    if (stopped) throw stopped
    if (!last) throw new EngineError('crash', howItWent(proc, how))
    return { code: how.code, last }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    await proc.dispose()
  }
}

/**
 * @fileoverview The one verification a provider's transport gets, kept for a while and shared by every
 * reader of it: the readiness check of `./observability` and the channel status of `./admin` ask the
 * same provider and never probe it twice. It never sends a message, and a verification is bounded by a
 * timeout.
 * @layer server
 */

import { types } from 'node:util'

import type { IEmailProvider } from '../interfaces/email-provider.interface'

// Taken when the module loads: an `await` reads `constructor` of the promise and calls `then` unless it is
// %Promise%, so the check below compares both with what they were then and never calls either.
const descriptorOf = Object.getOwnPropertyDescriptor
const hasOwn = Object.hasOwn
// The prototype of an async function's promise is what an `await` reads, wherever a polyfill put the global `Promise`.
const ASYNC_RESULT = (async (): Promise<void> => undefined)()
const NATIVE_PROTOTYPE = Object.getPrototypeOf(ASYNC_RESULT) as {
  then: typeof Promise.prototype.then
}
const isProxy = types.isProxy
const reflectGet = Reflect.get
const sourceOf = Function.prototype.call.bind(Function.prototype.toString) as (
  value: unknown
) => string
const LOADED_THEN = NATIVE_PROTOTYPE.then
/** The engine's own Promise constructor, captured at load so a later swap of the global is not seen. */
export const LOADED_CONSTRUCTOR = loadedConstructor()
const LOADED_SPECIES = fieldOf(LOADED_CONSTRUCTOR as object, Symbol.species, 'get')
// The engine's own %Promise%: the global `Promise` is looked up each time it is named, and a host can swap it.
const NativePromise = LOADED_CONSTRUCTOR as PromiseConstructor

/**
 * A field of the descriptor of an own property, only when the descriptor owns it. A descriptor is an
 * ordinary object: `descriptor?.value` of an accessor reads `Object.prototype.value`.
 */
function fieldOf(holder: object, name: PropertyKey, field: 'value' | 'get'): unknown {
  const descriptor = descriptorOf(holder, name)
  return descriptor !== undefined && hasOwn(descriptor, field)
    ? reflectGet(descriptor, field)
    : undefined
}

/**
 * The `constructor` slot of `Promise.prototype`, accepted only as the engine's own %Promise%: a native
 * function whose `prototype` is the prototype of an async function's promise. A slot replaced before
 * this module loaded would otherwise become the baseline `promisesIntact` compares with.
 */
function loadedConstructor(): unknown {
  const slot: unknown = fieldOf(NATIVE_PROTOTYPE, 'constructor', 'value')
  if (
    typeof slot !== 'function' ||
    isProxy(slot) ||
    !sourceOf(slot).endsWith('{ [native code] }') ||
    slot.prototype !== NATIVE_PROTOTYPE
  ) {
    throw new TypeError('Promise.prototype.constructor is not the engine Promise at load')
  }
  return slot
}

const apply = Reflect.apply
const defineOwn = Object.defineProperty
const createBare = Object.create
const noop = (): void => undefined
const isPromise = types.isPromise

/** Awaits a promise and discards how it ended; the last resort for a promise no handler can be attached to. */
async function absorbRejection(promise: unknown): Promise<void> {
  try {
    await promise
  } catch {
    // Ended in a rejection nobody else will observe.
  }
}

/** Gives a promise that will not be awaited a handler, with the `then` taken at load. Never throws. */
function silence(value: unknown): void {
  try {
    if (!isPromise(value)) {
      return
    }
    try {
      // An own `constructor` answers for the one `then` reads, so a planted or throwing one on
      // `Promise.prototype` cannot keep the handler from being attached; `undefined` also skips
      // the `Promise[Symbol.species]` lookup.
      const descriptor = createBare(null) as { value: unknown; configurable: boolean }
      descriptor.value = undefined
      descriptor.configurable = true
      defineOwn(value, 'constructor', descriptor)
    } catch {
      // A frozen promise keeps the `constructor` it inherits; the handler is still attached, and
      // one that cannot be is absorbed by awaiting it.
      try {
        apply(LOADED_THEN, value, [noop, noop])
      } catch {
        void absorbRejection(value)
      }
      return
    }
    apply(LOADED_THEN, value, [noop, noop])
  } catch {
    // Nothing more can be done for it.
  }
}

/** Whether the promise machinery is what it was at load, with no `then` on the root prototypes. */
export function promisesIntact(): boolean {
  return (
    fieldOf(NATIVE_PROTOTYPE, 'then', 'value') === LOADED_THEN &&
    fieldOf(NATIVE_PROTOTYPE, 'constructor', 'value') === LOADED_CONSTRUCTOR &&
    fieldOf(LOADED_CONSTRUCTOR as object, Symbol.species, 'get') === LOADED_SPECIES &&
    !hasOwn(Object.prototype, 'then') &&
    !hasOwn(Array.prototype, 'then') &&
    !hasOwn(Function.prototype, 'then')
  )
}

/** The ttl of a kept answer and the bound of a verification. */
export interface TransportVerificationOptions {
  readonly successTtlMs: number
  readonly failureTtlMs: number
  readonly timeoutMs: number
}

/** How long a successful verification is kept: 5 minutes. */
export const DEFAULT_SUCCESS_TTL_MS = 300_000
/** How long a failed verification is kept: 30 seconds. */
export const DEFAULT_FAILURE_TTL_MS = 30_000
/** The longest one verification may take: 4 seconds. */
export const DEFAULT_TIMEOUT_MS = 4_000

/** A provider that can verify its transport without sending. */
export interface VerifiableProvider extends IEmailProvider {
  verify(): Promise<void>
}

/**
 * Whether a provider can verify its transport. One whose `verify` cannot be read is counted as able
 * to, so the verification runs, fails, and the channel is `down`, where counting it out would make a
 * broken provider look like one that has nothing to verify.
 */
export function canVerify(provider: IEmailProvider): provider is VerifiableProvider {
  try {
    return typeof (provider as Partial<VerifiableProvider>).verify === 'function'
  } catch {
    return true
  }
}

/** Whether the provider says it is configured; one that throws is down, and its text goes nowhere. */
export function providerConfigured(provider: IEmailProvider): boolean {
  try {
    return provider.isConfigured() === true
  } catch {
    return false
  }
}

/** The verification of one provider: its last answer and the one in flight. */
export class TransportVerification {
  #verified: { readonly at: number; readonly up: boolean } | undefined
  #inFlight: Promise<boolean> | undefined

  constructor(private readonly provider: VerifiableProvider) {}

  /** The last answer while it is fresh, else a new verification shared by all callers. */
  async isUp(options: TransportVerificationOptions): Promise<boolean> {
    const last = this.#verified
    if (last !== undefined) {
      const ttl = last.up ? options.successTtlMs : options.failureTtlMs
      if (Date.now() - last.at < ttl) {
        return last.up
      }
    }
    this.#inFlight ??= this.verifyOnce(options)
    const pending = this.#inFlight
    const up = promisesIntact() && (await pending)
    if (this.#inFlight === pending) {
      this.#inFlight = undefined
    }
    return up
  }

  /** Verifies once, bounded by the timeout, and keeps the answer. */
  private async verifyOnce(options: TransportVerificationOptions): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined
    let up: boolean
    try {
      // The first answer wins and each is a boolean: no `Promise.race`, no `then` to read.
      const pending = new NativePromise<boolean>((resolve) => {
        timer = setTimeout(() => {
          resolve(false)
        }, options.timeoutMs)
        void (async (): Promise<void> => {
          let started: unknown
          try {
            started = this.provider.verify()
            if (!promisesIntact()) {
              // Never awaited on this path: a handler keeps a rejection from ending unhandled.
              silence(started)
              resolve(false)
              return
            }
            if (isPromise(started)) {
              // Heard with the `then` taken at load, never awaited: an own `then` or `constructor` of the
              // host's promise cannot answer `up` for a verification that failed.
              apply(LOADED_THEN, started, [(): void => resolve(true), (): void => resolve(false)])
              return
            }
            await started
            resolve(true)
          } catch {
            // The species lookup of `then` can throw before it attaches its handler; one attached here
            // keeps the relay's rejection from ending unhandled.
            silence(started)
            resolve(false)
          }
        })()
      })
      up = promisesIntact() ? await pending : false
    } finally {
      clearTimeout(timer)
    }
    // An answer given while the realm was changed is about the realm, not the relay: it is not kept.
    if (promisesIntact()) {
      this.#verified = { at: Date.now(), up }
    }
    return up
  }
}

// Held under a registered symbol: the `./observability` and `./admin` entries each carry a copy of
// this module, and the registry is what they share.
const REGISTRY_KEY = Symbol.for('@bymax-one/nest-notification/transport-verification/v1')
const shared: unknown = Reflect.get(globalThis, REGISTRY_KEY)
const registry: WeakMap<object, TransportVerification> =
  shared instanceof WeakMap ? (shared as WeakMap<object, TransportVerification>) : new WeakMap()
if (shared !== registry) {
  Reflect.set(globalThis, REGISTRY_KEY, registry)
}

/** The verification a provider has, the same for every reader; made when none exists. */
export function verificationOf(provider: VerifiableProvider): TransportVerification {
  let held = registry.get(provider)
  if (held === undefined) {
    held = new TransportVerification(provider)
    registry.set(provider, held)
  }
  return held
}

/** Replaces a provider's verification; a check already running finishes on its own. */
export function replaceVerification(provider: VerifiableProvider): TransportVerification {
  const fresh = new TransportVerification(provider)
  registry.set(provider, fresh)
  return fresh
}

import { describe, expect, it } from 'vitest'
import { errorMessage } from '../src/index.ts'

describe('errorMessage', () => {
  it('formats Error instances, primitives, and custom string conversions', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom')
    const missingMessage = new Error('placeholder')
    ;(missingMessage as { message: unknown }).message = undefined
    expect(errorMessage(missingMessage)).toBe('undefined')

    expect(errorMessage('plain text')).toBe('plain text')
    expect(errorMessage(42)).toBe('42')
    expect(errorMessage(null)).toBe('null')
    expect(errorMessage({ toString: () => 'custom toString' })).toBe('custom toString')
  })

  it('formats structured cancel causes and message records without dumping [object Object]', () => {
    expect(errorMessage({ kind: 'user' })).toBe('cancelled by user')
    expect(errorMessage({ kind: 'user', stack: 'Error\n at fetch' })).toBe('cancelled by user')
    expect(errorMessage({ kind: 'parent' })).toBe('cancelled by parent')
    expect(errorMessage({ kind: 'disposed' })).toBe('cancelled on disposal')
    expect(errorMessage({ kind: 'legacy' })).toBe('cancelled (legacy)')
    expect(errorMessage({ kind: 'hook', reason: 'policy blocked' })).toBe('cancelled by hook: policy blocked')
    expect(errorMessage({ kind: 'hook', reason: '' })).toBe('cancelled by hook')
    expect(errorMessage({ kind: 'hook' })).toBe('cancelled by hook')
    expect(errorMessage({ kind: 'hook', reason: 123 })).toBe('cancelled by hook')

    expect(errorMessage({ message: 'denied' })).toBe('denied')
    expect(errorMessage({ message: '' })).toBe('{"message":""}')
    expect(errorMessage({ message: 99 })).toBe('{"message":99}')
  })

  it('falls back to bounded JSON for arbitrary plain objects', () => {
    expect(errorMessage({ code: 'EACCES' })).toBe('{"code":"EACCES"}')
    expect(errorMessage({ kind: 'custom', detail: 'extra' })).toBe('{"kind":"custom","detail":"extra"}')
    expect(errorMessage({ kind: 123 })).toBe('{"kind":123}')

    const longResult = errorMessage({ detail: 'a'.repeat(600) })
    expect(longResult).toHaveLength(512)
    expect(longResult.endsWith('...')).toBe(true)
  })

  it('returns the fallback on hostile proxies, throwing coercions, and cyclic objects', () => {
    const proxy = new Proxy({}, {
      getPrototypeOf() { throw new Error('prototype trap') },
    })
    expect(errorMessage(proxy)).toBe('<unrenderable value>')
    expect(errorMessage(proxy, '<unprintable thrown value>')).toBe('<unprintable thrown value>')

    const badPrimitive = {
      [Symbol.toPrimitive]() { throw new Error('toPrimitive trap') },
      kind: 'user',
    }
    expect(errorMessage(badPrimitive, 'aborted')).toBe('aborted')

    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(errorMessage(cyclic, '<unrenderable rejection value>')).toBe('<unrenderable rejection value>')
  })
})

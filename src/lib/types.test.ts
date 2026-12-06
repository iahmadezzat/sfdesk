import { describe, expect, it } from 'vitest';
import { canStopSignIn, errorText, type SfError } from './types';

const busy = (signIn: boolean | null): SfError => ({
  kind: 'portBusy',
  message: 'Port 1717 is taken.',
  name: null,
  portBusy: { port: 1717, holder: signIn === null ? null : { pid: 4821, app: 'node', signIn } },
});

describe('canStopSignIn', () => {
  it('is true only for an earlier sf sign-in holding the port', () => {
    expect(canStopSignIn(busy(true))).toBe(true);
    expect(canStopSignIn(busy(false))).toBe(false);
    expect(canStopSignIn(busy(null))).toBe(false);
  });

  it('is false for other errors', () => {
    expect(canStopSignIn({ kind: 'command', message: 'Cannot start the OAuth redirect server on port 1717.', name: 'PortInUseError' })).toBe(false);
    expect(canStopSignIn(new Error('x'))).toBe(false);
    expect(canStopSignIn(null)).toBe(false);
  });

  it('keeps the message from the core', () => {
    expect(errorText(busy(true))).toBe('Port 1717 is taken.');
  });
});

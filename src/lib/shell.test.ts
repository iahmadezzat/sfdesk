import { describe, expect, it } from 'vitest';
import { shellArg } from './shell';

describe('shellArg', () => {
  it('quotes only what a shell would split or read as syntax', () => {
    expect(shellArg('force-app')).toBe('force-app');
    expect(shellArg('')).toBe('""');
    expect(shellArg('a b')).toBe('"a b"');
    expect(shellArg('C:\\Users\\me')).toBe('C:\\Users\\me');
  });

  it('pastes back as the same text (same rules as the core)', () => {
    expect(shellArg('say "hi"')).toBe('"say \\"hi\\""');
    expect(shellArg("Name = '$(x)' `y`")).toBe("\"Name = '\\$(x)' \\`y\\`\"");
    expect(shellArg("Name = 'a\\'b'")).toBe("\"Name = 'a\\'b'\"");
    expect(shellArg('a \\" b')).toBe('"a \\\\\\" b"');
    expect(shellArg('C:\\My Files\\')).toBe('"C:\\My Files\\\\"');
  });
});

// Commands as people would type them in Terminal, for "Show sf commands" and
// the Code Analyzer preview. sfDesk never runs these lines through a shell: the
// core passes each argument to sf on its own. They only have to read back right
// when someone pastes one.

/**
 * One argument the way the core shows it (`sf::display_command`): quoted when a
 * shell would split it or read it as syntax. Inside the quotes, `"`, `$` and `
 * get a backslash, and so does a backslash that would otherwise escape one of
 * them or the closing quote, so a pasted command hands sf the same text. Other
 * backslashes, like the ones in a Windows path, stay as they are.
 */
export function shellArg(a: string): string {
  if (a && !/[\s"'()<>|&;*?$`!#{}[\]]/.test(a)) return a;
  const inner = a.replace(/(\\*)(["$`]|$)/g, (_, slashes: string, c: string) => slashes + slashes + (c ? `\\${c}` : ''));
  return `"${inner}"`;
}

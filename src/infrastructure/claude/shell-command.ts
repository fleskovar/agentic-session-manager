/** The text between the quotation marks of a "here document". A command can have it as input, but the shell does not run it. */
const HERE_DOCUMENT = /(?<!<)<<-?[ \t]*(["']?)(\w+)\1(.*)\n(?:[\s\S]*?\n)?[ \t]*\2[ \t]*(?=\n|\)|$)/g
/** The text up to the next separator. A quoted text, a comment, and the "&" of a redirect such as "2>&1" contain no separator. */
const PART = /(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|(?<![^\s;])#[^\n]*|[<>]&|&>|[^;&|\n()'"\\])+/gs
const SUBSTITUTION = /\$\(([^()]*)\)|`([^`]*)`/g
/** A word of the shell or a variable before the command. */
const PREFIX = /^(?:(?:if|then|elif|else|while|until|do|time|!|\{|\w+=(?:"[^"]*"|'[^']*'|\\.|[^\s"'\\])*)\s+)+/
/** A part that runs nothing. Without this, a rule that refuses all other commands also refuses the end of a loop. */
const NO_COMMAND = /^(?:#|(?:then|else|do|fi|done|esac|\{|\})$)/

/**
 * A command of the shell tool, for the permission rules.
 * ponytail: it does not parse the full language of the shell, so a command such as "sh -c" can go around a rule. A rule
 * prevents accidents. For more, use a parser such as tree-sitter-bash.
 */
export class ShellCommand {
  readonly #text: string

  constructor(text: string) {
    this.#text = text
  }

  /** Each command in the text, without the separators. A rule such as "git push *" must also match "cd x && git push". */
  parts(): string[] {
    const text = this.#text.replace(/\\\n/g, ' ').replace(HERE_DOCUMENT, '$3')
    const nested = [...text.matchAll(SUBSTITUTION)].flatMap(([, first, second]) => new ShellCommand(first ?? second ?? '').parts())
    const own = (text.match(PART) ?? []).map((part) => part.trim().replace(PREFIX, '').replace(/\s+/g, ' ')).filter((part) => part && !NO_COMMAND.test(part))
    return [...new Set([...own, ...nested])]
  }
}

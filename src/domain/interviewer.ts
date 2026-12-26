/** Gets an answer from a person. */
export interface Interviewer {
  /** An empty suggestion means that only the person knows the answer. */
  ask(question: string, suggestion: string): Promise<string>
}

/** The person at the terminal. */
export interface Person {
  /** Without a person, nobody can answer a question or do a login. */
  readonly isPresent: boolean
  confirm(question: string): Promise<boolean>
}

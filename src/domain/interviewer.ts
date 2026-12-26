/** Gets an answer from a person. */
export interface Interviewer {
  /** An empty suggestion means that only the person knows the answer. */
  ask(question: string, suggestion: string): Promise<string>
}

/**
 * How a failed tool result reads.
 *
 * These classify the text Claude Code puts in a tool result when something
 * other than the command itself went wrong. They are facts about the harness,
 * which is what makes them safe to state on a page. Shared by the filter,
 * which decides what a reader is shown, and the moves grammar, which says why
 * the next step followed.
 */

export const REFUSED = /denied by the Claude Code|doesn'?t want to proceed|tool use was rejected|<tool_use_error>Blocked/i;
export const TIMEOUT = /Command timed out|Exit code 143/i;
export const SESSION = /OAuth|Failed to authenticate|No response requested/i;

/** The classifier's bracketed reason, when the refusal carries one. */
export function refusalReason(text: string): string | undefined {
  // Only the bracketed category is repeated. The free-text form is a sentence
  // addressed to the model and names the classifier, which is not for a reader.
  const m = text.match(/Reason:\s*\[([^\]]{1,60})\]/);
  const reason = m?.[1]?.trim();
  return reason && !/classifier|model|IMPORTANT/i.test(reason) ? reason : undefined;
}

/**
 * What a reader is told instead of the harness's own text. The refusal
 * message is addressed to the model and full of instructions to it; none of
 * that is the reader's business. The one fact that matters is kept: the
 * command never ran, and roughly why.
 */
export function refusalSentence(text: string): string {
  const reason = refusalReason(text);
  return `Claude Code's permission layer refused this command, so it never ran${reason ? ` (reason given: ${reason.toLowerCase()})` : ''}.`;
}

/**
 * The boilerplate a sub-agent launch returns is addressed to the model, not
 * to a person. Strip it and keep whatever real report follows.
 */
export function stripAgentMetadata(text: string): string {
  return text
    .replace(/\(This tool result is internal metadata[^)]*\)/gi, '')
    .replace(/^\s*agentId:.*$/gim, '')
    .replace(/^\s*Async agent launched successfully\.?\s*$/gim, 'A helper agent was started in the background.')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

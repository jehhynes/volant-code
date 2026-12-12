import type { HarnessInstructions } from '@volant/domain/contract/harness';

/**
 * What a Codex session is told. A background Codex run cannot wait on the operator mid-turn, so it reports its question and ends its turn;
 * the view can show its request_user_input request.
 */
export const CODEX_INSTRUCTIONS: HarnessInstructions = {
  questionReport: true,
  ask: 'Ask the operator only with the question report. Do not write a file for a question.',
  rules: {
    view: '- File mentions use @path or @"path with spaces"; read the named files when needed. Image mentions are attached as images.',
    ask: "- You may ask a question with request_user_input; the view can show its request and return the operator's answer.",
  },
};

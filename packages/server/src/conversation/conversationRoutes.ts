import { ARTIFACT } from '@volant/shared/routes/fileRoutes';
import { SEEN } from '@volant/shared/routes/selectionRoutes';
import { ANSWER } from '@volant/shared/routes/sessionInputRoutes';
import { SEND, CONVERSATION_HISTORY, CONVERSATION_TOOL_CALLS } from '@volant/shared/routes/conversationRoutes';
import { COMMANDS } from '@volant/shared/routes/sessionRoutes';
import { handleArtifact, handleSessionRoute, handleWorkItemRoute } from '../routes/routeHandler.js';
import type { RouteHandler, RouteReply } from '../routes/routeHandler.js';
import type { Route } from '@volant/shared/routes/route';
import type { ConversationService } from './conversation.js';

/**
 * The conversation service's page routes, each in the scope its declaration names: the replies its page saw
 * and the conversation's earlier items and a chapter's tool calls; a message or a card's answers sent, a native request answered, the slash commands
 * and an artifact's file.
 */
export function conversationRoutes(conversation: ConversationService): RouteHandler[] {
  /** A read from the session's harness, so the page may have moved by the answer. */
  const read = <I, O>(route: Route<I, O>, answer: (input: I) => Promise<RouteReply<O>>) => handleWorkItemRoute(route, async (input, scope) => {
    const reply = await answer(input);

    return scope.recheck() ?? reply;
  });

  return [
    handleWorkItemRoute(SEEN, async (input) => conversation.seen(input)),
    read(CONVERSATION_HISTORY, (input) => conversation.history(input)),
    read(CONVERSATION_TOOL_CALLS, (input) => conversation.toolCalls(input)),
    handleSessionRoute(SEND, async (input, scope) => conversation.send(scope, input), { earlier: true }),
    // A background session's request is answered in it, which does not make it the work item's session.
    handleSessionRoute(ANSWER, async (input, scope) => conversation.answer(scope, input), { earlier: true, child: true }),
    read(COMMANDS, (input) => conversation.commands(input)),
    handleArtifact(ARTIFACT, (name, scope) => conversation.artifactFile(scope, name)),
  ];
}

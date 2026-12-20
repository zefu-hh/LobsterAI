import type {
  MediaGenerationRequest,
  MediaGenerationResponse,
} from '../libs/mcpBridgeServer';
import type { MediaSelectionState } from '../mediaGenerationPolicy';
import { MediaGenerationAction, MediaGenerationTool } from '../mediaGenerationPolicy';
import type { SkinToolRequest, SkinToolResult } from './skinToolHandler';

export type SkinMediaRuntime = {
  handlesTool: (tool: string) => boolean;
  handleToolRequest: (request: SkinToolRequest) => Promise<SkinToolResult>;
  preflightLobsterImageGeneration: (
    sessionId: string | null,
    selection: MediaSelectionState | undefined,
  ) => Promise<SkinToolResult | null>;
};

export type MediaGenerationHandler = (
  request: MediaGenerationRequest,
) => Promise<MediaGenerationResponse>;

export type SkinAwareMediaGenerationHandlerOptions = {
  skinRuntime: SkinMediaRuntime;
  mediaHandler: MediaGenerationHandler;
  resolveSessionId: (sessionKey: string) => string | null;
  resolveMediaSelection: (sessionId: string | null) => MediaSelectionState | undefined;
};

/**
 * Routes skin management tool calls to the skin runtime and keeps the skin
 * workflow precondition in front of regular image generation.
 */
export function createSkinAwareMediaGenerationHandler(
  options: SkinAwareMediaGenerationHandlerOptions,
): MediaGenerationHandler {
  return async (request) => {
    if (options.skinRuntime.handlesTool(request.tool)) {
      return options.skinRuntime.handleToolRequest({
        args: request.args,
        context: {
          sessionKey: request.context.sessionKey,
          toolCallId: request.context.toolCallId,
        },
      });
    }

    const action = request.args.action ?? MediaGenerationAction.Generate;
    if (request.tool === MediaGenerationTool.Image && action === MediaGenerationAction.Generate) {
      const sessionId = options.resolveSessionId(request.context.sessionKey);
      const preflight = await options.skinRuntime.preflightLobsterImageGeneration(
        sessionId,
        options.resolveMediaSelection(sessionId),
      );
      if (preflight) return preflight;
    }

    return options.mediaHandler(request);
  };
}

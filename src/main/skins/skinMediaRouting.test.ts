import { describe, expect, test, vi } from 'vitest';

import { SkinToolAction } from '../../shared/skin/constants';
import type { MediaGenerationRequest, MediaGenerationResponse } from '../libs/mcpBridgeServer';
import { MediaGenerationTool } from '../mediaGenerationPolicy';
import { createSkinAwareMediaGenerationHandler } from './skinMediaRouting';
import type { SkinToolRequest, SkinToolResult } from './skinToolHandler';

const mediaResponse = (text: string): MediaGenerationResponse => ({
  content: [{ type: 'text', text }],
});

const createRequest = (
  tool: string,
  action?: string,
): MediaGenerationRequest => ({
  tool,
  args: action === undefined ? {} : { action },
  context: {
    sessionKey: 'agent:main:lobsterai:session-one',
    toolCallId: 'tool-call-one',
  },
});

const createHarness = () => {
  const skinResult: SkinToolResult = mediaResponse('skin result');
  const skinRuntime = {
    handlesTool: vi.fn((tool: string) => tool === 'lobsterai_skin_manage'),
    handleToolRequest: vi.fn(async (_request: SkinToolRequest) => skinResult),
    preflightLobsterImageGeneration: vi.fn(async () => null as SkinToolResult | null),
  };
  const mediaHandler = vi.fn(async () => mediaResponse('media result'));
  const handler = createSkinAwareMediaGenerationHandler({
    skinRuntime,
    mediaHandler,
    resolveSessionId: vi.fn(() => 'session-one'),
    resolveMediaSelection: vi.fn(() => undefined),
  });
  return { handler, skinRuntime, mediaHandler, skinResult };
};

describe('createSkinAwareMediaGenerationHandler', () => {
  test('routes skin management calls to the skin runtime', async () => {
    const { handler, skinRuntime, mediaHandler, skinResult } = createHarness();
    const request = createRequest('lobsterai_skin_manage', SkinToolAction.CreateDraft);

    const result = await handler(request);

    expect(result).toBe(skinResult);
    expect(skinRuntime.handleToolRequest).toHaveBeenCalledWith({
      args: request.args,
      context: {
        sessionKey: request.context.sessionKey,
        toolCallId: request.context.toolCallId,
      },
    });
    expect(skinRuntime.preflightLobsterImageGeneration).not.toHaveBeenCalled();
    expect(mediaHandler).not.toHaveBeenCalled();
  });

  test('blocks image generation when the skin workflow preflight fails', async () => {
    const { handler, skinRuntime, mediaHandler } = createHarness();
    const blocked: SkinToolResult = mediaResponse('draft required');
    skinRuntime.preflightLobsterImageGeneration.mockResolvedValueOnce(blocked);

    const result = await handler(createRequest(MediaGenerationTool.Image));

    expect(result).toBe(blocked);
    expect(skinRuntime.preflightLobsterImageGeneration).toHaveBeenCalledWith('session-one', undefined);
    expect(mediaHandler).not.toHaveBeenCalled();
  });

  test('forwards regular image generation after a passing preflight', async () => {
    const { handler, skinRuntime, mediaHandler } = createHarness();
    const request = createRequest(MediaGenerationTool.Image, 'generate');

    const result = await handler(request);

    expect(skinRuntime.preflightLobsterImageGeneration).toHaveBeenCalledTimes(1);
    expect(mediaHandler).toHaveBeenCalledWith(request);
    expect(result.content[0]?.text).toBe('media result');
  });

  test('does not run the skin preflight for status or video calls', async () => {
    const { handler, skinRuntime, mediaHandler } = createHarness();

    await handler(createRequest(MediaGenerationTool.Image, 'status'));
    await handler(createRequest(MediaGenerationTool.Video));

    expect(skinRuntime.preflightLobsterImageGeneration).not.toHaveBeenCalled();
    expect(mediaHandler).toHaveBeenCalledTimes(2);
  });
});

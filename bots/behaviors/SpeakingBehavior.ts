/**
 * SpeakingBehavior: what Social, Patrol and Idle Bricks say, and how it reaches the person (#361).
 *
 * The reply, the two greetings, the goodbye and the arrival message are written once, here. Where the three kinds differ,
 * the difference is a small method or field below that the behaviour overrides.
 */

import { BaseBehavior } from './BaseBehavior';
import { greetingReplyId } from '../client/GreetingReply';
import { parseEmotionsFromResponse, appendStreamedChunk, detectEmotionPrefixAtEnd, moodOf, WAVE_MOOD } from '../ai/EmotionParser';
import { createBatchState, batchFlush } from '../ai/StreamBatcher';
import { buildBotInitiatedGreetingPrompt } from './socialRules';

/** Someone the Brick has been leading somewhere. */
export type Follower = { userId: number; name?: string; position: { x: number; y: number } };

export abstract class SpeakingBehavior extends BaseBehavior {
    /** The behaviour's name in server logs. */
    protected abstract readonly logName: string;

    /** Used for replies and the greeting after leading someone, when the owner has written no instructions. */
    protected readonly persona: string = 'You are a helpful bot.';

    /** The same, for greeting someone who has just come up (Patrol differs from its own replies here). */
    protected readonly approachPersona: string = 'You are a friendly bot.';

    /** Whether an arrival message without a mood block still records a neutral one. */
    protected readonly recordsNeutralArrival: boolean = true;

    /** True once when the Brick walked over to this person itself. */
    protected takeBotInitiatedGreeting(_playerId: number): boolean {
        return false;
    }

    /** Whether a greeting that has just been written should still be said. */
    protected canDeliverGreeting(_spaceName: string, _playerId: number): boolean {
        return true;
    }

    /** Whether a goodbye that has just been written should still be said. */
    protected canDeliverGoodbye(_spaceName: string, _playerId: number): boolean {
        return true;
    }

    /** Whether to greet at all after leading someone to a person. */
    protected canGreetAfterLeading(aiProviderRef: string | undefined): boolean {
        return !!aiProviderRef;
    }

    /** Whose memory an arrival message is made from and recorded for, or null to say nothing. */
    protected arrivalFollowerId(followers: Follower[]): number | null {
        // The first follower who is still nearby
        const nearby = this.bot?.getNearbyPlayers(100) ?? [];
        return nearby.find((p) => followers.some((f) => f.userId === p.userId))?.userId ?? null;
    }

    /** A line in the server log as a reply starts. */
    protected logReplyStart(_botId: string, _aiProviderRef: string, _chatInstructions: string, _playerMessage: string): void {}

    /** Keeps the goodbye beyond the conversation's memory, where the behaviour does so. */
    protected storeGoodbye(_botId: string, _playerId: number, _message: string): void {}

    /** Puts a line the Brick said into the saved conversation. */
    protected storeInConversation(botId: string, playerId: number, message: string): void {
        if (!this.conversationStorage) return;
        const userUuid = this.userIdToUuid.get(playerId);
        if (!userUuid) return;
        this.conversationStorage.addMessage(botId, userUuid, message, 'bot').catch(error => {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.error(`[${this.logName}] Error adding bot message to conversation storage:`, error);
            }
        });
    }

    private rememberReply(botId: string, playerId: number, message: string, spaceName: string): void {
        if (this.conversationMemory) {
            this.memoryFor(botId, playerId)?.addMessage(botId, playerId, message, 'bot', spaceName);
        }
        this.storeInConversation(botId, playerId, message);
    }

    /** Answer what a person said, streamed to them as it is written. */
    protected async generateAIResponseStream(
        spaceName: string,
        playerId: number,
        playerMessage: string,
        botId: string,
        abortSignal?: AbortSignal,
        images?: string[]
    ): Promise<void> {
        if (!this.bot || !this.aiService) {
            console.warn(`[${this.logName}] Missing required services for AI response`);
            return;
        }

        // Get bot configuration from client (stored at spawn, no HTTP request needed)
        const botConfig = this.bot.getFullConfig();
        if (!botConfig) {
            console.error(`[${this.logName}] Bot configuration not found for ${botId}`);
            return;
        }

        if (!botConfig.aiProviderRef) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.warn(`[${this.logName}] Bot ${botId} has no AI provider configured (aiProviderRef missing). Bot config:`, {
                    botId: botConfig.botId,
                    name: botConfig.name,
                    hasAiProviderRef: !!botConfig.aiProviderRef,
                });
            }
            return;
        }

        const chatInstructions = botConfig.chatInstructions || this.persona;
        this.logReplyStart(botId, botConfig.aiProviderRef, chatInstructions, playerMessage);

        // Get conversation context
        const context = this.memoryFor(botId, playerId)?.getConversationContext(botId, playerId) || '';

        // Generate streaming response
        let fullMessage = '';
        const startTime = Date.now(); // Track response time BEFORE streaming starts
        let tokensUsed = 0;
        let latency = 0;
        // Unique ID for this streamed response — used by frontend to correlate chunks
        let responseId = `bot-${botId}-player-${playerId}-${crypto.randomUUID()}`;
        // Track the current bubble id so an abort can finalize it (not a phantom)
        this.trackActiveResponseId(playerId, responseId);
        // Track whether the model has started generating the emotion block at the end
        // of the response. Once detected, stop streaming chunks to prevent raw partial
        // tags like "[EMOTION_UPDATE]" from displaying in the chat bubble.
        let emotionBlockStarted = false;
        // Deferred '[' that may be the start of [EMOTION_UPDATE] across chunk boundaries
        let pendingPrefix = '';
        const batchState = createBatchState();
        const sendBatch = (text: string) => {
            this.bot?.sendStreamMessage(spaceName, responseId, text, false);
        };

        try {
            for await (const chunk of this.withToolSteps(this.aiService.generateBotResponseStream(
                botId,
                playerId,
                playerMessage,
                chatInstructions,
                botConfig.aiProviderRef,
                spaceName,
                context,
                this.bot,
                this.adminApiService,
                abortSignal,
                images,
                'world',
                undefined,
                undefined,
                undefined,
                false,
                true // a person said it
            ), spaceName, botId, playerId, abortSignal)) {
                if (chunk.reset) {
                    if (abortSignal?.aborted) break;
                    batchFlush(batchState, sendBatch);
                    // Only finalize the pre-tool bubble if there was actual text
                    if (fullMessage) {
                        // Strip any deferred '[' that was not streamed to the frontend
                        const finalContent = pendingPrefix ? fullMessage.slice(0, -pendingPrefix.length) : fullMessage;
                        this.bot?.sendStreamMessage(spaceName, responseId, '', true, finalContent);
                    }
                    responseId = `bot-${botId}-player-${playerId}-${crypto.randomUUID()}`;
                    this.trackActiveResponseId(playerId, responseId);
                    fullMessage = '';
                    emotionBlockStarted = false;
                    pendingPrefix = '';
                    continue;
                }

                if (chunk.content) {
                    fullMessage = appendStreamedChunk(fullMessage, chunk.content);

                    // Once the model starts generating the [EMOTION_UPDATE] block
                    // (always at the end of every response), stop streaming chunks
                    // to the frontend — partial tags show as raw text.
                    if (emotionBlockStarted) {
                        continue;
                    }
                    // Check for [EM both within current chunk AND across chunk boundaries.
                    // With true per-chunk streaming, the provider may split [EMOTION_UPDATE]
                    // across two tokens (e.g. "[" then "EMOTION_UPDATE]...").
                    const emInChunk = chunk.content.includes('[EMOTION_UPDATE');
                    const emInFull = fullMessage.includes('[EMOTION_UPDATE');
                    if (emInChunk || emInFull) {
                        emotionBlockStarted = true;
                        pendingPrefix = ''; // discard — it's part of [EMOTION_UPDATE]
                        if (emInChunk) {
                            const emotionIdx = chunk.content.indexOf('[EMOTION_UPDATE');
                            const beforeEmotion = chunk.content.substring(0, emotionIdx);
                            if (beforeEmotion.trim()) {
                                batchFlush(batchState, sendBatch);
                                this.bot?.sendStreamMessage(spaceName, responseId, beforeEmotion, false);
                            }
                        }
                        // else: [EM spans chunk boundary — the "[" was already sent in a
                        // prior chunk. Don't send anything extra, just stop forwarding.
                        continue;
                    }

                    // Check if this chunk ends with a prefix of [EMOTION_UPDATE — defer it
                    const combinedContent = pendingPrefix + chunk.content;
                    const deferredLen = detectEmotionPrefixAtEnd(combinedContent);
                    if (deferredLen > 0) {
                        pendingPrefix = combinedContent.slice(-deferredLen);
                        const contentToStream = combinedContent.slice(0, -deferredLen);
                        if (contentToStream) {
                            this.bot?.sendStreamMessage(spaceName, responseId, contentToStream, false);
                        }
                        continue;
                    }

                    // Flush any previously deferred prefix — not the start of [EMOTION_UPDATE]
                    const contentToStream = pendingPrefix + chunk.content;
                    pendingPrefix = '';

                    // Stream each content chunk directly to the frontend as it arrives
                    this.bot?.sendStreamMessage(spaceName, responseId, contentToStream, false);
                }

                // Extract token usage and latency from chunk metadata
                if ((chunk as any).tokensUsed) {
                    tokensUsed = (chunk as any).tokensUsed;
                }
                if (chunk.metadata?.tokensUsed) {
                    tokensUsed = chunk.metadata.tokensUsed;
                }
                if (chunk.metadata?.latency) {
                    latency = chunk.metadata.latency;
                }

                // A reply limit (#1159): no AI was called; only this person sees the fixed card
                if (chunk.replyLimit) this.showReplyLimit(spaceName, playerId, chunk.replyLimit);
                if (chunk.done) {
                    batchFlush(batchState, sendBatch);
                    // Stop typing indicator
                    this.bot?.stopTyping(spaceName);

                    // Calculate response time (use latency from metadata if available, otherwise calculate)
                    const responseTime = latency || (Date.now() - startTime);

                    // Parse emotions from AI response (unified emotion system)
                    const parsedResponse = parseEmotionsFromResponse(fullMessage);
                    // The bot judged that this person is done talking with it (#1670): their window ends and nothing is said, whatever was written
                    const personDone = this.personIsDone(spaceName, playerId, parsedResponse.emotions);
                    let processedMessage = personDone ? '' : parsedResponse.cleanedResponse;

                    // Update emotions from AI analysis
                    if (parsedResponse.emotions && this.conversationMemory) {
                        this.memoryFor(botId, playerId)?.updateEmotionsFromAI(botId, playerId, parsedResponse.emotions);
                    } else if (!parsedResponse.emotions && this.conversationMemory && processedMessage.trim()) {
                        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                            console.log(`[${this.logName}] AI omitted emotion block, using neutral fallback`);
                        }
                        this.memoryFor(botId, playerId)?.updateEmotionsFromAI(botId, playerId, {
                            personSentiment: 0,
                            isInsult: false,
                            insultSeverity: 0,
                            context: 'neutral',
                        });
                    }

                    if (this.responseProcessor && processedMessage.trim()) {
                        // Pass responseTime and tokenUsage to ResponseProcessor so it can include them in ONE metric record
                        const tokenUsage = tokensUsed > 0 ? {
                            prompt: chunk.metadata?.promptTokens || Math.floor(tokensUsed * 0.7),
                            completion: chunk.metadata?.completionTokens || Math.floor(tokensUsed * 0.3),
                            total: tokensUsed
                        } : undefined;

                        // Note: Emotions already parsed above, use processedMessage (cleaned response)
                        let processed = this.responseProcessor.processResponse(
                            botId,
                            playerId,
                            processedMessage,
                            chatInstructions,
                            responseTime,
                            tokenUsage
                        );
                        processedMessage = processed.cleaned;

                        // If high repetition detected (score >= 0.85), block and regenerate (up to 3 attempts)
                        // Lower threshold catches near-duplicates like "*snorts* response" vs "*grunts* response"
                        const regenResult = await this.regenerateOnRepetition({
                            botId,
                            playerId,
                            playerMessage,
                            chatInstructions,
                            aiProviderRef: botConfig.aiProviderRef,
                            spaceName,
                            context,
                            abortSignal,
                            processed,
                            processedMessage,
                            fullMessage,
                            responseTime,
                            tokenUsage,
                            responseId,
                            debugLabel: this.logName,
                            images,
                        });
                        processed = regenResult.processed;
                        processedMessage = regenResult.processedMessage;
                        responseId = regenResult.responseId;
                    }

                    // Metrics are now recorded in ResponseProcessor (combined into one record)
                    // No need to record separately here - prevents duplicate metrics

                    // Send processed message via stream final chunk
                    if (processedMessage.trim()) {
                        // Send the final chunk with the complete cleaned message
                        this.bot?.sendStreamMessage(spaceName, responseId, '', true, processedMessage, false, undefined, false, undefined, moodOf(parsedResponse.emotions));

                        this.rememberReply(botId, playerId, processedMessage, spaceName);
                    } else {
                        // Response contained only emotion/control blocks — finalize with empty content to close bubble
                        // A wave on the bot's box when the person said they are done; otherwise nothing to show
                        this.bot?.sendStreamMessage(spaceName, responseId, '', true, '', false, undefined, false, undefined, personDone ? WAVE_MOOD : undefined);
                    }
                    break;
                }
            }
        } catch (error) {
            // User cancelled/updated mid-stream: the interruption handler already
            // sent its own acknowledgment. Do not surface a confusing error bubble.
            if (abortSignal?.aborted) return;
            console.error(`[${this.logName}] AI error:`, error);
            // Stop typing indicator on error
            this.bot?.stopTyping(spaceName);
            // Finalize the stream as error instead of sending a separate chat message
            this.bot?.sendStreamMessage(spaceName, responseId, '', false, '', true, "I'm having trouble processing that. Could you rephrase?");
        }
    }

    /** Greet a person who is here. */
    protected async generateAIGreeting(
        spaceName: string,
        playerId: number,
        botId: string
    ): Promise<void> {
        if (!this.bot) {
            return;
        }

        // Whether the bot walked over to this player itself (consumed: one greeting per approach)
        const initiatedByBot = this.takeBotInitiatedGreeting(playerId);

        // Get bot configuration from client (stored at spawn, no HTTP request needed)
        const botConfig = this.bot.getFullConfig();
        if (!this.aiService || !botConfig?.aiProviderRef) {
            // No AI provider configured: the bot stays silent
            return;
        }

        // Greeting is a chat too: a person the owner refused is not greeted (and the AI is not asked)
        if (!(await this.bot.mayGreet(spaceName, playerId))) {
            return;
        }

        // Get conversation context (includes memory, emotions, relationship history)
        // This context includes previous conversations, emotional state, and relationship history
        // The AI will use this to remember bad interactions and respond appropriately
        const context = this.memoryFor(botId, playerId)?.getConversationContext(botId, playerId) || '';
        const playerName = this.resolvePlayerName(botId, playerId, this.memoryFor(botId, playerId), spaceName);

        // Generate natural response using AI - not a greeting, just respond naturally
        // The context will inform the AI about previous interactions, emotions, and relationship state
        let fullMessage = '';
        let greetingResponseId = greetingReplyId(botId, playerId);

        try {
            // Natural prompt: person approached, respond naturally based on context
            // The AI has access to memory (if they've met before), map context, and can assess the situation
            // It should respond naturally, not ask meta questions
            const hasContext = context.length > 0;

            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[${this.logName}] generateAIGreeting: context.length=${context.length}, hasContext=${hasContext}`);
                if (hasContext) {
                    console.log(`[${this.logName}] Context preview: ${context.substring(0, 200)}...`);
                }
            }

            const playerMessage = initiatedByBot
                ? buildBotInitiatedGreetingPrompt(playerName, hasContext)
                : hasContext
                ? playerName
                    ? `${playerName} just approached you. ⚠️ CRITICAL: This is NOT your first meeting with them. You have history. Past conversations, shared experiences, and a relationship. DO NOT treat this like meeting a stranger or someone new. Greet them based on your shared memories and past interactions, naturally like greeting someone familiar.`
                    : `They just approached you again. ⚠️ CRITICAL: This is NOT your first meeting with them. You have history. Past conversations, shared experiences, and a relationship. DO NOT treat this like meeting a stranger or someone new. Greet them based on your shared memories and past interactions, naturally like greeting someone familiar.`
                : playerName
                    ? `${playerName} just approached you. Greet them naturally.`
                    : `Someone just approached you. Greet them naturally.`;

            // Start typing indicator
            this.bot?.startTyping(spaceName);

            let emotionBlockStarted = false;
            // Deferred '[' that may be the start of [EMOTION_UPDATE] across chunk boundaries
            let pendingPrefix = '';
            for await (const chunk of this.withToolSteps(this.aiService.generateGreetingStream(
                botId,
                playerId,
                playerMessage,
                botConfig.chatInstructions || `${this.approachPersona} Respond naturally when someone approaches you.`,
                botConfig.aiProviderRef,
                spaceName,
                context,
                this.bot,
                this.adminApiService
            ), spaceName, botId, playerId, undefined)) {
                if (chunk.reset) {
                    if (fullMessage) {
                        // Strip any deferred '[' that was not streamed to the frontend
                        const finalContent = pendingPrefix ? fullMessage.slice(0, -pendingPrefix.length) : fullMessage;
                        this.bot?.sendStreamMessage(spaceName, greetingResponseId, "", true, finalContent);
                    }
                    greetingResponseId = greetingReplyId(botId, playerId);
                    fullMessage = "";
                    emotionBlockStarted = false;
                    pendingPrefix = '';
                    continue;
                }
                if (chunk.content) {
                    fullMessage = appendStreamedChunk(fullMessage, chunk.content);

                    // Stop forwarding when emotion block starts
                    if (emotionBlockStarted) {
                        continue;
                    }
                    const emInChunk = chunk.content.includes('[EMOTION_UPDATE');
                    const emInFull = fullMessage.includes('[EMOTION_UPDATE');
                    if (emInChunk || emInFull) {
                        emotionBlockStarted = true;
                        pendingPrefix = ''; // discard — it's part of [EMOTION_UPDATE]
                        if (emInChunk) {
                            const emotionIdx = chunk.content.indexOf('[EMOTION_UPDATE');
                            const beforeEmotion = chunk.content.substring(0, emotionIdx);
                            if (beforeEmotion.trim()) {
                                this.bot?.sendStreamMessage(spaceName, greetingResponseId, beforeEmotion, false);
                            }
                        }
                        continue;
                    }

                    // Check if this chunk ends with a prefix of [EMOTION_UPDATE — defer it
                    const combinedContent = pendingPrefix + chunk.content;
                    const deferredLen = detectEmotionPrefixAtEnd(combinedContent);
                    if (deferredLen > 0) {
                        pendingPrefix = combinedContent.slice(-deferredLen);
                        const contentToStream = combinedContent.slice(0, -deferredLen);
                        if (contentToStream) {
                            this.bot?.sendStreamMessage(spaceName, greetingResponseId, contentToStream, false);
                        }
                        continue;
                    }

                    // Flush any previously deferred prefix — not the start of [EMOTION_UPDATE]
                    const contentToStream = pendingPrefix + chunk.content;
                    pendingPrefix = '';

                    // Forward chunk to frontend
                    this.bot?.sendStreamMessage(spaceName, greetingResponseId, contentToStream, false);
                }

                if (chunk.done) {
                    // Parse emotions and clean the message
                    const parsedResponse = parseEmotionsFromResponse(fullMessage);
                    let cleanedMessage = parsedResponse.cleanedResponse;

                    // Update emotions from AI analysis
                    if (parsedResponse.emotions && this.conversationMemory) {
                        this.memoryFor(botId, playerId)?.updateEmotionsFromAI(botId, playerId, parsedResponse.emotions);
                    } else if (!parsedResponse.emotions && this.conversationMemory && cleanedMessage.trim()) {
                        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                            console.log(`[${this.logName}] AI omitted emotion block, using neutral fallback`);
                        }
                        this.memoryFor(botId, playerId)?.updateEmotionsFromAI(botId, playerId, {
                            personSentiment: 0,
                            isInsult: false,
                            insultSeverity: 0,
                            context: 'neutral',
                        });
                    }

                    // Clean with ResponseProcessor if available
                    if (this.responseProcessor && cleanedMessage.trim()) {
                        const chatInstructions = botConfig.chatInstructions || `${this.approachPersona} Respond naturally when someone approaches you.`;
                        const processed = this.responseProcessor.processResponse(
                            botId,
                            playerId,
                            cleanedMessage,
                            chatInstructions
                        );
                        cleanedMessage = processed.cleaned;
                    }

                    // Send response
                    if (cleanedMessage.trim()) {
                        if (this.bot && this.canDeliverGreeting(spaceName, playerId)) {
                            this.bot?.sendStreamMessage(spaceName, greetingResponseId, '', true, cleanedMessage.trim(), false, undefined, false, undefined, moodOf(parsedResponse.emotions));
                            // Record bot's message in memory
                            this.memoryFor(botId, playerId)?.addMessage(botId, playerId, cleanedMessage.trim(), 'bot', spaceName);
                        }
                    } else {
                        this.bot?.sendStreamMessage(spaceName, greetingResponseId, '', true, '');
                    }
                    break;
                }
            }
        } catch (error) {
            console.error(`[${this.logName}] AI greeting error:`, error);
            this.bot?.sendStreamMessage(spaceName, greetingResponseId, '', true, '');
        } finally {
            // Stop typing indicator regardless of how the stream ended
            this.bot?.stopTyping(spaceName);
        }
    }

    /**
     * Generate AI greeting with special context for leading completion
     */
    protected async generateAIGreetingWithLeadingContext(
        spaceName: string,
        playerId: number,
        botId: string,
        followerUuid: string | null
    ): Promise<void> {
        if (!this.bot || !this.aiService) {
            return;
        }

        // Get bot configuration from client (stored at spawn, no HTTP request needed)
        const botConfig = this.bot.getFullConfig();
        if (!botConfig) {
            console.warn(`[${this.logName}] No bot config available for greeting`);
            return;
        }
        if (!this.canGreetAfterLeading(botConfig.aiProviderRef)) {
            return;
        }

        // Get conversation context
        const context = this.memoryFor(botId, playerId)?.getConversationContext(botId, playerId) || '';

        let fullMessage = '';
        let greetingResponseId = greetingReplyId(botId, playerId);
        try {
            // Special prompt for leading completion
            const leadingContext = followerUuid === 'group'
                ? 'You just guided a group of people to this person. They asked about them. Let them know you\'ve brought the people who wanted to talk with them.'
                : 'You just guided someone to this person. They asked about them. Let them know you\'ve brought the person who wanted to talk with them.';

            const playerMessage = leadingContext;

            // Start typing indicator
            this.bot?.startTyping(spaceName);

            let emotionBlockStarted = false;
            // Deferred '[' that may be the start of [EMOTION_UPDATE] across chunk boundaries
            let pendingPrefix = '';
            for await (const chunk of this.withToolSteps(this.aiService.generateGreetingStream(
                botId,
                playerId,
                playerMessage,
                botConfig.chatInstructions || `${this.persona} Respond naturally when someone approaches you.`,
                botConfig.aiProviderRef,
                spaceName,
                context,
                this.bot,
                this.adminApiService
            ), spaceName, botId, playerId, undefined)) {
                if (chunk.content) {
                    fullMessage = appendStreamedChunk(fullMessage, chunk.content);

                    // Stop forwarding when emotion block starts
                    if (emotionBlockStarted) {
                        continue;
                    }
                    const emInChunk = chunk.content.includes('[EMOTION_UPDATE');
                    const emInFull = fullMessage.includes('[EMOTION_UPDATE');
                    if (emInChunk || emInFull) {
                        emotionBlockStarted = true;
                        pendingPrefix = ''; // discard — it's part of [EMOTION_UPDATE]
                        if (emInChunk) {
                            const emotionIdx = chunk.content.indexOf('[EMOTION_UPDATE');
                            const beforeEmotion = chunk.content.substring(0, emotionIdx);
                            if (beforeEmotion.trim()) {
                                this.bot?.sendStreamMessage(spaceName, greetingResponseId, beforeEmotion, false);
                            }
                        }
                        continue;
                    }

                    // Check if this chunk ends with a prefix of [EMOTION_UPDATE — defer it
                    const combinedContent = pendingPrefix + chunk.content;
                    const deferredLen = detectEmotionPrefixAtEnd(combinedContent);
                    if (deferredLen > 0) {
                        pendingPrefix = combinedContent.slice(-deferredLen);
                        const contentToStream = combinedContent.slice(0, -deferredLen);
                        if (contentToStream) {
                            this.bot?.sendStreamMessage(spaceName, greetingResponseId, contentToStream, false);
                        }
                        continue;
                    }

                    // Flush any previously deferred prefix — not the start of [EMOTION_UPDATE]
                    const contentToStream = pendingPrefix + chunk.content;
                    pendingPrefix = '';

                    // Forward chunk to frontend
                    this.bot?.sendStreamMessage(spaceName, greetingResponseId, contentToStream, false);
                }

                if (chunk.done) {
                    // Parse emotions and clean the message
                    const parsedResponse = parseEmotionsFromResponse(fullMessage);
                    let cleanedMessage = parsedResponse.cleanedResponse;

                    // Update emotions from AI analysis
                    if (parsedResponse.emotions && this.conversationMemory) {
                        this.memoryFor(botId, playerId)?.updateEmotionsFromAI(botId, playerId, parsedResponse.emotions);
                    } else if (!parsedResponse.emotions && this.conversationMemory && cleanedMessage.trim()) {
                        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                            console.log(`[${this.logName}] AI omitted emotion block, using neutral fallback`);
                        }
                        this.memoryFor(botId, playerId)?.updateEmotionsFromAI(botId, playerId, {
                            personSentiment: 0,
                            isInsult: false,
                            insultSeverity: 0,
                            context: 'neutral',
                        });
                    }

                    // Clean with ResponseProcessor if available
                    if (this.responseProcessor && cleanedMessage.trim()) {
                        const chatInstructions = botConfig.chatInstructions || 'You are a helpful bot. Respond naturally when someone approaches you.';
                        const processed = this.responseProcessor.processResponse(
                            botId,
                            playerId,
                            cleanedMessage,
                            chatInstructions
                        );
                        cleanedMessage = processed.cleaned;
                    }

                    // Send response
                    if (cleanedMessage.trim()) {
                        if (this.bot && this.canDeliverGreeting(spaceName, playerId)) {
                            this.bot?.sendStreamMessage(spaceName, greetingResponseId, '', true, cleanedMessage.trim(), false, undefined, false, undefined, moodOf(parsedResponse.emotions));
                            // Record bot's message in memory
                            this.memoryFor(botId, playerId)?.addMessage(botId, playerId, cleanedMessage.trim(), 'bot', spaceName);
                        }
                    } else {
                        this.bot?.sendStreamMessage(spaceName, greetingResponseId, '', true, '');
                    }
                    // After greeting, send goodbye message and return
                    this.sendGoodbyeAndReturn(spaceName, playerId, botId, 'person').catch(error => {
                        console.error(`[${this.logName}] Error sending goodbye and returning:`, error);
                    });
                    break;
                }
            }
        } catch (error) {
            console.error(`[${this.logName}] AI leading completion greeting error:`, error);
            this.bot?.sendStreamMessage(spaceName, greetingResponseId, '', true, '');
        } finally {
            // Stop typing indicator regardless of how the stream ended
            this.bot?.stopTyping(spaceName);
        }
    }

    /**
     * Send goodbye message and return to start position
     */
    protected async sendGoodbyeAndReturn(spaceName: string, playerId: number, botId: string, destinationType: 'person' | 'area'): Promise<void> {
        if (!this.bot || !this.aiService) {
            this.returnAfterLeading();
            return;
        }

        const botConfig = this.bot.getFullConfig();
        if (!botConfig?.aiProviderRef) {
            this.returnAfterLeading();
            return;
        }

        const context = this.memoryFor(botId, playerId)?.getConversationContext(botId, playerId) || '';
        const destinationText = destinationType === 'person' ? 'this person' : 'the destination';

        let fullMessage = '';
        let goodbyeResponseId: string | undefined;
        try {
            const goodbyePrompt = `You've arrived at ${destinationText}. It was nice talking to them. Say goodbye and that you'll see them soon.`;

            goodbyeResponseId = `bot-${botId}-player-${playerId}-${crypto.randomUUID()}`;
            let emotionBlockStarted = false;
            // Deferred '[' that may be the start of [EMOTION_UPDATE] across chunk boundaries
            let pendingPrefix = '';
            for await (const chunk of this.withToolSteps(this.aiService.generateBotResponseStream(
                botId,
                playerId,
                goodbyePrompt,
                botConfig.chatInstructions || 'You are a helpful bot.',
                botConfig.aiProviderRef,
                spaceName,
                context,
                this.bot,
                this.adminApiService
            ), spaceName, botId, playerId, undefined)) {
                if (chunk.reset) {
                    if (fullMessage) {
                        const finalContent = pendingPrefix ? fullMessage.slice(0, -pendingPrefix.length) : fullMessage;
                        this.bot?.sendStreamMessage(spaceName, goodbyeResponseId, '', true, finalContent);
                    }
                    goodbyeResponseId = `bot-${botId}-player-${playerId}-${crypto.randomUUID()}`;
                    fullMessage = '';
                    emotionBlockStarted = false;
                    pendingPrefix = '';
                    continue;
                }
                if (chunk.content) {
                    fullMessage = appendStreamedChunk(fullMessage, chunk.content);

                    // Stop forwarding when emotion block starts
                    if (emotionBlockStarted) {
                        continue;
                    }
                    const emInChunk = chunk.content.includes('[EMOTION_UPDATE');
                    const emInFull = fullMessage.includes('[EMOTION_UPDATE');
                    if (emInChunk || emInFull) {
                        emotionBlockStarted = true;
                        pendingPrefix = ''; // discard — it's part of [EMOTION_UPDATE]
                        if (emInChunk) {
                            const emotionIdx = chunk.content.indexOf('[EMOTION_UPDATE');
                            const beforeEmotion = chunk.content.substring(0, emotionIdx);
                            if (beforeEmotion.trim()) {
                                this.bot?.sendStreamMessage(spaceName, goodbyeResponseId, beforeEmotion, false);
                            }
                        }
                        continue;
                    }

                    // If this chunk ends with '[', defer the bracket — it may be the
                    // start of [EMOTION_UPDATE] across chunk boundaries.
                    const combinedContent = pendingPrefix + chunk.content;
                    const deferredLen = detectEmotionPrefixAtEnd(combinedContent);
                    if (deferredLen > 0) {
                        pendingPrefix = combinedContent.slice(-deferredLen);
                        const contentToStream = combinedContent.slice(0, -deferredLen);
                        if (contentToStream) {
                            this.bot?.sendStreamMessage(spaceName, goodbyeResponseId, contentToStream, false);
                        }
                        continue;
                    }

                    // Flush any previously deferred prefix — not the start of [EMOTION_UPDATE]
                    const contentToStream = pendingPrefix + chunk.content;
                    pendingPrefix = '';

                    // Forward chunk to frontend
                    this.bot?.sendStreamMessage(spaceName, goodbyeResponseId, contentToStream, false);
                }

                if (chunk.done) {
                    // Parse emotions and clean the message
                    const parsedResponse = parseEmotionsFromResponse(fullMessage);
                    let cleanedMessage = parsedResponse.cleanedResponse;

                    // Update emotions from AI analysis
                    if (parsedResponse.emotions && this.conversationMemory) {
                        this.memoryFor(botId, playerId)?.updateEmotionsFromAI(botId, playerId, parsedResponse.emotions);
                    } else if (!parsedResponse.emotions && this.conversationMemory && cleanedMessage.trim()) {
                        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                            console.log(`[${this.logName}] AI omitted emotion block, using neutral fallback`);
                        }
                        this.memoryFor(botId, playerId)?.updateEmotionsFromAI(botId, playerId, {
                            personSentiment: 0,
                            isInsult: false,
                            insultSeverity: 0,
                            context: 'neutral',
                        });
                    }

                    // Clean with ResponseProcessor if available
                    if (this.responseProcessor && cleanedMessage.trim()) {
                        const chatInstructions = botConfig.chatInstructions || 'You are a helpful bot.';
                        const processed = this.responseProcessor.processResponse(
                            botId,
                            playerId,
                            cleanedMessage,
                            chatInstructions
                        );
                        cleanedMessage = processed.cleaned;
                    }

                    if (cleanedMessage.trim()) {
                        if (this.bot && this.canDeliverGoodbye(spaceName, playerId)) {
                            this.bot?.sendStreamMessage(spaceName, goodbyeResponseId, '', true, cleanedMessage.trim(), false, undefined, false, undefined, moodOf(parsedResponse.emotions));
                            this.memoryFor(botId, playerId)?.addMessage(botId, playerId, cleanedMessage.trim(), 'bot', spaceName);
                            this.storeGoodbye(botId, playerId, cleanedMessage.trim());
                        }
                    } else {
                        this.bot?.sendStreamMessage(spaceName, goodbyeResponseId, '', true, '');
                    }
                    break;
                }
            }
        } catch (error) {
            console.error(`[${this.logName}] Error generating goodbye message:`, error);
            this.bot?.sendStreamMessage(spaceName, goodbyeResponseId, '', true, '');
        }

        // Return to start position after sending message
        this.returnAfterLeading();
    }

    /** Tell the people who were led to an area that they are there, and say goodbye. */
    protected async sendAreaArrivalMessage(areaName: string, followers: Follower[]): Promise<void> {
        await this.sendArrivalMessage('area', areaName, followers);
    }

    /** The same, for people who were led to a person. */
    protected async sendPersonArrivalMessage(personName: string, followers: Follower[]): Promise<void> {
        await this.sendArrivalMessage('person', personName, followers);
    }

    /** Sends one message to the space: all followers in it receive it. */
    private async sendArrivalMessage(kind: 'area' | 'person', destination: string, followers: Follower[]): Promise<void> {
        const method = kind === 'area' ? 'sendAreaArrivalMessage' : 'sendPersonArrivalMessage';
        if (!this.bot || !this.aiService || followers.length === 0) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.warn(`[${this.logName}] ${method}: Missing bot/aiService or no followers`);
            }
            return;
        }

        // Get the current space - prefer conversation spaces over world spaces
        const currentSpaces = this.bot.getCurrentSpaces();
        // Filter out world spaces (like "allWorldUser") and prefer conversation spaces
        const conversationSpaces = currentSpaces.filter(space => !space.includes('allWorldUser') && space.includes('#'));
        const spaceName = conversationSpaces.length > 0
            ? conversationSpaces[0]
            : (currentSpaces.length > 0 ? currentSpaces[0] : this.leadingSpaceName);
        if (!spaceName) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.warn(`[${this.logName}] ${method}: Bot not in any space (currentSpaces=${currentSpaces.length}, leadingSpaceName=${this.leadingSpaceName})`);
            }
            return;
        }

        const botConfig = this.bot.getFullConfig();
        if (!botConfig?.aiProviderRef) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.warn(`[${this.logName}] ${method}: No AI provider configured`);
            }
            return;
        }

        const botId = this.bot.getBotId();
        const followerUserId = this.arrivalFollowerId(followers);
        if (followerUserId === null) {
            // No followers nearby, skip
            return;
        }
        const theirTurn = this.heldTurn(followerUserId);

        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[${this.logName}] ${method}: spaceName=${spaceName}, followerUserId=${followerUserId}, destination=${destination}`);
        }

        this.isSendingGoodbye = true;

        let arrivalResponseId = '';
        let fullMessage = '';

        try {
            const context = theirTurn(() => this.memoryFor(botId, followerUserId)?.getConversationContext(botId, followerUserId)) || '';
            const place = kind === 'area' ? `the ${destination} area` : destination;
            const arrivalPrompt = `You just guided ${followers.length > 1 ? 'a group of people' : 'someone'} to ${place}. Let them know you've arrived at the destination, it was nice talking to them, and you'll see them soon. Then say goodbye.`;

            // Start typing indicator
            this.bot?.startTyping(spaceName);

            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[${this.logName}] ${method}: Generating AI response...`);
            }

            arrivalResponseId = `bot-${botId}-player-${followerUserId}-${crypto.randomUUID()}`;
            let emotionBlockStarted = false;
            // Deferred '[' that may be the start of [EMOTION_UPDATE] across chunk boundaries
            let pendingPrefix = '';
            for await (const chunk of this.withToolSteps(this.aiService.generateBotResponseStream(
                botId,
                followerUserId,
                arrivalPrompt,
                botConfig.chatInstructions || 'You are a helpful bot.',
                botConfig.aiProviderRef,
                spaceName,
                context,
                this.bot,
                this.adminApiService
            ), spaceName, botId, followerUserId, undefined)) {
                if (chunk.reset) {
                    if (fullMessage) {
                        const finalContent = pendingPrefix ? fullMessage.slice(0, -pendingPrefix.length) : fullMessage;
                        this.bot?.sendStreamMessage(spaceName, arrivalResponseId, '', true, finalContent);
                    }
                    arrivalResponseId = `bot-${botId}-player-${followerUserId}-${crypto.randomUUID()}`;
                    fullMessage = '';
                    emotionBlockStarted = false;
                    pendingPrefix = '';
                    continue;
                }
                if (chunk.content) {
                    fullMessage = appendStreamedChunk(fullMessage, chunk.content);

                    if (emotionBlockStarted) {
                        continue;
                    }
                    const emInChunk = chunk.content.includes('[EMOTION_UPDATE');
                    const emInFull = fullMessage.includes('[EMOTION_UPDATE');
                    if (emInChunk || emInFull) {
                        emotionBlockStarted = true;
                        pendingPrefix = ''; // discard — it's part of [EMOTION_UPDATE]
                        if (emInChunk) {
                            const emotionIdx = chunk.content.indexOf('[EMOTION_UPDATE');
                            const beforeEmotion = chunk.content.substring(0, emotionIdx);
                            if (beforeEmotion.trim()) {
                                this.bot?.sendStreamMessage(spaceName, arrivalResponseId, beforeEmotion, false);
                            }
                        }
                        continue;
                    }

                    /*
                     * Check if chunk ends with a prefix of [EMOTION_UPDATE.
                     * With per-chunk streaming, the provider may split the tag at any
                     * character boundary (e.g. "[EMOTIO" / "N_UPDATE..."). Defer the
                     * matching suffix until we can confirm or reject the full tag.
                     */
                    const combinedContent = pendingPrefix + chunk.content;
                    const deferredLen = detectEmotionPrefixAtEnd(combinedContent);
                    if (deferredLen > 0) {
                        pendingPrefix = combinedContent.slice(-deferredLen);
                        const contentToStream = combinedContent.slice(0, -deferredLen);
                        if (contentToStream) {
                            this.bot?.sendStreamMessage(spaceName, arrivalResponseId, contentToStream, false);
                        }
                        continue;
                    }

                    // Flush any previously deferred prefix — not the start of [EMOTION_UPDATE]
                    const contentToStream = pendingPrefix + chunk.content;
                    pendingPrefix = '';

                    this.bot?.sendStreamMessage(spaceName, arrivalResponseId, contentToStream, false);
                }

                if (chunk.done) {
                    if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                        console.log(`[${this.logName}] ${method}: Stream completed`);
                    }

                    // Parse emotions and clean the message
                    const parsedResponse = parseEmotionsFromResponse(fullMessage);
                    let cleanedMessage = parsedResponse.cleanedResponse;

                    // Update emotions from AI analysis
                    if (parsedResponse.emotions && this.conversationMemory) {
                        theirTurn(() => this.memoryFor(botId, followerUserId)?.updateEmotionsFromAI(botId, followerUserId, parsedResponse.emotions));
                    } else if (!parsedResponse.emotions && this.recordsNeutralArrival && this.conversationMemory && cleanedMessage.trim()) {
                        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                            console.log(`[${this.logName}] AI omitted emotion block, using neutral fallback`);
                        }
                        theirTurn(() => this.memoryFor(botId, followerUserId)?.updateEmotionsFromAI(botId, followerUserId, {
                            personSentiment: 0,
                            isInsult: false,
                            insultSeverity: 0,
                            context: 'neutral',
                        }));
                    }

                    // Clean with ResponseProcessor if available
                    if (this.responseProcessor && cleanedMessage.trim()) {
                        const chatInstructions = botConfig.chatInstructions || 'You are a helpful bot.';
                        const processed = this.responseProcessor.processResponse(
                            botId,
                            followerUserId,
                            cleanedMessage,
                            chatInstructions
                        );
                        cleanedMessage = processed.cleaned;
                    }

                    if (cleanedMessage.trim()) {
                        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                            console.log(`[${this.logName}] ${method}: Sending message to space: "${cleanedMessage.trim()}"`);
                        }
                        this.bot?.sendStreamMessage(spaceName, arrivalResponseId, '', true, cleanedMessage.trim(), false, undefined, false, undefined, moodOf(parsedResponse.emotions));
                        // Store in memory for the first follower (representative of the group)
                        theirTurn(() => this.memoryFor(botId, followerUserId)?.addMessage(botId, followerUserId, cleanedMessage.trim(), 'bot', spaceName));
                    } else {
                        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                            console.warn(`[${this.logName}] ${method}: Generated message is empty`);
                        }
                        // Finalize with empty content to prevent stream leak on frontend
                        this.bot?.sendStreamMessage(spaceName, arrivalResponseId, '', true, '');
                    }
                    break;
                }
            }

            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                if (!fullMessage.trim()) {
                    console.warn(`[${this.logName}] ${method}: Stream ended without chunk.done=true or message is empty`);
                }
            }
        } catch (error) {
            console.error(`[${this.logName}] Error generating ${kind} arrival message:`, error);
            this.bot?.sendStreamMessage(spaceName, arrivalResponseId, '', true, '');
        } finally {
            // Stop typing indicator regardless of how the stream ended
            this.bot?.stopTyping(spaceName);
            this.isSendingGoodbye = false;
            await this.bot.leaveAllSpaces();
        }
    }
}

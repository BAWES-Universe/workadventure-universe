/**
 * IdleBehavior - Bot stands in place and responds to interactions
 */

import type { ChatUpload } from '../services/ChatFiles';
import { BaseBehavior, type BehaviorConfig } from './BaseBehavior';
import { SpeakingBehavior, type Follower } from './SpeakingBehavior';
import type { SpaceUser } from '@workadventure/messages';
import { ConversationMemory } from '../memory/ConversationMemory';
import { BotClient } from '../client/BotClient';
import type { Heard } from '../memory/Heard';

export interface IdleBehaviorConfig extends BehaviorConfig {
    type: 'idle';
    // assignedSpace is inherited from BehaviorConfig
    // For idle bots: radius=0 means they won't move
    responseRadius: number; // Distance to respond to players
    greetingMessages: string[]; // Random greetings
    idleAnimations?: string[]; // Idle animations to play
    animationInterval?: number; // Milliseconds between animations
    conversationHistorySize?: number; // Size of conversation history to keep
}

export class IdleBehavior extends SpeakingBehavior {
    protected readonly logName: string = 'IdleBehavior';
    protected readonly approachPersona: string = 'You are a helpful bot.';

    private lastAnimationTime: number = 0;
    private greetedPlayers: Set<number> = new Set();

    constructor(config: IdleBehaviorConfig) {
        super(config);
        // ConversationMemory will be set by BotManager via setConversationMemory
    }
    
    /**
     * Set user UUID in conversation memory (called from BaseBehavior when user joins space)
     */
    protected setUserUuidInMemory(botId: string, userId: number, userUuid: string, isLogged: boolean): void {
        if (this.conversationMemory && 'setUserUuid' in this.conversationMemory) {
            (this.conversationMemory as any).setUserUuid(botId, userId, userUuid, isLogged);
        }
    }

    update(deltaTime: number): void {
        if (!this.bot) return;

        const config = this.config as IdleBehaviorConfig;
        const currentTime = Date.now();

        // A summon ends when its person has left or walked off, even if they send no more moves
        if (this.isSummoned) {
            this.endSummonIfPersonAway();
        }

        // If bot is summoned or leading, allow movement (idle bots can move when summoned or leading)
        if (this.isSummoned || this.isLeading) {
            // When leading, get the target from leadingTarget instead of summonedPlayerUuid
            const botPos = this.bot.getState().getPosition();
            let targetPos: { x: number; y: number } | null = null;
            
            if (this.isLeading && this.leadingTarget) {
                // When leading, use the leading target position
                targetPos = this.leadingTarget.position;
            } else if (this.isSummoned && this.summonedPlayerUuid) {
                // When summoned, use the summoned player position
                targetPos = this.getSummonedPlayerPosition();
            }
            
            if (targetPos) {
                const dx = targetPos.x - botPos.x;
                const dy = targetPos.y - botPos.y;
                const distance = Math.sqrt(dx * dx + dy * dy);
                
                // If we're close to the target (< 50px), stop and wait for bubble to initiate
                // This allows the bubble to form naturally when player is nearby
                if (distance < 50) {
                    // Stop moving and face the target
                    if (this.bot.getIsFollowingPath()) {
                        this.bot.cancelPathfinding();
                    }
                    this.bot.stop();
                    
                    // The arrival is said once per trip: later ticks at the target only keep facing it. While an earlier goodbye is still being made, the claim is kept for this trip (the check is first, so it is not used up)
                    if (this.isLeading && this.leadingTarget && (this.isSendingGoodbye || !this.claimArrival())) {
                        this.facePosition(targetPos);
                        this.onBotPositionUpdated();
                        return;
                    }
                    
                    // If leading to a person, leave current space and move one step closer to trigger bubble, then end leading
                    if (this.isLeading && this.leadingTarget?.type === 'person') {
                        // Leading to a person - send goodbye message to follower, then return
                        // Prevent multiple concurrent calls
                        if (this.isSendingGoodbye) {
                            return;
                        }
                        
                        const targetPersonName = this.leadingTarget.name;
                        
                        // Find the follower (they should be nearby since they're following)
                        const nearbyPlayers = this.bot.getNearbyPlayers(200); // Larger radius to find follower
                        const followers = nearbyPlayers.filter(p => !BotClient.isBot(p.userId));
                        
                        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                            console.log(`[IdleBehavior] 🎯 Reached person destination: ${targetPersonName}, found ${followers.length} followers`);
                        }
                        
                        if (followers.length > 0) {
                            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                                console.log(`[IdleBehavior] 📤 Calling sendPersonArrivalMessage for ${followers.length} follower(s)`);
                            }
                            // Send goodbye message, then end leading and return
                            const trip = this.tripCount;
                            this.sayArrival(followers, (hearing) => this.sendPersonArrivalMessage(targetPersonName, hearing)).then(() => {
                                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                                    console.log(`[IdleBehavior] ✅ Person arrival message sent, ending leading and returning`);
                                }
                                this.finishTrip(trip);
                            }).catch(error => {
                                console.error(`[IdleBehavior] ❌ Error sending person arrival message:`, error);
                                this.finishTrip(trip);
                            });
                        } else {
                            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                                console.warn(`[IdleBehavior] ⚠️ No followers found when reaching person destination`);
                            }
                            this.endLeading();
                            this.returnAfterLeading();
                        }
                    } else if (this.isLeading && this.leadingTarget?.type === 'area') {
                        // Leading to an area - send arrival and goodbye message, then return
                        // Prevent multiple concurrent calls
                        if (this.isSendingGoodbye) {
                            return;
                        }
                        
                        const areaName = this.leadingTarget.name;
                        
                        // Find the follower (they should be nearby since they're following)
                        const nearbyPlayers = this.bot.getNearbyPlayers(200); // Larger radius to find follower
                        const followers = nearbyPlayers.filter(p => !BotClient.isBot(p.userId));
                        
                        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                            console.log(`[IdleBehavior] 🎯 Reached area destination: ${areaName}, found ${followers.length} followers`);
                        }
                        
                        if (followers.length > 0) {
                            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                                console.log(`[IdleBehavior] 📤 Calling sendAreaArrivalMessage for ${followers.length} follower(s)`);
                            }
                            // Send goodbye message, then end leading and return
                            const trip = this.tripCount;
                            this.sayArrival(followers, (hearing) => this.sendAreaArrivalMessage(areaName, hearing)).then(() => {
                                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                                    console.log(`[IdleBehavior] ✅ Area arrival message sent, ending leading and returning`);
                                }
                                this.finishTrip(trip);
                            }).catch(error => {
                                console.error(`[IdleBehavior] ❌ Error sending area arrival message:`, error);
                                this.finishTrip(trip);
                            });
                        } else {
                            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                                console.warn(`[IdleBehavior] ⚠️ No followers found when reaching area destination`);
                            }
                            this.endLeading();
                            this.returnAfterLeading();
                        }
                    } else {
                        // Not leading, just end leading normally
                        this.endLeading();
                    }
                    
                    // Face the target position
                    this.facePosition(targetPos);
                    this.onBotPositionUpdated();
                    return;
                }
            }
            
            // If we're in a conversation space, stop and engage normally (not ghost)
            // BUT: When leading, don't stop just because we're in a space - continue to target
            if (this.engagedWithUsers.size > 0 && !this.isLeading) {
                // Bot reached player and is in conversation - stop and face
                if (this.bot.getIsFollowingPath()) {
                    this.bot.cancelPathfinding();
                }
                this.bot.stop();
                this.updateProximityEngagement();
                this.onBotPositionUpdated();
                return;
            }
            
            // If still following path, continue moving
            if (this.bot.getIsFollowingPath()) {
                this.onBotPositionUpdated();
                return;
            }
            
            // Path ended but not close to target and not in space
            // When leading, don't stop - the pathfinding should continue or we should recalculate
            // When summoned, stop and wait for bubble
            if (this.isSummoned && !this.isLeading) {
                this.bot.stop();
                this.updateProximityEngagement(); // Face the player if nearby
                this.onBotPositionUpdated();
                return;
            }
            // When leading, if path ended but we're not at target, continue (pathfinding will handle it)
            if (this.isLeading) {
                this.onBotPositionUpdated();
                return;
            }
        }

        // If bot is returning to original position after leading/summon, allow movement
        if (this.isReturning) {
            // During return, allow pathfinding to continue
            if (this.bot.getIsFollowingPath()) {
                // Bot is returning - allow it to continue
                this.onBotPositionUpdated();
                return;
            }
            // If not following path, might have reached start position
            // Continue with normal behavior
        }

        // If engaged, just update facing (idle bots don't move, so no need to stop)
        // BUT: When leading, don't stop just because we're engaged - continue to target
        if (this.isEngaged && !this.isLeading) {
            // Update engagement to ensure facing is correct
            this.updateProximityEngagement();
            this.onBotPositionUpdated(); // Track position
            return;
        }

        // Play idle animations periodically
        if (config.idleAnimations && config.idleAnimations.length > 0) {
            const interval = config.animationInterval || 5000;
            if (currentTime - this.lastAnimationTime > interval) {
                // TODO: Implement animation playing
                this.lastAnimationTime = currentTime;
            }
        }

        // Check for nearby players
        const responseRadius = config.responseRadius || 100;
        const nearbyPlayers = this.bot.getNearbyPlayers(responseRadius);
        for (const player of nearbyPlayers) {
            if (!this.greetedPlayers.has(player.userId)) {
                this.greetPlayer(player.userId);
                this.greetedPlayers.add(player.userId);
            }
        }
        
        // Track bot position (idle bots don't move, but track for consistency)
        this.onBotPositionUpdated();
    }

    onPlayerMoved(playerId: number, position: { x: number; y: number }): void {
        // Call base behavior for proximity tracking and facing
        super.onPlayerMoved(playerId, position);
        
        if (!this.bot) return;

        const config = this.config as IdleBehaviorConfig;
        const player = this.bot.getPlayerInfo(playerId);
        if (!player) return;

        const botPos = this.bot.getState().getPosition();
        const dx = player.position.x - botPos.x;
        const dy = player.position.y - botPos.y;
        const distance = Math.sqrt(dx * dx + dy * dy);

        // Remove from greeted set if player moved away
        const responseRadius = config.responseRadius || 100;
        if (distance > responseRadius * 2) {
            this.greetedPlayers.delete(playerId);
        }
    }

    onSpaceJoined(spaceName: string): void {
        // Bot joined a conversation space - track it but defer greeting
        // Greeting is now in onMemoryReady (fires after UUID is known and memory restored)
        if (!this.bot) return;
        
        // Check if we just completed leading someone to this person
        const nearbyPlayers = this.bot.getNearbyPlayers(100);
        if (nearbyPlayers.length > 0) {
            const playerId = nearbyPlayers[0].userId;
            const botId = this.bot.getBotId();
            
            if (this.justCompletedLeading && this.justCompletedLeading.targetPersonId === playerId) {
                const followerUuid = this.justCompletedLeading.followerUuid;
                this.justCompletedLeading = null;
                
                // Check if onMemoryReady already greeted this player (addSpaceUserMessage arrived first).
                if (this.leadingGreetedPlayers.has(playerId)) {
                    return;
                }
                
                // Claim this slot — prevent onMemoryReady from also greeting this player.
                this.leadingGreetedPlayers.add(playerId);
                
                this.heldTurn(playerId)(() => this.generateAIGreetingWithLeadingContext(spaceName, playerId, botId, followerUuid)).catch(error => {
                    // Release the slot so onMemoryReady can send a fallback greeting
                    this.leadingGreetedPlayers.delete(playerId);
                    console.error(`[IdleBehavior] Error generating leading completion greeting:`, error);
                });
                return;
            }
        }
    }
    
    /**
     * Called after memory is restored for a user joining the space.
     */
    protected onMemoryReady(spaceName: string, user: SpaceUser & { id: number }): void {
        if (!this.bot) return;
        
        // If we just completed leading to this person, defer to onSpaceJoined
        // for the special leading-completion greeting with context. Otherwise
        // onMemoryReady will send a generic greeting and onSpaceJoined will see
        // the Set claimed and skip the special greeting entirely.
        if (this.justCompletedLeading && this.justCompletedLeading.targetPersonId === user.id) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[IdleBehavior] onMemoryReady: deferring to onSpaceJoined for player ${user.id} — leading-completion greeting pending`);
            }
            return;
        }
        
        // Skip if this player already received a leading-completion greeting
        // (from onSpaceJoined). Use a Set instead of justCompletedLeading flag
        // because spaceJoined and addSpaceUserMessage can arrive in any order.
        if (this.leadingGreetedPlayers.has(user.id)) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[IdleBehavior] onMemoryReady: skipping greeting for player ${user.id} — leading-completion greeting was already sent`);
            }
            this.leadingGreetedPlayers.delete(user.id);
            return;
        }
        
        // Claim this slot — prevent onSpaceJoined leading-completion from
        // also sending a greeting if addSpaceUserMessage arrived first.
        this.leadingGreetedPlayers.add(user.id);
        
        const botId = this.bot.getBotId();
        const playerId = user.id;
        
        // Generate AI greeting — memory is now restored
        this.heldTurn(playerId)(() => this.generateAIGreeting(spaceName, playerId, botId)).catch(error => {
            console.error(`[IdleBehavior] Error generating AI greeting:`, error);
        });
    }

    onSpaceLeft(spaceName: string): void {
        // Clear engagedWithUsers entries for the departing space
        for (const [userId, userData] of this.engagedWithUsers) {
            if (userData.spaceName === spaceName) {
                this.engagedWithUsers.delete(userId);
            }
        }
        // Sync isEngaged with actual map size after removals
        this.isEngaged = this.engagedWithUsers.size > 0;
        // Call super to handle base cleanup (leading state, return to assigned space, etc.)
        super.onSpaceLeft(spaceName);
    }

    async onChatMessage(spaceName: string, message: string, senderId: number, url?: string, mediaType?: string, mimeType?: string, galleryUrls?: string[], uploads?: ChatUpload[], heardAt = Date.now(), held = false): Promise<void> {
        if (!this.bot) {
            return;
        }

        // Asked before anything is waited for: a typed line that follows would answer for this one
        const spoken = this.bot.saidOutLoud?.(spaceName, senderId) === true;
        const botId = this.bot.getBotId();
        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[IdleBehavior] onChatMessage: botId=${botId}, senderId=${senderId}, message="${held ? '(held)' : message}", spaceName=${spaceName}`);
        }

        // Save the original message for persistence — augmented version
        // is for the AI request only.
        const originalUserMessage = message;
        // With a note for each file it came with (#1508), for the bot's memory only: the saved chat keeps what they wrote
        let historyMessage = message;
        let keepFiles: () => void = () => undefined;
        // With files, who heard the message when it came: someone who walks up while they are read never got it (#1993)
        let arrived: { heard: Heard | undefined } | undefined;
        if (url) {
            const files = await this.readBubbleFiles(spaceName, senderId, message, url, mimeType || 'application/octet-stream', mediaType, galleryUrls, uploads);
            message = files.augmented;
            historyMessage = files.line;
            keepFiles = files.keep;
            arrived = files.arrived;
        }
        // Said by holding the bot's button: nobody else heard it, so it is kept as said with nobody else there
        if (held) arrived = { heard: { place: 'nearby', with: [] } };

        // Get user info from bot's player map
        const playerInfo = this.bot.getPlayerInfo(senderId);
        const userName = playerInfo?.name;
        
        // Get UUID (REQUIRED by Admin API) - should be available from InitSpaceUsersMessage or addSpaceUserMessage
        let userUuid = this.userIdToUuid.get(senderId);
        
        // Log UUID tracking status for debugging
        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[IdleBehavior] UUID lookup: senderId=${senderId}, uuid=${userUuid || 'NOT FOUND'}, mapSize=${this.userIdToUuid.size}`);
        }
        
        if (!userUuid) {
            // UUID not tracked yet - proceed anyway but log warning
            // This can happen if initSpaceUsersMessage hasn't been processed yet
            console.warn(`[IdleBehavior] UUID not found for user ${senderId}. Proceeding without conversation storage.`);
            // Continue to generate response - just skip storage
        }
        
        // Get authentication status (for isGuest determination)
        const isLogged = this.userIdToIsLogged.get(senderId) ?? false;
        
        // Start conversation in memory if needed
        // The memory this line's turn began with: a file of theirs may have been read past the connection's end
        const memory = ConversationMemory.ofTurn(botId, senderId) ?? this.conversationMemory;
        if (memory) {
            memory.startConversation(botId, senderId);
            if (arrived) memory.addMessage(botId, senderId, historyMessage, 'person', spaceName, true, arrived);
            else memory.addMessage(botId, senderId, historyMessage, 'person', spaceName);
            if (spoken) memory.markSpoken?.(botId, senderId);
            keepFiles();
            memory.extractPersonalInfo(botId, senderId, originalUserMessage, arrived ? arrived.heard : spaceName);
        }
        
        // Start conversation in storage (if available and UUID is known)
        if (this.conversationStorage && userUuid) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[IdleBehavior] Starting conversation storage: botId=${botId}, userUuid=${userUuid}`);
            }
            this.conversationStorage.startConversation(botId, userUuid, {
                name: userName,
                uuid: userUuid,
                isLogged: isLogged,
            });
            this.conversationStorage.addMessage(botId, userUuid, originalUserMessage, 'person').catch(error => {
                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                    console.error('[IdleBehavior] Error adding person message to conversation storage:', error);
                }
            });
        } else if (!this.conversationStorage) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[IdleBehavior] conversationStorage is null - conversations will not be persisted`);
            }
        }

        // Start typing indicator
        this.bot?.startTyping(spaceName);

        // Interruption-safe generation (handles queue, abort, update, generation tracking)
        await this.safeGenerateResponse(spaceName, senderId, originalUserMessage, message, botId,
            (signal, images) => this.generateAIResponseStream(spaceName, senderId, message, botId, signal, images),
            url, mediaType, mimeType, galleryUrls, heardAt, undefined, held
        );
    }

    private greetPlayer(playerId: number): void {
        // When player approaches, we wait for them to join space
        // The greeting will be sent in onSpaceJoined
    }

    protected canGreetAfterLeading(_aiProviderRef: string | undefined): boolean {
        return true;
    }

    protected arrivalFollowerId(followers: Follower[]): number | null {
        return followers[0].userId;
    }

    protected storeGoodbye(botId: string, playerId: number, message: string): void {
        this.storeInConversation(botId, playerId, message);
    }

    protected logReplyStart(_botId: string, aiProviderRef: string): void {
        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[IdleBehavior] Using AI provider: ${aiProviderRef}`);
        }
    }
}

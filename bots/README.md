# WorkAdventure Bot System

A scalable, intelligent bot system for WorkAdventure that allows authenticated users to create and manage AI-powered bots on maps.

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│                    Bot Management Layer                      │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐       │
│  │ Bot Editor   │  │ Bot Manager  │  │ Bot Registry │       │
│  │ (UI Sidebar) │  │  (Backend)   │  │  (Runtime)   │       │
│  └──────────────┘  └──────────────┘  └──────────────┘       │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────┐
│                    Bot Client Layer                          │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐     │
│  │ WebSocket    │  │ Behavior     │  │ AI Provider   │     │
│  │ Connection   │  │ Engine       │  │ (LMStudio/    │     │
│  │              │  │              │  │  Ultravox)    │     │
│  └──────────────┘  └──────────────┘  └──────────────┘     │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────┐
│                    WorkAdventure Game                        │
│              (WebSocket Protocol Buffers)                     │
└─────────────────────────────────────────────────────────────┘
```

## Directory Structure

```
bots/
├── client/              # Bot client implementation (WebSocket)
│   ├── BotClient.ts     # Main bot WebSocket client
│   ├── BotState.ts      # Bot state management
│   └── BotConnection.ts # Connection handling
├── server/              # Backend bot management
│   ├── BotManager.ts    # Bot lifecycle management
│   ├── BotRegistry.ts   # Active bot registry
│   └── BotAPI.ts        # REST API endpoints
├── editor/              # Frontend bot editor UI
│   ├── BotEditor.svelte # Main editor component
│   ├── BotPropertiesEditor.svelte # Bot configuration
│   └── BotBehaviorEditor.svelte # Behavior configuration
├── behaviors/           # Bot behavior implementations
│   ├── BaseBehavior.ts  # Base behavior class
│   ├── IdleBehavior.ts  # Standing in place
│   ├── PatrolBehavior.ts # Routing/patrolling
│   └── SocialBehavior.ts # Social butterfly
└── docs/                # Documentation
    ├── ARCHITECTURE.md  # Detailed architecture
    ├── API.md          # API documentation
    └── BEHAVIORS.md    # Behavior system docs
```

## Key Features

### 1. Scalability
- **Connection Pooling**: Manage thousands of WebSocket connections efficiently
- **Resource Management**: Smart allocation of bot instances
- **Horizontal Scaling**: Support for distributed bot execution

### 2. Bot Editor UI
- **Sidebar Integration**: Similar to entity editor, accessible to authenticated users
- **Visual Configuration**: Drag-and-drop bot placement on map
- **Behavior Selection**: Choose from predefined behaviors or create custom ones

### 3. Behavior System
- **Idle**: Stand in place, respond to interactions
  - Configurable greeting messages
  - Summon functionality
- **Patrol**: Follow predefined routes with smart engagement
  - Stops when players actively move into proximity
  - Resumes patrol if player becomes idle (ghost mode)
  - Walks through idle players without triggering bubbles
  - Skips waypoint pauses if players nearby
  - Configurable `respondToPlayers` setting (default: true)
  - Configurable greeting messages
  - Summon functionality
- **Social**: Actively seek conversations with users
  - Smart conversation management with memory
  - Respects player status and cooldowns
  - Configurable detection range (`conversationRadius`)
  - Configurable cooldown (`minTimeBetweenConversations`)
  - Wanders without stopping on idle players
  - Configurable greeting messages
  - Summon functionality
- **Custom**: Extensible behavior system
- **Assigned Spaces**: Bots can be assigned to specific areas and will return after conversations
- **Ghost Mode**: All bots can walk through idle players without engaging
- **Pathfinding**: All bots use pathfinding to navigate around obstacles naturally

### 4. Smart Conversation Management
- **Status Awareness**: Respect player availability status
- **Anti-Spam**: Prevent multiple bots from targeting same player
- **Conversation History**: Track who bot has talked to
- **Busy Detection**: Detect when players are in conversations
- **Auto-Return**: Bots automatically return to assigned space after conversations end
- **Idle Player Detection**: Bots only engage when players actively move into proximity
- **Ghost Mode**: Bots walk through idle players without triggering UI changes
- **Conversation Memory**: Per-bot, per-player memory system
  - Remembers past conversations
  - Tracks emotional state (bot and player)
  - Extracts and remembers personal information (birthday, name, preferences)
  - Relationship context (first met, conversation stats, important events)
- **Greeting Messages**: Configurable greeting messages for all bot types with default fallbacks

### 5. Pathfinding & Movement
- **EasyStar.js Integration**: Full pathfinding system using A* algorithm
- **Collision Grid**: Loads collision data from map WAM files
- **Obstacle Avoidance**: Bots navigate around walls and colliders naturally
- **Path Smoothing**: Natural movement along calculated paths
- **Stuck Detection**: Detects when bots are stuck and recalculates paths
- **Summon Movement**: Uses pathfinding with 3x speed multiplier
- **Return Movement**: Uses pathfinding with 2x speed multiplier

### 6. Summon Functionality
- **Summon Button**: "Summon" button in user card popup (WokaMenu)
- **Pathfinding Movement**: Bots use pathfinding to reach summoned player
- **Speed Multiplier**: 3x speed when summoned, 2x speed when returning
- **Engagement Protection**: Bots cannot be summoned if engaged with another player
- **Return Logic**: Bots automatically return to original spawn position after summon
- **Interrupt Handling**: New summon requests cancel ongoing return journeys
- **Bubble Initiation**: Bots stop and initiate conversation bubble when reaching summoned player

### 6b. Who the bot listens to in a nearby chat (game #1220, option b)
- **One person with the bot**: works as it always did. Everything that person says is for the bot.
- **Two or more people in the bubble**: the bot only reads, saves and answers the person who is talking to it. That is someone whose line starts with its name (optionally after "hey", "hi", "ok" or an @, accents and case ignored), whom it is summoned to (for as long as that summon lasts), or whom it answered within the follow-up window. Anything else is dropped before it reaches the behavior: no transcript, no memory, no personal facts, no AI call, and Orbit is not asked about that person's access either. Everyone in the bubble still sees the bot's answer.
- **Follow-up window**: after the bot answers a person they can go on without its name for `BOT_FOLLOW_UP_SECONDS` (default 30; `0` means the name is needed every time). Each answer renews it. It is the number the Voice menu tells people (`followUpSeconds` in `botVoiceStatus`). A person who leaves the bubble loses theirs.
- **Voice**: a voice bot's spoken turn goes through the same rule (`VoiceCalls.hears`). A finished turn that was not said to the bot is cleared from the speaker's screen and never offered back or sent as their line. The speech-to-text provider still hears the audio to find the name; nothing from it is kept.
- **Two or more voice bots** in one bubble answer in text until #357.
- **Code**: `client/BotAttention.ts` (the rule), asked in `BotClient` before `mayChat` and `onChatMessage`.

### 7. AI Integration
- **LMStudio**: Initial support for local LLM (planned)
- **Ultravox**: Voice AI integration (planned)
- **GPT Voice**: Alternative voice AI (planned)
- **Extensible**: Easy to add new AI providers
- **Memory Integration**: Conversation memory system ready for AI integration

### 7b. Voice (audio connections)
- **Per bot**: a bot has voice only when its configuration has `voiceEnabled: true` (the owner's choice; off until Orbit sends it). Every other bot is text-only.
- **Worker**: a voice bot's audio runs in the separate `voice-worker/` service. The bot server reaches it at `VOICE_WORKER_URL` (default `ws://127.0.0.1:8830`) with the bearer token `VOICE_WORKER_SECRET` when one is set.
- **Transport follows the game**: in a peer-to-peer bubble the game starts a connection with the bot like it does between people. When the game moves the bubble to LiveKit it sends the bot an invitation (a token for the bot's own identity that lets it send a microphone and nothing else), and the bot joins the room through the worker; on the way back the bot leaves the room and the connections start again. Only one path carries audio at a time; a newer path replaces the older one.
- **Who the bot hears**: only the microphone of the people in the bubble (never a camera, a screen, screen-share audio, or another bot).
- **Meeting rooms**: a voice bot that stands in an area with the LiveKit room setting for a moment joins that meeting's space (named as the game names it) and takes part in its audio, the same way as in a bubble (peer-to-peer or LiveKit, whatever the game picks for the people there). It leaves once it has been away for a moment, waits at the door of a room that is locked or full, and shows as being in a meeting like a player does. The game's own rule decides if it may enter: the server refuses a voice bot the meeting rooms limited to roles it does not have ("Who can enter"), like it does a player without them. In a meeting the bot only takes part in the audio: its behaviour and chat are not told about the room. Text-only bots never do any of this. Meeting rooms are read from the map (cached with the rest of the map data for an hour).
- **Fail closed**: if the worker is down, the bot stays text-only and people's own calls are untouched. When it is back, the bot asks the people who were connected for a new offer and re-joins the room of a bubble that is on LiveKit.
- **Speaking**: a voice bot says the replies it writes, never before they are final and checked. The text goes to the chat as it always did and never waits for the audio. What is said is `voice/SpokenText.ts`'s version of the reply: the same words, with a table, code or a link left to the chat by a short line, and at most `VOICE_REPLY_MAX_CHARS` (default 600) characters and `VOICE_REPLY_MAX_SECONDS` (default 60) seconds; Orbit supplies these per bot later. A reply read in parts ("read it all", or a Brick set to read everything) is also cut so that each part can be said within those seconds, counting `VOICE_REPLY_CHARS_PER_SECOND` (default 10) letters a second, a Chinese, Japanese or Korean character or a digit as 2.5; lower it for a voice that speaks slowly. While a tool round or a "nothing was saved" retry is under way nothing is said (`AIService` holds and releases it). A person speaking stops the voice and marks the message "Stopped when you spoke"; a reply is never said over a person who is talking. A greeting is said too, once, and not again when the worker comes back; one finished before anyone's audio connected waits `VOICE_GREETING_WAIT_SECONDS` (default 15) for it. Code: `voice/BotSpeech.ts`.
- **Who hears and speaks (Orbit #740, game #1746)**: the bot's maker picks the provider, model and voice in Orbit, on their own lent key or the server's. When a bubble starts, the bot server reads `GET /api/bots/:id/voice/active`, fetches the key of each provider the profile names (`GET /api/voice/providers/:id/credentials?botId=`, decrypted with `ENCRYPTION_KEY` like the text providers' keys) and opens the bubble's session with `recognition`, `speech` and `expression` (a language fixed in the profile is passed, one that follows the person is left out). The key goes only into that one `session.open` message: never to a browser, never logged, never kept. If Orbit says the bot does not speak (`off`, `universe`, `no-profile`, `provider`, `key-down`), has no profile, a provider is not usable, or Orbit cannot be reached, no session is opened: the people waiting are told to disconnect and the bot answers in text, as when the worker is away. Orbit is read again before every spoken turn: a bot that no longer speaks answers in text for that turn (its session stays); one whose provider, model, voice, expression or language changed has the bubble's session closed and opened again with the new settings (the worker reads settings only when it creates a session), the people in it reconnect as after the worker comes back, and the reply waits for them like a greeting. A provider that refused its key (401/403) also gets its key fetched again for the next turn. The reply limits are the bot's own from `voice/active` (`limits.replyCharacters`, `limits.replySeconds`) when Orbit sends them, else the server's from `GET /api/voice/limits`, else the settings above. Longest turn, minutes a day and follow-up seconds are read by Orbit's answer but not applied here: the worker has no per-session setting for them. How each call went is told to Orbit (`POST /api/voice/providers/:id/health` with `botId`) from the worker's `provider.ok` / `provider.failed`, for a person's own key only (a part Universe AI pays for has no health), one `ok` speech report per spoken reply, never waiting and never breaking the turn. Settings: `VOICE_ORBIT_TIMEOUT_SECONDS` (default 5, per Orbit call), `VOICE_ACTIVE_CACHE_SECONDS` (default 3, how long "does this bot speak" is reused; 0 asks every time), `VOICE_LIMITS_CACHE_SECONDS` (default 60). Without Orbit (`ADMIN_API_URL` or `BOT_SERVICE_TOKEN` not set) the worker's built-in test engine is used, as before. Code: `voice/VoiceSettings.ts`.
- **Hear this voice say hello (game #1852)**: on the bot's voice page the maker can hear the voice with one short fixed line (`voice/VoiceHello.ts`: "Hello, Universe. This is how I sound." in the voice's language, else the game's, else English). It names no bot and no AI writes it. `POST /api/bots/:id/voice/hello` (bot managers) asks the voice worker's `POST /preview` to say it with the provider, model, voice and style a bubble would use, and sends the audio back to the browser; nothing is said in any bubble or saved. The first hello for a voice counts as one of the maker's voice replies when Universe AI pays for the voice (given back if no audio came of it), or a few characters of the maker's key when a lent key pays. The audio is then kept in memory and played again, free and without touching the allowance, for the same provider, model, voice, style, language and line (the same for every bot with that voice; a replaced key does not change it, a changed voice or language does). Settings: `VOICE_HELLO_CACHE_MINUTES` (default 60, how long one is kept; 0 keeps none) and `VOICE_HELLO_CACHE_MB` (default 32, the most audio kept; the one used longest ago goes first). Code: `voice/VoiceHello.ts`, `voice/VoiceHelloWiring.ts`.
- **Listen on a reply to a voice note**: a Brick's direct-chat reply to a voice note is marked (`universe.listen`) when the Brick can speak, and the chat draws a Listen button under it; it never plays by itself. `POST /api/bots/:id/listen` (the person of that chat only) takes the message's address, reads the words from the chat, and has the voice worker's `POST /preview` say them (`reply: true`: up to `VOICE_MAX_REPLY_SECONDS`, not the hello's cap). It is paid as a spoken reply is: one of the listener's voice replies when Universe AI pays for the voice (given back if no audio came of it), or the characters on a lent key; the seconds are booked as speaking. The audio is kept in memory on this bot server and played again free: `VOICE_LISTEN_CACHE_MINUTES` (default 60; 0 keeps none) and `VOICE_LISTEN_CACHE_MB` (default 32). Code: `voice/ReplyListen.ts`, `voice/ReplyListenWiring.ts`.
- **How full the voice worker is (game #1751)**: where `VOICE_WORKER_URL` is set, the bot server reads the worker's `GET /stats` (with `VOICE_WORKER_SECRET`) every `VOICE_STATS_INTERVAL_SECONDS` (default 60) and sends one PostHog event, `voice_worker_stats`: bot connections, sessions, live and peak audio connections, the cap, the share of it in use, how many were turned away since the last read, CPU (% of one core) and memory (MB), and (#1865) how fast bots answer: for each stage (`hear`, `think`, `speak`, `play`, `total`) and provider the median, 95th percentile and number of turns of the last ten minutes, as `latency_<stage>_<provider>_p50_ms`, `_p95_ms` and `_turns` (for example `latency_total_soniox_to_elevenlabs_p95_ms`); times and provider names only. When the worker turns someone away because it is full, the bot sends `voice_paused_at_capacity` (bot id, universe, room, and whether one person's connection, the bubble's LiveKit audio or the whole bubble was refused; nothing anyone said). One Sentry warning goes out when audio connections reach `VOICE_ALERT_CAPACITY_PERCENT` (default 80) of the cap, or CPU stays at or above `VOICE_ALERT_CPU_PERCENT` (default 70) for `VOICE_ALERT_CPU_MINUTES` (default 5); at most one every `VOICE_ALERT_EVERY_MINUTES` (default 60). A read that fails (`VOICE_STATS_TIMEOUT_SECONDS`, default 5) sends nothing and is logged once. Code: `voice/VoiceLoad.ts`.
- **Code**: `voice/VoiceCalls.ts` relays the game's connection setup to the worker; `voice/VoiceLink.ts` is the socket.

### 8. Admin API Integration
- **Configuration Tracking**: Track bot configurations per room/world/universe/user
- **Usage Metrics**: Monitor bot conversations, messages, and active time
- **Analytics**: Get insights into bot performance and usage patterns
- **Centralized Management**: Manage bots across your WorkAdventure instance

### 9. User Interface Integration
- **User List Sidebar**: Bots appear in sidebar user list
- **Availability Status**: Proper availability status (ONLINE) for bots
- **World Space**: Bots automatically join "allWorldUser" space for visibility
- **User Card Actions**: Bots have "Summon" button in user card popup
- **Bot List View**: List/grid view of all bots on the map
- **Bot Toggle**: Enable/disable bots individually for easier debugging

## Scalability

The bot system is highly scalable, supporting thousands of bots simultaneously:
- **Memory**: ~15-35 KB per bot
- **CPU**: Main constraint (60fps update loop)
- **Network**: ~300-600 bytes/sec per bot
- **Recommended limits**: 50 bots/user, 100 bots/map, 1,000 bots/server

See [SCALABILITY.md](./docs/SCALABILITY.md) for detailed resource usage and optimization strategies.

## Documentation

See [docs/README.md](./docs/README.md) for organized documentation.

**Quick Links:**
- [Quick Start Guide](./docs/getting-started/QUICK_START.md) - Get started quickly
- [Implementation Plan](./docs/getting-started/IMPLEMENTATION_PLAN.md) - Step-by-step roadmap
- [Architecture Overview](./docs/architecture/ARCHITECTURE.md) - System design
- [Horizontal Scaling](./docs/scaling/HORIZONTAL_SCALING.md) - Multi-server setup
- [Admin API Integration](./docs/admin-api/ADMIN_API_INTEGRATION.md) - Admin API guide
- [Security Guide](./docs/security/SECURITY.md) - Security best practices

## Current Status

### ✅ Production Ready Features
- **Core Bot System**: Full WebSocket client with state management
- **Behavior System**: Idle, Patrol, and Social behaviors fully implemented
- **Pathfinding System**: Full pathfinding implementation using EasyStar.js
- **Summon Functionality**: Players can summon bots to their location
- **Greeting Messages**: Configurable greeting messages for all bot types
- **Conversation Memory**: Per-bot, per-player memory system
- **Bot Editor UI**: Complete visual editor integrated into map editor
- **Engagement System**: Smart proximity detection and engagement logic
- **Viewport System**: Dynamic viewport for accurate player detection
- **Room Management**: On-demand spawning and automatic cleanup
- **Admin API Integration**: Configuration tracking and usage metrics
- **User List Integration**: Bots appear in sidebar user list
- **Production Logging**: Environment-aware logging for production builds

### 🚧 Next Major Milestone: AI Integration
The bot system is ready for AI provider integration. Infrastructure is in place:
- ✅ Conversation memory system (implemented)
- ✅ Chat message handling (implemented)
- ✅ Context management (implemented)
- ✅ Greeting messages (implemented)
- 🚧 Provider interface (needs implementation)

**Next Steps:**
1. Implement `AIProvider` interface
2. Create `LMStudioProvider` for local LLM
3. Integrate with conversation memory
4. Add response generation
5. Test AI responses with conversation context

See [STATUS.md](./STATUS.md) for detailed status and roadmap.

## Getting Started

1. **Read the [Quick Start Guide](./docs/getting-started/QUICK_START.md)** - Get up and running quickly
2. **Follow the [Implementation Plan](./docs/getting-started/IMPLEMENTATION_PLAN.md)** - Step-by-step roadmap
3. **Review the [Extension Module Guide](./docs/getting-started/EXTENSION_MODULE_GUIDE.md)** - How to build the extension

## Architecture Overview

The bot system is built as an **independent extension**:

- **Extension Module**: Lives in `play/src/front/external-modules/bots/` (UI injection)
- **Bot Server**: Lives in `bots/server/` (standalone service)
- **Bot Clients**: Live in `bots/client/` (WebSocket clients)
- **Behaviors**: Live in `bots/behaviors/` (behavior system)

Only the extension module UI code lives in WorkAdventure's directory structure. All other code (server, client, behaviors) remains independent in the `bots/` directory.

See [Architecture Overview](./docs/architecture/ARCHITECTURE.md) for detailed implementation details.

## Deployment

The bot server is deployed as a standalone Docker service using `docker-compose.bots.yaml`:

```bash
# Start bot server alongside WorkAdventure
docker-compose -f docker-compose.yaml -f docker-compose.bots.yaml up
```

**Key Components:**
- **Bot Server**: REST API server for bot management (port 3001)
- **Bot Manager**: Orchestrates bot lifecycle and spawning
- **Bot Registry**: Redis-based registry for horizontal scaling
- **Health Check**: `/health` endpoint for monitoring

**Kept state:** forgets Orbit has not taken yet (and a list of what was forgotten, keys and times only, never words) are kept in the shared Redis store (`bots:forgets:pending` and `bots:forgets:ledger`), so an Orbit outage plus a restart or redeploy cannot lose one, and every bot server sees the same ones. If Redis cannot be reached when a forget is asked for, it is held in the process only until Redis is back; a restart or redeploy in that window loses it, so avoid restarting bots while the shared store is down. No local folder is needed. While Redis cannot be reached they are kept in the process and written as soon as it is back, and the bot tells the person only that it is tried again for a while. The same holds for the marker that says a task's card was not shown (`ToolApprovals`): when the card is shown but the marker cannot be cleared because the store is down, the clear is retried every 30 seconds by this process; a restart in that window leaves the marker until it expires (3 days), and the only effect is a second card for that task.

**Configuration:**
- Environment variables for Admin API, Redis, and WorkAdventure URLs
- Traefik integration for reverse proxy routing (accessible at `http://bot-server.workadventure.localhost`)
- Health checks for container orchestration

**Hostname Setup:**
The bot server is accessible via Traefik at `http://bot-server.workadventure.localhost`. You need to add this hostname to your hosts file:

**Linux / macOS:**
Edit `/etc/hosts` and add:
```
127.0.0.1 bot-server.workadventure.localhost
```

**Windows:**
Edit `C:\Windows\System32\drivers\etc\hosts` (requires administrator privileges) and add:
```
127.0.0.1 bot-server.workadventure.localhost
```

Note: On Windows, you may need to run your text editor as Administrator to edit the hosts file.

See [Quick Start Guide](./docs/getting-started/QUICK_START.md) for deployment instructions and [Architecture](./docs/architecture/ARCHITECTURE.md) for deployment architecture details.


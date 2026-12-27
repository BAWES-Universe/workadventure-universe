import type { SubMessage, PusherToBackSpaceMessage, BackToPusherSpaceMessage } from "@workadventure/messages";
import { SpaceUser } from "@workadventure/messages";
import { setFailureSender } from "@workadventure/shared-utils";
import { describe, it, vi, expect } from "vitest";
import { mock } from "vitest-mock-extended";
import { EventProcessor } from "../../src/pusher/models/EventProcessor";
import type { SpaceToBackForwarder } from "../../src/pusher/models/SpaceToBackForwarder";
import { SpaceToFrontDispatcher } from "../../src/pusher/models/SpaceToFrontDispatcher";
import type { BackSpaceConnection } from "../../src/pusher/models/Websocket/SocketData";
import type { Socket } from "../../src/pusher/services/SocketManager";
import type { Space } from "../../src/pusher/models/Space";

describe("SpaceToFrontDispatcher", () => {
    describe("handleMessage", () => {
        describe("addSpaceUserMessage", () => {
            it.skip("should throw when the space user already exists", () => {
                const spaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                });

                const mockEmitInBatch = vi.fn();

                const mockSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser,
                        emitInBatch: mockEmitInBatch,
                    }),
                });

                const mockSpace = {
                    name: "test",
                    users: new Map<string, SpaceUser>([["foo_1", spaceUser]]),
                    _localConnectedUser: new Map<string, Socket>([["foo_1", mockSocket]]),
                    _localConnectedUserWithSpaceUser: new Map<Socket, SpaceUser>([[mockSocket, spaceUser]]),
                    _localWatchers: new Set<string>(),
                    localName: "test",
                } as unknown as Space;

                const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());
                spaceDispatcher.handleMessage({
                    message: {
                        $case: "addSpaceUserMessage",
                        addSpaceUserMessage: {
                            spaceName: "test",
                            user: spaceUser,
                        },
                    },
                });

                expect(mockEmitInBatch).toHaveBeenCalledWith({
                    message: {
                        $case: "errorMessage",
                        errorMessage: {
                            message:
                                "An error occurred in pusher connection to back: User foo_1 already exists in space test",
                        },
                    },
                });
            });

            it("should notify all users", () => {
                const callbackMap = new Map<string, (...args: unknown[]) => void>();

                const mockWriteFunction = vi.fn();

                const mockBackSpaceConnection = mock<BackSpaceConnection>({
                    write: mockWriteFunction,
                    on: vi.fn().mockImplementation((event: string, callback: (...args: unknown[]) => void) => {
                        callbackMap.set(event, callback);
                        return mockBackSpaceConnection;
                    }),
                });

                const mockEmitInBatch = vi.fn();

                const spaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                });

                const mockSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser,
                        emitInBatch: mockEmitInBatch,
                    }),
                });
                const mockSpace = {
                    users: new Map<string, SpaceUser>(),
                    _localWatchers: new Set<string>(["foo_1"]),
                    _localConnectedUser: new Map<string, Socket>([["foo_1", mockSocket]]),
                    metadata: new Map(),
                    spaceStreamToBackPromise: Promise.resolve(mockBackSpaceConnection),
                    localName: "localTest",
                } as unknown as Space;

                const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());

                spaceDispatcher.handleMessage({
                    message: {
                        $case: "addSpaceUserMessage",
                        addSpaceUserMessage: {
                            spaceName: "test",
                            user: spaceUser,
                        },
                    },
                });
                expect(mockEmitInBatch).toHaveBeenCalledWith({
                    message: {
                        $case: "addSpaceUserMessage",
                        addSpaceUserMessage: { spaceName: "localTest", user: spaceUser },
                    },
                });
                expect(mockEmitInBatch).toHaveBeenCalledOnce();
            });
        });
        describe("updateSpaceUserMessage", () => {
            it.skip("should throw error when user not found in space", () => {
                const spaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                });

                const mockEmitInBatch = vi.fn();

                const mockSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser,
                        emitInBatch: mockEmitInBatch,
                    }),
                });

                const mockSpace = {
                    name: "test",
                    users: new Map<string, SpaceUser>(),
                    _localConnectedUser: new Map<string, Socket>([["foo_1", mockSocket]]),
                    _localConnectedUserWithSpaceUser: new Map<Socket, SpaceUser>([[mockSocket, spaceUser]]),
                    _localWatchers: new Set<string>(),
                    localName: "test",
                } as unknown as Space;

                const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());
                spaceDispatcher.handleMessage({
                    message: {
                        $case: "updateSpaceUserMessage",
                        updateSpaceUserMessage: {
                            spaceName: "test",
                            user: spaceUser,
                            updateMask: [],
                        },
                    },
                });

                expect(mockEmitInBatch).toHaveBeenCalledWith({
                    message: {
                        $case: "errorMessage",
                        errorMessage: {
                            message:
                                "An error occurred in pusher connection to back: User not found in this space foo_1",
                        },
                    },
                });
            });

            it("should notify all users", () => {
                const callbackMap = new Map<string, (...args: unknown[]) => void>();

                const mockWriteFunction = vi.fn();

                const mockBackSpaceConnection = mock<BackSpaceConnection>({
                    write: mockWriteFunction,
                    on: vi.fn().mockImplementation((event: string, callback: (...args: unknown[]) => void) => {
                        callbackMap.set(event, callback);
                        return mockBackSpaceConnection;
                    }),
                });

                const mockEmitInBatch = vi.fn();

                const spaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                    name: "foo_1",
                });

                const updatedSpaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                    name: "foo_2",
                });

                const mockSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser,
                        emitInBatch: mockEmitInBatch,
                    }),
                });

                const mockSpace = {
                    users: new Map<string, SpaceUser>([["foo_1", spaceUser]]),
                    _localWatchers: new Set<string>(["foo_1"]),
                    _localConnectedUser: new Map<string, Socket>([["foo_1", mockSocket]]),
                    metadata: new Map(),
                    spaceStreamToBackPromise: Promise.resolve(mockBackSpaceConnection),
                    localName: "localTest",
                } as unknown as Space;

                const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());

                spaceDispatcher.handleMessage({
                    message: {
                        $case: "updateSpaceUserMessage",
                        updateSpaceUserMessage: {
                            spaceName: "test",
                            user: updatedSpaceUser,
                            updateMask: ["name"],
                        },
                    },
                });

                expect(mockEmitInBatch).toHaveBeenCalledWith({
                    message: {
                        $case: "updateSpaceUserMessage",
                        updateSpaceUserMessage: {
                            spaceName: "localTest",
                            user: updatedSpaceUser,
                            updateMask: ["name"],
                        },
                    },
                });
                expect(mockEmitInBatch).toHaveBeenCalledOnce();
            });
        });
        describe("removeSpaceUserMessage", () => {
            it.skip("should throw error when user not found in space", () => {
                const spaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                });

                const mockEmitInBatch = vi.fn();

                const mockSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser,
                        emitInBatch: mockEmitInBatch,
                    }),
                });

                const mockSpace = {
                    name: "test",
                    users: new Map<string, SpaceUser>(),
                    _localConnectedUser: new Map<string, Socket>([["foo_1", mockSocket]]),
                    _localConnectedUserWithSpaceUser: new Map<Socket, SpaceUser>([[mockSocket, spaceUser]]),
                    _localWatchers: new Set<string>(),
                    localName: "test",
                } as unknown as Space;

                const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());
                spaceDispatcher.handleMessage({
                    message: {
                        $case: "removeSpaceUserMessage",
                        removeSpaceUserMessage: {
                            spaceName: "test",
                            spaceUserId: "foo_1",
                        },
                    },
                });

                expect(mockEmitInBatch).toHaveBeenCalledWith({
                    message: {
                        $case: "errorMessage",
                        errorMessage: {
                            message:
                                "An error occurred in pusher connection to back: User not found in this space foo_1",
                        },
                    },
                });
            });

            it("should notify all users", () => {
                const callbackMap = new Map<string, (...args: unknown[]) => void>();

                const mockWriteFunction = vi.fn();

                const mockBackSpaceConnection = mock<BackSpaceConnection>({
                    write: mockWriteFunction,
                    on: vi.fn().mockImplementation((event: string, callback: (...args: unknown[]) => void) => {
                        callbackMap.set(event, callback);
                        return mockBackSpaceConnection;
                    }),
                });

                const mockEmitInBatch = vi.fn();

                const spaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                    name: "foo_1",
                });

                const mockSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser,
                        emitInBatch: mockEmitInBatch,
                    }),
                });

                const mockSpace = {
                    users: new Map<string, SpaceUser>([["foo_1", spaceUser]]),
                    _localWatchers: new Set<string>(["foo_1"]),
                    _localConnectedUser: new Map<string, Socket>([["foo_1", mockSocket]]),
                    metadata: new Map(),
                    spaceStreamToBackPromise: Promise.resolve(mockBackSpaceConnection),
                    localName: "localTest",
                } as unknown as Space;

                const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());

                spaceDispatcher.handleMessage({
                    message: {
                        $case: "removeSpaceUserMessage",
                        removeSpaceUserMessage: {
                            spaceName: "test",
                            spaceUserId: "foo_1",
                        },
                    },
                });

                expect(mockEmitInBatch).toHaveBeenCalledWith({
                    message: {
                        $case: "removeSpaceUserMessage",
                        removeSpaceUserMessage: { spaceName: "localTest", spaceUserId: "foo_1" },
                    },
                });
                expect(mockEmitInBatch).toHaveBeenCalledOnce();
            });
        });
        describe("updateSpaceMetadataMessage", () => {
            it("should notify all users", () => {
                const callbackMap = new Map<string, (...args: unknown[]) => void>();

                const mockWriteFunction = vi.fn();

                const mockBackSpaceConnection = mock<BackSpaceConnection>({
                    write: mockWriteFunction,
                    on: vi.fn().mockImplementation((event: string, callback: (...args: unknown[]) => void) => {
                        callbackMap.set(event, callback);
                        return mockBackSpaceConnection;
                    }),
                });

                const mockEmitInBatch = vi.fn().mockImplementation((message: SubMessage) => {});

                const spaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                    name: "foo_1",
                });

                const mockSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser,
                        emitInBatch: mockEmitInBatch,
                    }),
                });

                const mockSpace = {
                    users: new Map<string, SpaceUser>([["foo_1", spaceUser]]),
                    _localWatchers: new Set<string>(["foo_1"]),
                    _localConnectedUser: new Map<string, Socket>([["foo_1", mockSocket]]),
                    metadata: new Map(),
                    spaceStreamToBackPromise: Promise.resolve(mockBackSpaceConnection),
                    localName: "localTest",
                } as unknown as Space;

                const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());

                spaceDispatcher.handleMessage({
                    message: {
                        $case: "updateSpaceMetadataMessage",
                        updateSpaceMetadataMessage: {
                            spaceName: "test",
                            metadata: JSON.stringify({
                                foo: "bar",
                            }),
                        },
                    },
                });

                expect(mockEmitInBatch).toHaveBeenCalledWith({
                    message: {
                        $case: "updateSpaceMetadataMessage",
                        updateSpaceMetadataMessage: {
                            spaceName: "localTest",
                            metadata: JSON.stringify({ foo: "bar" }),
                        },
                    },
                });
                expect(mockEmitInBatch).toHaveBeenCalledOnce();
            });
        });
        describe("updateSpaceMetadataMessage that is not JSON", () => {
            it("reports fixed words, never the text", () => {
                const send = vi.fn();
                setFailureSender(send);
                const spaceDispatcher = new SpaceToFrontDispatcher(
                    { metadata: new Map(), localName: "localTest" } as unknown as Space,
                    new EventProcessor()
                );

                spaceDispatcher.handleMessage({
                    message: {
                        $case: "updateSpaceMetadataMessage",
                        updateSpaceMetadataMessage: { spaceName: "test", metadata: "Sara wrote hello" },
                    },
                });

                expect(send).toHaveBeenCalledOnce();
                const [error, context] = send.mock.calls[0] as [Error, unknown];
                expect(error.message).toContain("Invalid metadata received");
                expect(`${error.stack} ${JSON.stringify(context)}`).not.toContain("Sara");
            });
        });
        describe("pingMessage", () => {
            it.skip("should throw error because it should not be received by the dispatcher - pingMessage should be handle by the space class", () => {
                const spaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                });

                const mockEmitInBatch = vi.fn().mockImplementation((message: SubMessage) => {});

                const mockSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser,
                        emitInBatch: mockEmitInBatch,
                    }),
                });

                const mockSpace = {
                    name: "test",
                    users: new Map<string, SpaceUser>(),
                    _localConnectedUser: new Map<string, Socket>([["foo_1", mockSocket]]),
                    _localConnectedUserWithSpaceUser: new Map<Socket, SpaceUser>([[mockSocket, spaceUser]]),
                    _localWatchers: new Set<string>(),
                    localName: "test",
                } as unknown as Space;

                const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());
                spaceDispatcher.handleMessage({
                    message: {
                        $case: "pingMessage",
                        pingMessage: {
                            spaceName: "test",
                        },
                    },
                });

                expect(mockEmitInBatch).toHaveBeenCalledWith({
                    message: {
                        $case: "errorMessage",
                        errorMessage: {
                            message:
                                "An error occurred in pusher connection to back: pingMessage should not be received by the dispatcher",
                        },
                    },
                });
            });
        });
        describe("kickOffMessage", () => {
            it("should forward the message to the space back", () => {
                const spaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                });

                const mockEmitInBatch = vi.fn().mockImplementation((message: SubMessage) => {});

                const mockSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser,
                        emitInBatch: mockEmitInBatch,
                    }),
                });

                const mockForwardToBackFunction = vi.fn().mockImplementation((message: PusherToBackSpaceMessage) => {});
                const mockForwarder = mock<SpaceToBackForwarder>({
                    forwardMessageToSpaceBack: mockForwardToBackFunction,
                });
                const mockSpace = {
                    name: "test",
                    users: new Map<string, SpaceUser>(),
                    _localConnectedUser: new Map<string, Socket>([["foo_1", mockSocket]]),
                    _localConnectedUserWithSpaceUser: new Map<Socket, SpaceUser>([[mockSocket, spaceUser]]),
                    _localWatchers: new Set<string>(),
                    localName: "test",
                    forwarder: mockForwarder,
                } as unknown as Space;

                const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());
                spaceDispatcher.handleMessage({
                    message: {
                        $case: "kickOffMessage",
                        kickOffMessage: {
                            spaceName: "test",
                            userId: "foo_1",
                        },
                    },
                });

                expect(mockForwardToBackFunction).toHaveBeenCalledWith({
                    $case: "kickOffMessage",
                    kickOffMessage: {
                        spaceName: "test",
                        userId: "foo_1",
                    },
                });
            });
        });
        describe("publicEvent", () => {
            it.skip("should throw error if the event is not defined", () => {
                const spaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                });

                const mockEmitInBatch = vi.fn().mockImplementation((message: SubMessage) => {});

                const mockSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser,
                        emitInBatch: mockEmitInBatch,
                    }),
                });

                const mockForwardToBackFunction = vi.fn().mockImplementation((message: PusherToBackSpaceMessage) => {});
                const mockForwarder = mock<SpaceToBackForwarder>({
                    forwardMessageToSpaceBack: mockForwardToBackFunction,
                });
                const mockSpace = {
                    name: "test",
                    users: new Map<string, SpaceUser>([["foo_1", spaceUser]]),
                    _localConnectedUser: new Map<string, Socket>([["foo_1", mockSocket]]),
                    _localConnectedUserWithSpaceUser: new Map<Socket, SpaceUser>([[mockSocket, spaceUser]]),
                    _localWatchers: new Set<string>(),
                    localName: "test",
                    forwarder: mockForwarder,
                } as unknown as Space;

                const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());
                spaceDispatcher.handleMessage({
                    message: {
                        $case: "publicEvent",
                        publicEvent: {
                            spaceName: "test",
                            senderUserId: "foo_1",
                            spaceEvent: {
                                event: undefined,
                            },
                        },
                    },
                });

                expect(mockEmitInBatch).toHaveBeenCalledWith({
                    message: {
                        $case: "errorMessage",
                        errorMessage: { message: "An error occurred in pusher connection to back: event is required" },
                    },
                });
            });
            it.skip("should throw error if the sender is not found in the space", () => {
                const spaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                });

                const mockEmitInBatch = vi.fn().mockImplementation((message: SubMessage) => {});

                const mockSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser,
                        emitInBatch: mockEmitInBatch,
                    }),
                });

                const mockForwardToBackFunction = vi.fn().mockImplementation((message: PusherToBackSpaceMessage) => {});
                const mockForwarder = mock<SpaceToBackForwarder>({
                    forwardMessageToSpaceBack: mockForwardToBackFunction,
                });
                const mockSpace = {
                    name: "test",
                    users: new Map<string, SpaceUser>([["foo_1", spaceUser]]),
                    _localConnectedUser: new Map<string, Socket>([["foo_1", mockSocket]]),
                    _localConnectedUserWithSpaceUser: new Map<Socket, SpaceUser>([[mockSocket, spaceUser]]),
                    _localWatchers: new Set<string>(),
                    localName: "test",
                    forwarder: mockForwarder,
                } as unknown as Space;

                const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());
                spaceDispatcher.handleMessage({
                    message: {
                        $case: "publicEvent",
                        publicEvent: {
                            spaceName: "test",
                            senderUserId: "foo_2",
                            spaceEvent: {
                                event: {
                                    $case: "spaceMessage",
                                    spaceMessage: {
                                        message: "test",
                                        characterTextures: [],
                                        galleryUrls: [],
                                        fileNames: [],
                                        voiceWaveform: [],
                                        uploadReceipts: [],
                                        provenFileIds: [],
                                    },
                                },
                            },
                        },
                    },
                });

                expect(mockEmitInBatch).toHaveBeenCalledWith({
                    message: {
                        $case: "errorMessage",
                        errorMessage: {
                            message:
                                "An error occurred in pusher connection to back: Public message sender foo_2 not found in space test",
                        },
                    },
                });
            });
            it("should forward the event to the space back", () => {
                const spaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                });

                const spaceUser2 = SpaceUser.fromPartial({
                    spaceUserId: "foo_2",
                });

                const mockEmitInBatch = vi.fn().mockImplementation((message: SubMessage) => {});
                const mockEmitInBatch2 = vi.fn().mockImplementation((message: SubMessage) => {});

                const mockSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser,
                        emitInBatch: mockEmitInBatch,
                    }),
                });

                const mockSocket2 = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser2,
                        emitInBatch: mockEmitInBatch2,
                    }),
                });

                const mockForwardToBackFunction = vi.fn().mockImplementation((message: PusherToBackSpaceMessage) => {});
                const mockForwarder = mock<SpaceToBackForwarder>({
                    forwardMessageToSpaceBack: mockForwardToBackFunction,
                });
                const mockSpace = {
                    name: "test",
                    users: new Map<string, SpaceUser>([
                        ["foo_1", spaceUser],
                        ["foo_2", spaceUser2],
                    ]),
                    _localConnectedUser: new Map<string, Socket>([
                        ["foo_1", mockSocket],
                        ["foo_2", mockSocket2],
                    ]),
                    _localConnectedUserWithSpaceUser: new Map<Socket, SpaceUser>([
                        [mockSocket, spaceUser],
                        [mockSocket2, spaceUser2],
                    ]),
                    _localWatchers: new Set<string>(),
                    localName: "test",
                    forwarder: mockForwarder,
                } as unknown as Space;

                const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());
                spaceDispatcher.handleMessage({
                    message: {
                        $case: "publicEvent",
                        publicEvent: {
                            spaceName: "test",
                            senderUserId: "foo_1",
                            spaceEvent: {
                                event: {
                                    $case: "spaceMessage",
                                    spaceMessage: {
                                        message: "test",
                                        characterTextures: [],
                                        galleryUrls: [],
                                        fileNames: [],
                                        voiceWaveform: [],
                                        uploadReceipts: [],
                                        provenFileIds: [],
                                    },
                                },
                            },
                        },
                    },
                });

                expect(mockEmitInBatch2).toHaveBeenCalledWith({
                    message: {
                        $case: "publicEvent",
                        publicEvent: {
                            spaceName: "test",
                            senderUserId: "foo_1",
                            spaceEvent: {
                                event: {
                                    $case: "spaceMessage",
                                    spaceMessage: {
                                        message: "test",
                                        characterTextures: [],
                                        galleryUrls: [],
                                        fileNames: [],
                                        voiceWaveform: [],
                                        uploadReceipts: [],
                                        provenFileIds: [],
                                    },
                                },
                            },
                        },
                    },
                });

                expect(mockEmitInBatch2).toHaveBeenCalledOnce();
                expect(mockEmitInBatch).not.toHaveBeenCalled();
            });
        });
        describe("a bot's reply to someone who was alone with it (#1993)", () => {
            const user = (spaceUserId: string, extra: Partial<SpaceUser> = {}) => {
                const spaceUser = SpaceUser.fromPartial({ spaceUserId, ...extra });
                const emitInBatch = vi.fn();
                const socket = mock<Socket>({ getUserData: vi.fn().mockReturnValue({ spaceUser, emitInBatch }) });
                return { spaceUser, socket, emitInBatch };
            };
            const spaceWith = (...users: ReturnType<typeof user>[]) =>
                ({
                    name: "test",
                    users: new Map<string, SpaceUser>(users.map((one) => [one.spaceUser.spaceUserId, one.spaceUser])),
                    _localConnectedUser: new Map<string, Socket>(
                        users.map((one) => [one.spaceUser.spaceUserId, one.socket])
                    ),
                    _localConnectedUserWithSpaceUser: new Map<Socket, SpaceUser>(
                        users.map((one) => [one.socket, one.spaceUser])
                    ),
                    _localWatchers: new Set<string>(),
                    localName: "test",
                } as unknown as Space);
            const reply = (senderUserId: string, onlyFor?: string) =>
                ({
                    message: {
                        $case: "publicEvent",
                        publicEvent: {
                            spaceName: "test",
                            senderUserId,
                            spaceEvent: {
                                event: {
                                    $case: "spaceStreamMessage",
                                    spaceStreamMessage: {
                                        responseId: "r1",
                                        token: "",
                                        isFinal: true,
                                        finalContent: "Your interview is at 10.",
                                        isError: false,
                                        reset: false,
                                        ...(onlyFor ? { onlyFor } : {}),
                                    },
                                },
                            },
                        },
                    },
                } as const);

            it("reaches that person and nobody who walked up meanwhile", () => {
                const bot = user("room_12", { uuid: "bot-nora", tags: ["bot"] });
                const khalid = user("room_7");
                const sara = user("room_9");
                const otherBot = user("room_11", { uuid: "bot-linear", tags: ["bot"] });
                const dispatcher = new SpaceToFrontDispatcher(
                    spaceWith(bot, khalid, sara, otherBot),
                    new EventProcessor()
                );

                dispatcher.handleMessage(reply("room_12", "room_7"));

                expect(khalid.emitInBatch).toHaveBeenCalledTimes(1);
                expect(JSON.stringify(khalid.emitInBatch.mock.calls[0][0])).toContain("Your interview is at 10.");
                expect(sara.emitInBatch).not.toHaveBeenCalled();
                expect(otherBot.emitInBatch).not.toHaveBeenCalled();
                expect(bot.emitInBatch).not.toHaveBeenCalled();
            });

            it("reaches nobody when that person has left", () => {
                const bot = user("room_12", { uuid: "bot-nora", tags: ["bot"] });
                const sara = user("room_9");
                const dispatcher = new SpaceToFrontDispatcher(spaceWith(bot, sara), new EventProcessor());

                dispatcher.handleMessage(reply("room_12", "room_7"));

                expect(sara.emitInBatch).not.toHaveBeenCalled();
            });

            it("reaches only that person when its sender is not in the pusher's map: it left meanwhile, or the space lists only some of its people", () => {
                const khalid = user("room_7");
                const sara = user("room_9");
                const dispatcher = new SpaceToFrontDispatcher(spaceWith(khalid, sara), new EventProcessor());

                // The bot "room_12" is not in the space map: what it said for one person is told to that person, never to everyone, never dropped
                dispatcher.handleMessage(reply("room_12", "room_7"));

                expect(khalid.emitInBatch).toHaveBeenCalledTimes(1);
                expect(JSON.stringify(khalid.emitInBatch.mock.calls[0][0])).toContain("Your interview is at 10.");
                expect(sara.emitInBatch).not.toHaveBeenCalled();
                // The same for a picture, a file or a card sent with the reply
                dispatcher.handleMessage(sent("room_12", "room_7"));
                expect(khalid.emitInBatch).toHaveBeenCalledTimes(2);
                expect(sara.emitInBatch).not.toHaveBeenCalled();
            });

            it("reaches nobody when the person an unknown sender named is not here", () => {
                const sara = user("room_9");
                const dispatcher = new SpaceToFrontDispatcher(spaceWith(sara), new EventProcessor());

                dispatcher.handleMessage(reply("room_12", "room_7"));
                dispatcher.handleMessage(sent("room_12", "room_7"));

                expect(sara.emitInBatch).not.toHaveBeenCalled();
            });

            it("still goes to everyone, as before, when a sender who has left named nobody", () => {
                const sara = user("room_9");
                const dispatcher = new SpaceToFrontDispatcher(spaceWith(sara), new EventProcessor());

                dispatcher.handleMessage(reply("room_12"));

                expect(sara.emitInBatch).toHaveBeenCalledTimes(1);
            });

            it("goes to everyone when the bot named nobody, as before", () => {
                const bot = user("room_12", { uuid: "bot-nora", tags: ["bot"] });
                const khalid = user("room_7");
                const sara = user("room_9");
                const dispatcher = new SpaceToFrontDispatcher(spaceWith(bot, khalid, sara), new EventProcessor());

                dispatcher.handleMessage(reply("room_12"));

                expect(khalid.emitInBatch).toHaveBeenCalledTimes(1);
                expect(sara.emitInBatch).toHaveBeenCalledTimes(1);
                expect(bot.emitInBatch).not.toHaveBeenCalled();
            });

            it("is a bot's to say: from a person the event goes to everyone", () => {
                const khalid = user("room_7", { uuid: "uuid-khalid" });
                const sara = user("room_9");
                const omar = user("room_10");
                const dispatcher = new SpaceToFrontDispatcher(spaceWith(khalid, sara, omar), new EventProcessor());

                dispatcher.handleMessage(reply("room_7", "room_9"));

                expect(sara.emitInBatch).toHaveBeenCalledTimes(1);
                expect(omar.emitInBatch).toHaveBeenCalledTimes(1);
            });

            // What the bot sends with such a reply: a picture, a file, a card
            const sent = (senderUserId: string, onlyFor?: string): BackToPusherSpaceMessage => ({
                message: {
                    $case: "publicEvent",
                    publicEvent: {
                        spaceName: "test",
                        senderUserId,
                        spaceEvent: {
                            event: {
                                $case: "spaceMessage",
                                spaceMessage: {
                                    message: "Your payslip",
                                    characterTextures: [],
                                    url: "https://files.example.test/payslip.pdf",
                                    mediaType: "file",
                                    galleryUrls: [],
                                    fileNames: [],
                                    voiceWaveform: [],
                                    uploadReceipts: [],
                                    provenFileIds: [],
                                    ...(onlyFor ? { onlyFor } : {}),
                                },
                            },
                        },
                    },
                },
            });

            it("a file sent with it reaches that person and nobody who walked up meanwhile", () => {
                const bot = user("room_12", { uuid: "bot-nora", tags: ["bot"] });
                const khalid = user("room_7");
                const sara = user("room_9");
                const dispatcher = new SpaceToFrontDispatcher(spaceWith(bot, khalid, sara), new EventProcessor());

                dispatcher.handleMessage(sent("room_12", "room_7"));

                expect(khalid.emitInBatch).toHaveBeenCalledTimes(1);
                expect(JSON.stringify(khalid.emitInBatch.mock.calls[0][0])).toContain("payslip.pdf");
                expect(sara.emitInBatch).not.toHaveBeenCalled();
                expect(bot.emitInBatch).not.toHaveBeenCalled();
            });

            it("a file a bot sends to everyone goes to everyone, as before", () => {
                const bot = user("room_12", { uuid: "bot-nora", tags: ["bot"] });
                const khalid = user("room_7");
                const sara = user("room_9");
                const dispatcher = new SpaceToFrontDispatcher(spaceWith(bot, khalid, sara), new EventProcessor());

                dispatcher.handleMessage(sent("room_12"));

                expect(khalid.emitInBatch).toHaveBeenCalledTimes(1);
                expect(sara.emitInBatch).toHaveBeenCalledTimes(1);
            });

            it("a person's own message goes to everyone, whatever it names", () => {
                const khalid = user("room_7", { uuid: "uuid-khalid" });
                const sara = user("room_9");
                const omar = user("room_10");
                const dispatcher = new SpaceToFrontDispatcher(spaceWith(khalid, sara, omar), new EventProcessor());

                dispatcher.handleMessage(sent("room_7", "room_9"));

                expect(sara.emitInBatch).toHaveBeenCalledTimes(1);
                expect(omar.emitInBatch).toHaveBeenCalledTimes(1);
            });
        });
        describe("privateEvent", () => {
            it.skip("should throw error if the event is not defined", () => {
                const spaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                });

                const mockEmitInBatch = vi.fn();

                const mockSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser,
                        emitInBatch: mockEmitInBatch,
                    }),
                });

                const mockForwardToBackFunction = vi.fn();
                const mockForwarder = mock<SpaceToBackForwarder>({
                    forwardMessageToSpaceBack: mockForwardToBackFunction,
                });
                const mockSpace = {
                    name: "test",
                    users: new Map<string, SpaceUser>([["foo_1", spaceUser]]),
                    _localConnectedUser: new Map<string, Socket>([["foo_1", mockSocket]]),
                    _localConnectedUserWithSpaceUser: new Map<Socket, SpaceUser>([[mockSocket, spaceUser]]),
                    _localWatchers: new Set<string>(),
                    localName: "test",
                    forwarder: mockForwarder,
                } as unknown as Space;

                const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());
                spaceDispatcher.handleMessage({
                    message: {
                        $case: "privateEvent",
                        privateEvent: {
                            spaceName: "test",
                            sender: SpaceUser.fromPartial({
                                spaceUserId: "foo_1",
                                uuid: "uuid-foo-1",
                            }),
                            receiverUserId: "foo_2",
                            spaceEvent: {
                                event: undefined,
                            },
                        },
                    },
                });

                expect(mockEmitInBatch).toHaveBeenCalledWith({
                    message: {
                        $case: "errorMessage",
                        errorMessage: { message: "An error occurred in pusher connection to back: event is required" },
                    },
                });
            });
            it.skip("should throw error if the receiver is not found in the space", () => {
                const spaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                });

                const mockEmitInBatch = vi.fn();

                const mockSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser,
                        emitInBatch: mockEmitInBatch,
                    }),
                });

                const mockForwardToBackFunction = vi.fn();
                const mockForwarder = mock<SpaceToBackForwarder>({
                    forwardMessageToSpaceBack: mockForwardToBackFunction,
                });
                const mockSpace = {
                    name: "test",
                    users: new Map<string, SpaceUser>([["foo_1", spaceUser]]),
                    _localConnectedUser: new Map<string, Socket>([["foo_1", mockSocket]]),
                    _localConnectedUserWithSpaceUser: new Map<Socket, SpaceUser>([[mockSocket, spaceUser]]),
                    _localWatchers: new Set<string>(),
                    localName: "test",
                    forwarder: mockForwarder,
                } as unknown as Space;

                const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());
                spaceDispatcher.handleMessage({
                    message: {
                        $case: "privateEvent",
                        privateEvent: {
                            spaceName: "test",
                            sender: SpaceUser.fromPartial({
                                spaceUserId: "foo_1",
                                uuid: "uuid-foo-1",
                            }),
                            receiverUserId: "falseReceiverId",
                            spaceEvent: {
                                event: {
                                    $case: "muteVideo",
                                    muteVideo: {
                                        force: true,
                                    },
                                },
                            },
                        },
                    },
                });

                expect(mockEmitInBatch).toHaveBeenCalledWith({
                    message: {
                        $case: "errorMessage",
                        errorMessage: {
                            message:
                                "An error occurred in pusher connection to back: Private message receiver falseReceiverId not found in space test",
                        },
                    },
                });
            });
            it.skip("should throw error if the sender is not found in the space", () => {
                const spaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                });

                const spaceUser2 = SpaceUser.fromPartial({
                    spaceUserId: "foo_2",
                });

                const mockEmitInBatch = vi.fn();

                const mockSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser,
                        emitInBatch: mockEmitInBatch,
                    }),
                });

                const mockForwardToBackFunction = vi.fn();
                const mockForwarder = mock<SpaceToBackForwarder>({
                    forwardMessageToSpaceBack: mockForwardToBackFunction,
                });
                const mockSpace = {
                    name: "test",
                    users: new Map<string, SpaceUser>([
                        ["foo_1", spaceUser],
                        ["foo_2", spaceUser2],
                    ]),
                    _localConnectedUser: new Map<string, Socket>([["foo_1", mockSocket]]),
                    _localConnectedUserWithSpaceUser: new Map<Socket, SpaceUser>([[mockSocket, spaceUser]]),
                    _localWatchers: new Set<string>(),
                    localName: "test",
                    forwarder: mockForwarder,
                } as unknown as Space;

                const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());
                spaceDispatcher.handleMessage({
                    message: {
                        $case: "privateEvent",
                        privateEvent: {
                            spaceName: "test",
                            sender: SpaceUser.fromPartial({
                                spaceUserId: "foo_1",
                                uuid: "uuid-foo-1",
                            }),
                            receiverUserId: "foo_2",
                            spaceEvent: {
                                event: {
                                    $case: "muteVideo",
                                    muteVideo: {
                                        force: true,
                                    },
                                },
                            },
                        },
                    },
                });

                expect(mockEmitInBatch).toHaveBeenCalledWith({
                    message: {
                        $case: "errorMessage",
                        errorMessage: {
                            message:
                                "An error occurred in pusher connection to back: Private message sender falseSenderId not found in space test",
                        },
                    },
                });
            });
            it("should forward the event to the space back", () => {
                const spaceUser = SpaceUser.fromPartial({
                    spaceUserId: "foo_1",
                });

                const spaceUser2 = SpaceUser.fromPartial({
                    spaceUserId: "foo_2",
                });

                const spaceUser3 = SpaceUser.fromPartial({
                    spaceUserId: "foo_3",
                });

                const mockEmitInBatch = vi.fn();
                const mockEmitInBatch2 = vi.fn();

                const mockEmitInBatch3 = vi.fn();

                const mockSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser,
                        emitInBatch: mockEmitInBatch,
                    }),
                });

                const mockSocket2 = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser2,
                        emitInBatch: mockEmitInBatch2,
                    }),
                });

                const mockSocket3 = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: spaceUser2,
                        emitInBatch: mockEmitInBatch3,
                    }),
                });

                const mockForwardToBackFunction = vi.fn();
                const mockForwarder = mock<SpaceToBackForwarder>({
                    forwardMessageToSpaceBack: mockForwardToBackFunction,
                });
                const mockSpace = {
                    name: "test",
                    users: new Map<string, SpaceUser>([
                        ["foo_1", spaceUser],
                        ["foo_2", spaceUser2],
                        ["foo_3", spaceUser3],
                    ]),
                    _localConnectedUser: new Map<string, Socket>([
                        ["foo_1", mockSocket],
                        ["foo_2", mockSocket2],
                        ["foo_3", mockSocket3],
                    ]),
                    _localConnectedUserWithSpaceUser: new Map<Socket, SpaceUser>([
                        [mockSocket, spaceUser],
                        [mockSocket2, spaceUser2],
                        [mockSocket3, spaceUser3],
                    ]),
                    _localWatchers: new Set<string>(),
                    localName: "test",
                    forwarder: mockForwarder,
                } as unknown as Space;

                const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());
                spaceDispatcher.handleMessage({
                    message: {
                        $case: "privateEvent",
                        privateEvent: {
                            spaceName: "test",
                            sender: SpaceUser.fromPartial({
                                spaceUserId: "foo_1",
                                uuid: "uuid-foo-1",
                            }),
                            receiverUserId: "foo_2",
                            spaceEvent: {
                                event: {
                                    $case: "muteVideo",
                                    muteVideo: {
                                        force: true,
                                    },
                                },
                            },
                        },
                    },
                });

                expect(mockEmitInBatch2).toHaveBeenCalledWith({
                    message: {
                        $case: "privateEvent",
                        privateEvent: {
                            spaceName: "test",
                            sender: {
                                ...SpaceUser.fromPartial({
                                    spaceUserId: "foo_1",
                                    uuid: "uuid-foo-1",
                                }),
                                lowercaseName: "",
                            },
                            receiverUserId: "foo_2",
                            spaceEvent: {
                                event: {
                                    $case: "muteVideo",
                                    muteVideo: {
                                        force: true,
                                    },
                                },
                            },
                        },
                    },
                });

                expect(mockEmitInBatch2).toHaveBeenCalledOnce();
                expect(mockEmitInBatch).not.toHaveBeenCalled();
                expect(mockEmitInBatch3).not.toHaveBeenCalled();
            });

            it("remembers a speaking invitation before telling the receiver, and forgets it when they move to the audience", () => {
                const sender = SpaceUser.fromPartial({ spaceUserId: "foo_1", uuid: "uuid-foo-1" });
                const receiver = SpaceUser.fromPartial({ spaceUserId: "foo_2", uuid: "uuid-foo-2" });
                const invitedToSpeak = new Set<string>();
                const seenWhenTold: boolean[] = [];

                const receiverSocket = mock<Socket>({
                    getUserData: vi.fn().mockReturnValue({
                        spaceUser: receiver,
                        invitedToSpeak,
                        emitInBatch: vi.fn(() => seenWhenTold.push(invitedToSpeak.has("stage-space"))),
                    }),
                });
                const mockSpace = {
                    name: "world.stage-space",
                    users: new Map<string, SpaceUser>([["foo_2", receiver]]),
                    _localConnectedUser: new Map<string, Socket>([["foo_2", receiverSocket]]),
                    _localConnectedUserWithSpaceUser: new Map<Socket, SpaceUser>([[receiverSocket, receiver]]),
                    _localWatchers: new Set<string>(),
                    localName: "stage-space",
                    forwarder: mock<SpaceToBackForwarder>({ forwardMessageToSpaceBack: vi.fn() }),
                } as unknown as Space;

                const dispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());
                const send = (
                    event:
                        | { $case: "inviteToSpeak"; inviteToSpeak: object }
                        | { $case: "moveToAudience"; moveToAudience: object }
                ) =>
                    dispatcher.handleMessage({
                        message: {
                            $case: "privateEvent",
                            privateEvent: {
                                spaceName: "world.stage-space",
                                sender,
                                receiverUserId: "foo_2",
                                spaceEvent: { event },
                            },
                        },
                    } as never);

                send({ $case: "inviteToSpeak", inviteToSpeak: {} });
                expect(seenWhenTold).toEqual([true]);
                expect(invitedToSpeak.has("stage-space")).toBe(true);

                send({ $case: "moveToAudience", moveToAudience: {} });
                expect(invitedToSpeak.has("stage-space")).toBe(false);
            });
        });
    });
    describe("notifyMe", () => {
        it("should notify the user", () => {
            const spaceUser = SpaceUser.fromPartial({
                spaceUserId: "foo_1",
            });

            const spaceUser2 = SpaceUser.fromPartial({
                spaceUserId: "foo_2",
            });

            const mockEmitInBatch = vi.fn();

            const mockEmitInBatch2 = vi.fn();

            const mockSocket = mock<Socket>({
                getUserData: vi.fn().mockReturnValue({
                    spaceUser: spaceUser,
                    emitInBatch: mockEmitInBatch,
                }),
            });

            const mockSocket2 = mock<Socket>({
                getUserData: vi.fn().mockReturnValue({
                    spaceUser: spaceUser2,
                    emitInBatch: mockEmitInBatch2,
                }),
            });

            const mockSpace = {
                name: "test",
                users: new Map<string, SpaceUser>([
                    ["foo_1", spaceUser],
                    ["foo_2", spaceUser2],
                ]),
                _localConnectedUser: new Map<string, Socket>([
                    ["foo_1", mockSocket],
                    ["foo_2", mockSocket2],
                ]),
                _localConnectedUserWithSpaceUser: new Map<Socket, SpaceUser>([
                    [mockSocket, spaceUser],
                    [mockSocket2, spaceUser2],
                ]),
                _localWatchers: new Set<string>(),
                localName: "test",
            } as unknown as Space;

            const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());
            spaceDispatcher.notifyMe(mockSocket, {
                message: {
                    $case: "publicEvent",
                    publicEvent: {
                        spaceName: "test",
                        senderUserId: "foo_1",
                        spaceEvent: {
                            event: {
                                $case: "spaceMessage",
                                spaceMessage: {
                                    message: "test",
                                    characterTextures: [],
                                    galleryUrls: [],
                                    fileNames: [],
                                    voiceWaveform: [],
                                    uploadReceipts: [],
                                    provenFileIds: [],
                                },
                            },
                        },
                    },
                },
            });

            expect(mockEmitInBatch).toHaveBeenCalledWith({
                message: {
                    $case: "publicEvent",
                    publicEvent: {
                        spaceName: "test",
                        senderUserId: "foo_1",
                        spaceEvent: {
                            event: {
                                $case: "spaceMessage",
                                spaceMessage: {
                                    message: "test",
                                    characterTextures: [],
                                    galleryUrls: [],
                                    fileNames: [],
                                    voiceWaveform: [],
                                    uploadReceipts: [],
                                    provenFileIds: [],
                                },
                            },
                        },
                    },
                },
            });

            expect(mockEmitInBatch).toHaveBeenCalledOnce();
            expect(mockEmitInBatch2).not.toHaveBeenCalled();
        });
    });
    describe("notifyMeAddUser", () => {
        it("should notify the user", () => {
            const spaceUser = SpaceUser.fromPartial({
                spaceUserId: "foo_1",
            });

            const spaceUser2 = SpaceUser.fromPartial({
                spaceUserId: "foo_2",
            });

            const mockEmitInBatch = vi.fn();

            const mockEmitInBatch2 = vi.fn();

            const mockSocket = mock<Socket>({
                getUserData: vi.fn().mockReturnValue({
                    spaceUser: spaceUser,
                    emitInBatch: mockEmitInBatch,
                }),
            });

            const mockSocket2 = mock<Socket>({
                getUserData: vi.fn().mockReturnValue({
                    spaceUser: spaceUser2,
                    emitInBatch: mockEmitInBatch2,
                }),
            });

            const mockSpace = {
                name: "test",
                users: new Map<string, SpaceUser>([
                    ["foo_1", spaceUser],
                    ["foo_2", spaceUser2],
                ]),
                _localConnectedUser: new Map<string, Socket>([
                    ["foo_1", mockSocket],
                    ["foo_2", mockSocket2],
                ]),
                _localConnectedUserWithSpaceUser: new Map<Socket, SpaceUser>([
                    [mockSocket, spaceUser],
                    [mockSocket2, spaceUser2],
                ]),
                _localWatchers: new Set<string>(),
                localName: "test",
            } as unknown as Space;

            const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());
            spaceDispatcher.notifyMeAddUser(mockSocket, {
                ...spaceUser,
                lowercaseName: "foo_1",
            });

            expect(mockEmitInBatch).toHaveBeenCalledWith({
                message: {
                    $case: "addSpaceUserMessage",
                    addSpaceUserMessage: {
                        spaceName: "test",
                        user: {
                            ...spaceUser,
                            lowercaseName: "foo_1",
                        },
                    },
                },
            });

            expect(mockEmitInBatch).toHaveBeenCalledOnce();
            expect(mockEmitInBatch2).not.toHaveBeenCalled();
        });
    });
    describe("notifyAll", () => {
        it("should only notify users who are watching the space", () => {
            const spaceUser = SpaceUser.fromPartial({
                spaceUserId: "foo_1",
            });

            const spaceUser2 = SpaceUser.fromPartial({
                spaceUserId: "foo_2",
            });

            const mockEmitInBatch = vi.fn();

            const mockEmitInBatch2 = vi.fn();

            const mockSocket = mock<Socket>({
                getUserData: vi.fn().mockReturnValue({
                    spaceUser: spaceUser,
                    emitInBatch: mockEmitInBatch,
                }),
            });

            const mockSocket2 = mock<Socket>({
                getUserData: vi.fn().mockReturnValue({
                    spaceUser: spaceUser2,
                    emitInBatch: mockEmitInBatch2,
                }),
            });

            const mockSpace = {
                name: "test",
                users: new Map<string, SpaceUser>([
                    ["foo_1", spaceUser],
                    ["foo_2", spaceUser2],
                ]),
                _localConnectedUser: new Map<string, Socket>([
                    ["foo_1", mockSocket],
                    ["foo_2", mockSocket2],
                ]),
                _localWatchers: new Set<string>(["foo_1"]),
                localName: "test",
            } as unknown as Space;

            const spaceDispatcher = new SpaceToFrontDispatcher(mockSpace, new EventProcessor());
            spaceDispatcher.notifyAll({
                message: {
                    $case: "addSpaceUserMessage",
                    addSpaceUserMessage: {
                        spaceName: "test",
                        user: {
                            ...spaceUser,
                        },
                    },
                },
            });

            expect(mockEmitInBatch).toHaveBeenCalledWith({
                message: {
                    $case: "addSpaceUserMessage",
                    addSpaceUserMessage: {
                        spaceName: "test",
                        user: {
                            ...spaceUser,
                        },
                    },
                },
            });

            expect(mockEmitInBatch).toHaveBeenCalledOnce();
            expect(mockEmitInBatch2).not.toHaveBeenCalled();

            mockSpace._localWatchers.add("foo_2");

            spaceDispatcher.notifyAll({
                message: {
                    $case: "addSpaceUserMessage",
                    addSpaceUserMessage: {
                        spaceName: "test",
                        user: {
                            ...spaceUser2,
                        },
                    },
                },
            });

            expect(mockEmitInBatch2).toHaveBeenCalledWith({
                message: {
                    $case: "addSpaceUserMessage",
                    addSpaceUserMessage: {
                        spaceName: "test",
                        user: {
                            ...spaceUser2,
                        },
                    },
                },
            });

            expect(mockEmitInBatch2).toHaveBeenCalledOnce();
        });
    });
});

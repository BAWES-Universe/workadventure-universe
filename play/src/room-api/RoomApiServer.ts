import type { RoomApiServer as RoomApiServerInterface } from "@workadventure/messages/src/ts-proto-generated/room-api";
import { Status } from "@grpc/grpc-js/build/src/constants";
import * as Sentry from "@sentry/node";
import { reportFailure } from "@workadventure/shared-utils";
import { apiClientRepository } from "../pusher/services/ApiClientRepository";
import { GRPC_MAX_MESSAGE_SIZE } from "./../pusher/enums/EnvironmentVariable";
import AuthenticationGuard from "./guards/AuthenticationGuard";
import { GuardError } from "./types/GuardError";

export default {
    readVariable: function (call, callback) {
        AuthenticationGuard(call.metadata, call.request.room)
            .then(() => {
                apiClientRepository
                    .getClient(call.request.room, GRPC_MAX_MESSAGE_SIZE)
                    .then((apiClient) => {
                        apiClient.readVariable(call.request, (error, response) => {
                            if (error) {
                                return callback(error);
                            }
                            return callback(null, response);
                        });
                    })
                    .catch((error) => {
                        console.error("Internal authentication error:", error);
                        reportFailure(
                            "play/room-api/RoomApiServer",
                            "Internal authentication error (readVariable)",
                            error
                        );
                        return callback({
                            code: Status.INTERNAL,
                            details: "Internal error, please contact us!",
                        });
                    });
            })
            .catch((error) => {
                if (error instanceof GuardError) {
                    return callback({
                        code: error.code,
                        details: error.details,
                    });
                }

                if ("code" in error && "details" in error) {
                    return callback({
                        code: error.code,
                        details: error.details,
                    });
                }

                console.error("Internal authentication error:", error);
                reportFailure("play/room-api/RoomApiServer", "Internal authentication error (readVariable)", error);
                return callback({
                    code: Status.INTERNAL,
                    details: "Internal error, please contact us!",
                });
            });
    },
    listenVariable: (call) => {
        AuthenticationGuard(call.metadata, call.request.room)
            .then(() => {
                apiClientRepository
                    .getClient(call.request.room, GRPC_MAX_MESSAGE_SIZE)
                    .then((apiClient) => {
                        const variableListener = apiClient.listenVariable(call.request);

                        // Event listeners are valid for the lifetime of the listener
                        /* eslint-disable listeners/no-missing-remove-event-listener, listeners/no-inline-function-event-listener */
                        variableListener.on("data", (response) => {
                            call.write(response);
                        });

                        variableListener.on("cancelled", () => {
                            call.end();
                        });

                        variableListener.on("error", (e) => {
                            console.error("Error on variable listener:", e);
                            Sentry.captureException(e);
                            // TODO: plan an error message
                            call.end();
                        });

                        call.on("cancelled", () => {
                            variableListener.cancel();
                            call.end();
                        });
                        call.on("error", (e) => {
                            variableListener.cancel();
                            call.end();
                        });
                    })
                    .catch((error) => {
                        console.error("Error on creating api client!", error);
                        reportFailure(
                            "play/room-api/RoomApiServer",
                            "Error on creating api client! (listenVariable)",
                            error
                        );
                        call.destroy(new Error("Internal error, please contact us!"));
                        return;
                    });
            })
            .catch((error) => {
                return call.destroy(error);
            });
    },
    saveVariable: (call, callback) => {
        AuthenticationGuard(call.metadata, call.request.room)
            .then((authentication) => {
                apiClientRepository
                    .getClient(call.request.room, GRPC_MAX_MESSAGE_SIZE)
                    .then((apiClient) => {
                        apiClient.saveVariable(call.request, (error, response) => {
                            if (error) {
                                return callback(error);
                            }

                            callback(null, response);
                        });
                    })
                    .catch((error) => {
                        console.error("Error on creating api client!", error);
                        reportFailure(
                            "play/room-api/RoomApiServer",
                            "Error on creating api client! (saveVariable)",
                            error
                        );
                        return callback({
                            code: Status.INTERNAL,
                            details: "Internal error, please contact us!",
                        });
                    });
            })
            .catch((error) => {
                if (error instanceof GuardError) {
                    return callback({
                        code: error.code,
                        details: error.details,
                    });
                }

                if ("code" in error && "details" in error) {
                    return callback({
                        code: error.code,
                        details: error.details,
                    });
                }

                console.error("Internal authentication error:", error);
                reportFailure("play/room-api/RoomApiServer", "Internal authentication error (saveVariable)", error);
                return callback({
                    code: Status.INTERNAL,
                    details: "Internal error, please contact us!",
                });
            });
    },
    broadcastEvent: (call, callback) => {
        AuthenticationGuard(call.metadata, call.request.room)
            .then((authentication) => {
                apiClientRepository
                    .getClient(call.request.room, GRPC_MAX_MESSAGE_SIZE)
                    .then((apiClient) => {
                        apiClient.dispatchEvent(call.request, (error, response) => {
                            if (error) {
                                return callback(error);
                            }

                            callback(null, response);
                        });
                    })
                    .catch((error) => {
                        console.error("Error on creating api client!", error);
                        reportFailure(
                            "play/room-api/RoomApiServer",
                            "Error on creating api client! (broadcastEvent)",
                            error
                        );
                        return callback({
                            code: Status.INTERNAL,
                            details: "Internal error, please contact us!",
                        });
                    });
            })
            .catch((error) => {
                if (error instanceof GuardError) {
                    return callback({
                        code: error.code,
                        details: error.details,
                    });
                }

                if ("code" in error && "details" in error) {
                    return callback({
                        code: error.code,
                        details: error.details,
                    });
                }

                console.error("Internal authentication error:", error);
                reportFailure("play/room-api/RoomApiServer", "Internal authentication error (broadcastEvent)", error);
                return callback({
                    code: Status.INTERNAL,
                    details: "Internal error, please contact us!",
                });
            });
    },
    listenToEvent: (call) => {
        AuthenticationGuard(call.metadata, call.request.room)
            .then(() => {
                apiClientRepository
                    .getClient(call.request.room, GRPC_MAX_MESSAGE_SIZE)
                    .then((apiClient) => {
                        const eventListener = apiClient.listenEvent(call.request);

                        eventListener.on("data", (response) => {
                            call.write(response);
                        });

                        eventListener.on("cancelled", () => {
                            call.end();
                        });

                        eventListener.on("error", (e) => {
                            console.error("Error on event listener:", e);
                            Sentry.captureException(e);
                            // TODO: plan an error message
                            call.end();
                        });

                        call.on("cancelled", () => {
                            eventListener.cancel();
                            call.end();
                        });
                        call.on("error", (e) => {
                            eventListener.cancel();
                            call.end();
                        });
                    })
                    .catch((error) => {
                        console.error("Error on creating api client!", error);
                        reportFailure(
                            "play/room-api/RoomApiServer",
                            "Error on creating api client! (listenToEvent)",
                            error
                        );
                        call.destroy(new Error("Internal error, please contact us!"));
                        return;
                    });
            })
            .catch((error) => {
                return call.destroy(error);
            });
    },
} satisfies RoomApiServerInterface;

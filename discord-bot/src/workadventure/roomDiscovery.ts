import axios, { AxiosError } from "axios";
import { mayCarryToken } from "./adminApiUrl";
import type { RoomDetailsMap, RoomMetadata, RoomStats } from "../types";

export class RoomDiscovery {
    private pusherUrl: string;
    private adminApiToken: string;
    private pollInterval: number;
    private knownRooms: Set<string> = new Set();
    private pollTimer: NodeJS.Timeout | null = null;
    private adminApiUrl?: string;

    constructor(pusherUrl: string, adminApiToken: string, pollInterval: number = 30000, adminApiUrl?: string) {
        this.pusherUrl = pusherUrl;
        this.adminApiToken = adminApiToken;
        this.pollInterval = pollInterval;
        this.adminApiUrl = adminApiUrl;
    }

    /**
     * Fetch all active rooms from WorkAdventure
     */
    async fetchRooms(): Promise<RoomStats> {
        try {
            const response = await axios.get<RoomStats>(`${this.pusherUrl}/rooms`, {
                headers: {
                    "admin-token": this.adminApiToken,
                },
            });
            return response.data;
        } catch (error) {
            if (axios.isAxiosError(error)) {
                console.error(`Failed to fetch rooms: ${error.message}`);
            } else {
                console.error("Unexpected error fetching rooms:", error);
            }
            return {};
        }
    }

    /**
     * Who is in each open room, people and bots apart, with the people's names (#1389). Null when the pusher could not
     * say, so the report keeps what it last posted rather than showing an empty Universe.
     */
    async fetchRoomDetails(): Promise<RoomDetailsMap | null> {
        try {
            const response = await axios.get<RoomDetailsMap>(`${this.pusherUrl}/rooms/details`, {
                headers: {
                    "admin-token": this.adminApiToken,
                },
            });
            return response.data;
        } catch (error) {
            if (axios.isAxiosError(error)) {
                console.error(`Failed to fetch room details: ${error.message}`);
            } else {
                console.error("Unexpected error fetching room details:", error);
            }
            return null;
        }
    }

    /**
     * Get newly discovered rooms (rooms not seen before)
     */
    async getNewRooms(): Promise<string[]> {
        const currentRooms = await this.fetchRooms();
        const currentRoomIds = Object.keys(currentRooms);
        const newRooms: string[] = [];

        for (const roomId of currentRoomIds) {
            if (!this.knownRooms.has(roomId)) {
                newRooms.push(roomId);
                this.knownRooms.add(roomId);
            }
        }

        // Remove rooms that are no longer active
        for (const knownRoom of this.knownRooms) {
            if (!currentRoomIds.includes(knownRoom)) {
                this.knownRooms.delete(knownRoom);
            }
        }

        return newRooms;
    }

    /**
     * Get all currently known rooms
     */
    getAllRooms(): string[] {
        return Array.from(this.knownRooms);
    }

    /**
     * Start polling for new rooms
     */
    startPolling(onNewRooms: (rooms: string[]) => void): void {
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
        }

        // Initial poll
        this.getNewRooms().then((newRooms) => {
            if (newRooms.length > 0) {
                onNewRooms(newRooms);
            }
        });

        // Set up periodic polling
        this.pollTimer = setInterval(async () => {
            const newRooms = await this.getNewRooms();
            if (newRooms.length > 0) {
                onNewRooms(newRooms);
            }
        }, this.pollInterval);
    }

    /**
     * Stop polling for new rooms
     */
    stopPolling(): void {
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
    }

    /**
     * Get current room stats
     */
    async getRoomStats(): Promise<RoomStats> {
        return await this.fetchRooms();
    }

    /**
     * Get room metadata (names) from room path
     * Calls Orbit's /api/room/info with the admin token: without it Orbit names public rooms only
     */
    async getRoomMetadata(roomPath: string): Promise<RoomMetadata | null> {
        try {
            // Use ADMIN_API_URL if provided, otherwise use pusherUrl base
            let baseUrl: string;
            if (this.adminApiUrl) {
                baseUrl = this.adminApiUrl.replace(/\/$/, "");
            } else {
                // Extract base URL from pusherUrl (remove /rooms or any path)
                const url = new URL(this.pusherUrl);
                baseUrl = `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ""}`;
            }
            
            const response = await axios.get<RoomMetadata>(
                `${baseUrl}/api/room/info`,
                {
                    params: {
                        slug: roomPath,
                    },
                    // Only to the configured Orbit, never to an address worked out from the pusher's
                    headers:
                        this.adminApiUrl && mayCarryToken(this.adminApiUrl)
                            ? { Authorization: `Bearer ${this.adminApiToken}` }
                            : {},
                }
            );
            return response.data;
        } catch (error) {
            if (axios.isAxiosError(error)) {
                // Don't log 404s as errors - room might not exist in database yet
                if (error.response?.status !== 404) {
                    console.error(`Failed to fetch room metadata: ${error.message}`);
                }
            } else {
                console.error("Unexpected error fetching room metadata:", error);
            }
            return null;
        }
    }
}


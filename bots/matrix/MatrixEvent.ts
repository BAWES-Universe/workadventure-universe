// Kept apart from the router so code that only needs the shape of an event (and is compiled by the voice worker, which has no express types) does not pull the router in.
/** A Matrix event as Synapse pushes it to an application service. */
export interface MatrixEvent {
    type: string;
    room_id: string;
    sender: string;
    event_id: string;
    state_key?: string;
    content: Record<string, any>;
    origin_server_ts?: number;
    unsigned?: Record<string, any>;
}
